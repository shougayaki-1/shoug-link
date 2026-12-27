import { NO_CAPTURE_RESTRICTIONS, type CoreD1, type Statement } from '@shoug-link/core-db';
import type { Metadata } from './metadata.js';
import type { Failure } from './capture.js';

type Payload={linkId:string;revision:number};
type Event={id:string;resource_id:string;payload_json:string};
export type Claim={id:string;attempts:number;token:string;payload:Payload};
export type Target=Claim & {source:string};
export const maxAttempts=5;
const leaseMs=30_000;
const redispatchMs=60_000;
export const now="(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const edits="metadata_staged_at IS NULL AND event_type IN ('link.create','link.edit','link.restore')";
const releases="metadata_staged_at IS NULL AND event_type IN ('link.usage.delete','link.password.delete')";
const pending=`((${edits}) OR (${releases}))`;
const due=`type=? AND status IN ('queued','running') AND
  ((status='queued' AND scheduled_at<=${now}) OR (status='running' AND lease_until<=${now}))`;
const idPattern=/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const validId=(id:unknown):id is string=>typeof id==='string' && idPattern.test(id);

// Alias-only revisions do not publish another metadata event. Require a
// contiguous history with the very same source, including every alias edit.
export function sourceMatches(version:'?'|'m.source_revision') {
  return `${NO_CAPTURE_RESTRICTIONS} AND EXISTS (SELECT 1 FROM link_versions v WHERE v.link_id=l.id AND v.version=${version}
    AND v.version<=l.revision AND json_extract(v.snapshot_json,'$.destinationUrl')=l.destination_url
    AND (v.version=l.revision OR l.revision-v.version=(
      SELECT COUNT(*) FROM link_versions a WHERE a.link_id=l.id
        AND a.version>v.version AND a.version<=l.revision
        AND a.change_summary IN ('link.alias.create','link.alias.edit','link.alias.delete')
        AND json_extract(a.snapshot_json,'$.destinationUrl')=l.destination_url)))`;
}

function payload(json:string):Payload|null {
  try {
    const value=JSON.parse(json);
    if (value?.schemaVersion===1 && validId(value.linkId) &&
        Number.isSafeInteger(value.revision) && value.revision>0) {
      return {linkId:value.linkId,revision:value.revision};
    }
  } catch { /* Reject, never copy or log a malformed event. */ }
  return null;
}

export class JobStore {
  constructor(protected readonly db:CoreD1,private readonly kind:'metadata'|'health') {}
  protected s(sql:string,...values:(number|string|null)[]) { return this.db.prepare(sql).bind(...values); }
  protected async pair(a:Statement,b:Statement) {
    const results=await this.db.batch([a,b]);
    if (results.length!==2 || results.some(row=>!row.success)) throw Error('job-storage');
    return results[1]!.meta.changes===1;
  }

  // Reserve a short re-dispatch window before send. A crash before send, a
  // dropped message or an expired queue entry will be retried from D1.
  async reserveDispatch() {
    return this.s(`UPDATE jobs SET dispatch_at=${now}+?,updated_at=${now}
      WHERE id=(SELECT id FROM jobs WHERE ${due} AND dispatch_at<=${now}
        ORDER BY dispatch_at,id LIMIT 1) RETURNING id`,redispatchMs,this.kind).first<{id:string}>();
  }

  async claim(id:string):Promise<Claim|null> {
    const token=crypto.randomUUID();
    const row=await this.s(`UPDATE jobs SET
      status=CASE WHEN attempts>=? THEN 'failed' ELSE 'running' END,
      last_error=CASE WHEN attempts>=? THEN 'lease-expired' ELSE NULL END,
      lease_token=CASE WHEN attempts<? THEN ? END,lease_until=CASE WHEN attempts<? THEN ${now}+? END,
      attempts=min(attempts+1,?),updated_at=${now}
      WHERE id=? AND ${due} RETURNING status,payload_json,attempts`,
    maxAttempts,maxAttempts,maxAttempts,token,maxAttempts,leaseMs,maxAttempts,id,this.kind)
      .first<{status:string;payload_json:string;attempts:number}>();
    if (!row || row.status!=='running') return null;
    const data=payload(row.payload_json);
    if (!data) {
      await this.fail({id,token},'invalid-event',0);
      return null;
    }
    return {id,token,payload:data,attempts:row.attempts};
  }

  async target(job:Claim):Promise<Target|null> {
    const {linkId,revision}=job.payload;
    const eligibility=this.kind==='health' ? `AND l.revision=?
      AND (l.starts_at IS NULL OR l.starts_at<=${now}) AND (l.expires_at IS NULL OR l.expires_at>${now})` : '';
    const row=await this.s(`SELECT l.destination_url AS source FROM links l
      JOIN jobs j ON j.id=? AND j.status='running' AND j.lease_token=? AND j.lease_until>${now}
      WHERE l.id=? AND ${sourceMatches('?')} AND l.status='active' ${eligibility}`,
    job.id,job.token,linkId,revision,...(eligibility?[revision]:[]))
      .first<{source:string}>();
    return row ? {...job,source:row.source} : null;
  }

