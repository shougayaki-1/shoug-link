import { uuidV7, type CoreD1 } from '@shoug-link/core-db';
import type { DeliveryFailure, Sealed, Subscription, WebhookKeys, WebhookEvent } from '@shoug-link/webhooks';
import { now, validId } from './storage.js';

const types=new Map<string,Subscription>([
  ['link.create','link.created'],['link.delete','link.deleted'],['link.edit','link.updated'],['link.restore','link.updated'],
  ['link.alias.create','link.updated'],['link.alias.edit','link.updated'],['link.alias.delete','link.updated'],
  ['link.password.put','link.updated'],['link.password.delete','link.updated'],
  ['link.usage.put','link.updated'],['link.usage.delete','link.updated'],['link.usage.reset','link.updated'],
  ['link.expired','link.expired'],['link.limit_reached','link.limit_reached'],
  ['link.unhealthy','link.unhealthy'],['link.recovered','link.recovered'],
]);
type Outbox={id:string;event_type:string;resource_id:string;payload_json:string;created_at:number};
type Row=Sealed & {revision:number;deliveryId:string;eventId:string;event:WebhookEvent['event'];
  occurredAt:number;linkId:string|null;linkRevision:number|null;attempts:number};
export type Lease=Row & {token:string};

const due=`d.status IN ('queued','running') AND ((d.status='queued' AND d.next_retry_at<=${now})
  OR (d.status='running' AND d.lease_until<=${now}))`;
const active=`w.id=d.webhook_id AND w.enabled=1 AND w.deleted_at IS NULL
  AND EXISTS(SELECT 1 FROM principals a WHERE a.id=w.owner_id AND a.enabled=1 AND a.type='owner'
    AND EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='webhooks:manage')
    AND EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read'))
  AND (d.event_type='webhook.test' OR EXISTS(SELECT 1 FROM webhook_subscriptions s
    WHERE s.webhook_id=w.id AND s.event_type=d.event_type))`;
const held=`d.id=? AND d.status='running' AND d.lease_token=? AND d.lease_until>${now}`;
const withKeys=`w.key_version IN (SELECT value FROM json_each(?))`;
const pending=`webhook_staged_at IS NULL AND substr(event_type,1,5)='link.' AND event_type!='link.clicked'`;

function revision(event:Outbox) {
  try {
    const value=JSON.parse(event.payload_json);
    if (validId(event.id) && validId(event.resource_id) && value?.schemaVersion===1 && value.linkId===event.resource_id &&
      Number.isSafeInteger(value.revision) && value.revision>=1 && Number.isSafeInteger(event.created_at) &&
      event.created_at>=0 && event.created_at<=253402300799999) return value.revision as number;
  } catch { /* Keep the original in the outbox without copying private fields. */ }
  return null;
}

export class WebhookStore {
  private readonly versions:string;
  constructor(private readonly db:CoreD1,keys:WebhookKeys) {
    this.versions=JSON.stringify(Object.keys(keys.versions).map(Number).filter(version=>
      Number.isSafeInteger(version) && version>0 && /^[a-f0-9]{64}$/.test(keys.versions[version]??'')));
  }
  private s(sql:string,...values:(string|number|null)[]) {return this.db.prepare(sql).bind(...values);}

  // One subscription per step keeps fanout bounded. The publication marker
  // advances only once every eligible subscription has a durable delivery.
  async stage() {
    const event=await this.s(`SELECT id,event_type,resource_id,payload_json,created_at FROM outbox_events
      WHERE ${pending} ORDER BY created_at,id LIMIT 1`).first<Outbox>();
    if (!event) return null;
    const type=types.get(event.event_type);
    const version=revision(event);
    const unchanged=`o.id=? AND o.event_type=? AND o.resource_id=? AND o.payload_json=?
      AND o.created_at=? AND o.webhook_staged_at IS NULL`;
    const values=[event.id,event.event_type,event.resource_id,event.payload_json,event.created_at];
    if (!type || version===null) {
      await this.s(`UPDATE outbox_events AS o SET webhook_staged_at=${now},webhook_stage_error='invalid-event'
        WHERE ${unchanged} RETURNING id`,...values).first();
      return false;
    }
    const recipients=`FROM webhook_subscriptions s JOIN webhooks w ON w.id=s.webhook_id
      WHERE s.event_type=? AND w.enabled=1 AND w.deleted_at IS NULL
        AND (o.created_at>s.subscribed_at OR (o.created_at=s.subscribed_at AND o.rowid>s.after_rowid))
        AND NOT EXISTS(SELECT 1 FROM webhook_deliveries d WHERE d.webhook_id=w.id AND d.event_id=o.id)`;
    const result=await this.db.batch([
      this.s(`INSERT INTO webhook_deliveries(id,webhook_id,event_id,event_type,occurred_at,link_id,link_revision,
          status,next_retry_at,dispatch_at,created_at,updated_at)
        SELECT ?,(SELECT w.id ${recipients} ORDER BY w.id LIMIT 1),o.id,?,o.created_at,o.resource_id,?,
          'queued',${now},${now},${now},${now} FROM outbox_events o
        WHERE ${unchanged} AND EXISTS(SELECT 1 ${recipients}) ON CONFLICT(webhook_id,event_id) DO NOTHING`,
      uuidV7(Date.now()),type,type,version,...values,type),
      this.s(`UPDATE outbox_events AS o SET webhook_staged_at=${now}
        WHERE ${unchanged} AND NOT EXISTS(SELECT 1 ${recipients})`,...values,type),
    ]);
    if (result.length!==2 || result.some(row=>!row.success)) throw Error('webhook-stage');
    return result[0]!.meta.changes===1;
  }