  async supersede(job:Claim) {
    await this.s(`UPDATE jobs SET status='superseded',lease_token=NULL,lease_until=NULL,updated_at=${now}
      WHERE id=? AND status='running' AND lease_token=? AND lease_until>${now} RETURNING id`,
    job.id,job.token).first();
  }

  async fail(job:Pick<Claim,'id'|'token'>,reason:Failure|'invalid-event',retrySeconds:number) {
    const delayMs=retrySeconds*1000;
    return this.s(`UPDATE jobs SET status=?,scheduled_at=${now}+?,dispatch_at=${now}+?,
      lease_token=NULL,lease_until=NULL,last_error=?,updated_at=${now}
      WHERE id=? AND status='running' AND lease_token=? AND lease_until>${now} RETURNING id`,
    retrySeconds?'queued':'failed',delayMs,delayMs+redispatchMs,reason,job.id,job.token).first();
  }

}

export class MetadataStore extends JobStore {
  constructor(db:CoreD1) {super(db,'metadata');}
  // The outbox event ID is also the stable job ID. Publication to a broker
  // happens later. A lost response cannot create another job or hide an event.
  async stage() {
    // Merge the two ordered partial indexes. One expanded IN clause instead
    // scans and sorts the whole outbox on every poll, including empty polls.
    const event=await this.s(`SELECT id,resource_id,payload_json,created_at FROM outbox_events WHERE ${edits}
      UNION ALL SELECT id,resource_id,payload_json,created_at FROM outbox_events WHERE ${releases}
      ORDER BY created_at,id LIMIT 1`).first<Event>();
    if (!event) return null;
    const data=payload(event.payload_json);
    const valid=validId(event.id) && data?.linkId===event.resource_id;
    const content=valid ? JSON.stringify({schemaVersion:1,...data}) : '{}';
    return this.pair(
      this.s(`INSERT INTO jobs(id,type,payload_json,status,scheduled_at,dispatch_at,last_error,created_at,updated_at)
        SELECT id,'metadata',?,CASE WHEN ?=0 THEN 'failed'
          WHEN EXISTS(SELECT 1 FROM links l WHERE l.id=outbox_events.resource_id AND ${NO_CAPTURE_RESTRICTIONS})
            THEN 'queued' ELSE 'superseded' END,${now},${now},?,${now},${now} FROM outbox_events
        WHERE id=? AND resource_id=? AND payload_json=? AND ${pending}
        ON CONFLICT(id) DO NOTHING`,
      content,Number(valid),valid?null:'invalid-event',
      event.id,event.resource_id,event.payload_json),
      this.s(`UPDATE outbox_events SET metadata_staged_at=${now}
        WHERE id=? AND resource_id=? AND payload_json=? AND ${pending}
          AND EXISTS (SELECT 1 FROM jobs j WHERE j.id=outbox_events.id AND j.type='metadata' AND j.payload_json=?)`,
      event.id,event.resource_id,event.payload_json,content));
  }

  async complete(job:Target,metadata:Metadata) {
    const {id,token,source,payload:{linkId,revision}}=job;
    const current=`l.id=? AND ${sourceMatches('?')} AND l.destination_url=? AND l.status='active'`;
    // The lease must remain current through the *last* statement. A suppressed
    // write or a lease expiring in the batch triggers a NOT NULL rollback.
    return this.pair(
      this.s(`INSERT INTO link_metadata(link_id,source_revision,title,description,site_name,fetched_at)
        SELECT l.id,l.revision,?,?,?,${now} FROM links l JOIN jobs j
          ON j.id=? AND j.status='running' AND j.lease_token=? AND j.lease_until>${now}
        WHERE ${current}
        ON CONFLICT(link_id) DO UPDATE SET source_revision=excluded.source_revision,
          title=excluded.title,description=excluded.description,site_name=excluded.site_name,fetched_at=excluded.fetched_at`,
      metadata.title,metadata.description,metadata.siteName,id,token,linkId,revision,source),
      this.s(`UPDATE jobs SET status=CASE
          WHEN changes()=1 AND lease_until>${now} THEN 'completed'
          WHEN changes()=0 AND NOT EXISTS(SELECT 1 FROM links l WHERE ${current}) THEN 'superseded'
          ELSE NULL END,lease_token=NULL,lease_until=NULL,updated_at=${now}
        WHERE id=? AND status='running' AND lease_token=? AND (changes()=1 OR lease_until>${now})`,
      linkId,revision,source,id,token));
  }
}

// Only for an already-authorized caller. No user setting, revision or history
// is rewritten by a metadata job. Never surface a prior destination's title.
export function readMetadata(db:CoreD1,linkId:string) {
  return db.prepare(`SELECT COALESCE(NULLIF(l.title,''),m.title) AS title,
      COALESCE(l.description,m.description) AS description,m.site_name AS siteName,m.fetched_at AS fetchedAt
    FROM links l LEFT JOIN link_metadata m ON m.link_id=l.id AND ${sourceMatches('m.source_revision')}
    WHERE l.id=? AND l.status<>'deleted'`).bind(linkId)
    .first<Metadata & {fetchedAt:number|null}>();
}