  async reserve() {
    return this.s(`UPDATE webhook_deliveries SET dispatch_at=${now}+60000
      WHERE id=(SELECT d.id FROM webhook_deliveries d JOIN webhooks w ON ${active}
        WHERE ${due} AND ${withKeys} AND d.dispatch_at<=${now} ORDER BY d.dispatch_at,d.id LIMIT 1)
      RETURNING id`,this.versions).first<{id:string}>();
  }

  async claim(id:string):Promise<Lease|null> {
    const token=crypto.randomUUID();
    const changed=await this.s(`UPDATE webhook_deliveries AS d SET
      status=CASE WHEN attempts>=6 THEN 'failed' ELSE 'running' END,
      last_error=CASE WHEN attempts>=6 THEN 'lease-expired' END,status_code=NULL,next_retry_at=NULL,
      lease_token=CASE WHEN attempts<6 THEN ? END,lease_until=CASE WHEN attempts<6 THEN ${now}+30000 END,
      total_attempts=total_attempts+CASE WHEN attempts<6 THEN 1 ELSE 0 END,attempts=min(attempts+1,6),updated_at=${now}
      WHERE d.id=? AND ${due} AND EXISTS(SELECT 1 FROM webhooks w WHERE ${active} AND ${withKeys}) RETURNING status`,
    token,id,this.versions).first<{status:string}>();
    if (changed?.status!=='running') return null;
    const row=await this.s(`SELECT w.id,w.host,w.generation,w.key_version AS keyVersion,w.nonce,w.ciphertext,w.revision,
      d.id AS deliveryId,d.event_id AS eventId,d.event_type AS event,d.occurred_at AS occurredAt,
      d.link_id AS linkId,d.link_revision AS linkRevision,d.attempts
      FROM webhook_deliveries d JOIN webhooks w ON ${active} WHERE ${held}`,id,token).first<Row>();
    if (!row) {await this.defer({deliveryId:id,token});return null;}
    return {...row,token};
  }

  async current(job:Lease) {
    return this.s(`SELECT d.id FROM webhook_deliveries d JOIN webhooks w ON ${active}
      WHERE ${held} AND w.revision=? AND w.generation=? AND w.key_version=? AND w.nonce=?`,
    job.deliveryId,job.token,job.revision,job.generation,job.keyVersion,job.nonce).first();
  }

  async defer(job:Pick<Lease,'deliveryId'|'token'>) {
    return this.s(`UPDATE webhook_deliveries AS d SET status='queued',attempts=attempts-1,total_attempts=total_attempts-1,
      next_retry_at=${now},dispatch_at=${now},lease_token=NULL,lease_until=NULL,updated_at=${now}
      WHERE ${held} RETURNING id`,job.deliveryId,job.token).first();
  }

  async finish(job:Lease,error:DeliveryFailure|null,status:number|null) {
    const retry=error==='timeout' || error==='upstream';
    const delay=retry && job.attempts<6 ? 30*4**(job.attempts-1) : 0;
    const changed=await this.s(`UPDATE webhook_deliveries AS d SET status=?,last_error=?,status_code=?,
      next_retry_at=CASE WHEN ?>0 THEN ${now}+? END,dispatch_at=${now}+?,updated_at=${now},lease_token=NULL,lease_until=NULL
      WHERE ${held} RETURNING id`,delay?'queued':error?'failed':'delivered',error,status,delay,delay*1000,
    delay*1000+60000,job.deliveryId,job.token).first();
    return changed ? delay : 0;
  }
}
