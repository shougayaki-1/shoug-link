import type { Hono, Context } from 'hono';
import { uuidV7 } from '@shoug-link/core-db';
import { configured, endpointHost, seal, rotate, type Sealed, type WebhookConfig } from '@shoug-link/webhooks';
import { linkId, pageQuery } from '@shoug-link/admin-contract/links';
import { createWebhook, editWebhook, rotateWebhook, webhookPage, deliveryPage, webhookReceipt, deliveryReceipt,
  type Subscription } from '@shoug-link/admin-contract/webhooks';
import type { AdminD1, ApiContext, AliasHelpers } from './index.js';

type API=Context<{Variables:ApiContext}>;
type Helpers=AliasHelpers & {filterFingerprint:(value:unknown)=>Promise<string>};
type Values=(string|number|null)[];
type Operation='create'|'edit'|'delete'|'rotate'|'test'|'retry';
type HookRow={id:string;name:string;host:string;generation:number;revision:number;
  enabled:number;events:string;created_at:number;updated_at:number};
type DeliveryRow={id:string|null;webhook_id:string;event_id:string;event_type:string;
  status:string;attempts:number;total_attempts:number;last_error:string|null;status_code:number|null;
  next_retry_at:number|null;created_at:number;updated_at:number;can_retry:number};
type State=HookRow & Sealed & {event_id:string|null;attempts:number|null};
const now="(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const selectedEvents=`(SELECT json_group_array(event_type) FROM
  (SELECT event_type FROM webhook_subscriptions WHERE webhook_id=w.id ORDER BY event_type))`;
const retryable=`w.enabled=1 AND d.status='failed' AND (d.event_type='webhook.test' OR
  EXISTS(SELECT 1 FROM webhook_subscriptions s WHERE s.webhook_id=w.id AND s.event_type=d.event_type))`;
const limited=`(SELECT count(*) FROM audit_logs WHERE actor_id=a.id AND action='webhook.test'
  AND created_at>${now}-60000)>=5`;
const iso=(milliseconds:number)=>new Date(milliseconds).toISOString();

export function webhookGet(request:Request) {
  return request.method==='GET' && /^\/internal\/api\/webhooks(?:\/[a-f0-9-]{36}\/deliveries)?$/
    .test(new URL(request.url).pathname);
}

export function registerWebhooks(app:Hono<{Variables:ApiContext}>,db:AdminD1,base:string,
    config:WebhookConfig|undefined,helpers:Helpers) {
  const {principalFilter,problem,readBody,safeHeaders,etag,parseRevision,IDEMPOTENCY_KEY,filterFingerprint}=helpers;
  const guard=`${principalFilter} AND EXISTS(SELECT 1 FROM principal_permissions p
    WHERE p.principal_id=a.id AND p.permission='links:read')`;
  const s=(sql:string,...values:Values)=>db.prepare(sql).bind(...values);
  const proof=(c:API)=>{
    const owner=c.get('owner');
    return [owner.issuer,owner.subject,owner.expiresAtSeconds,'webhooks:manage'];
  };

  async function list(c:API,history:boolean) {
    const requestId=c.get('requestId');
    const denied=()=>problem(requestId,'forbidden','webhooks_denied');
    const invalid=()=>problem(requestId,'invalid','invalid_webhook_query');
    if (!configured(config)) return problem(requestId,'unavailable','webhooks_unavailable');
    const id=c.req.param('id')??'';
    if (history && !linkId.safeParse(id).success) return problem(requestId,'webhookMissing','not_found');
    const params=new URL(c.req.url).searchParams;
    const parsed=pageQuery.safeParse(Object.fromEntries(params));
    if (!parsed.success || params.size!==Object.keys(parsed.data).length) return invalid();
    const {cursor}=parsed.data;
    const limit=Number(parsed.data.limit??50);
    const prefix=history?'deliveries.'+id+'.':'webhooks.';
    const after=cursor?.slice(prefix.length);
    if (cursor && (!cursor.startsWith(prefix) || !linkId.safeParse(after).success)) return invalid();
    const actor=`SELECT a.id FROM principals a WHERE ${guard}`;
    if (!history) {
      const result=await s(`WITH admitted AS (${actor}),page AS (
          SELECT w.id,w.name,w.host,w.generation,w.revision,w.enabled,w.created_at,w.updated_at,${selectedEvents} AS events
          FROM webhooks w JOIN admitted ON admitted.id=w.owner_id
          WHERE w.deleted_at IS NULL AND w.id>? ORDER BY w.id LIMIT ?)
        SELECT page.* FROM admitted LEFT JOIN page ON 1=1 ORDER BY page.id`,...proof(c),after??'',limit+1).all<HookRow>();
      if (!result.success) throw Error('webhook-list');
      if (!result.results.length) return denied();
      const items=result.results.filter(r=>r.id).slice(0,limit).map(row=>({
        id:row.id,name:row.name,host:row.host,generation:row.generation,revision:row.revision,
        etag:etag(row.id,row.revision),enabled:row.enabled===1,events:JSON.parse(row.events),
        createdAt:iso(row.created_at),updatedAt:iso(row.updated_at),
      }));
      return Response.json(webhookPage.parse({items,nextCursor:result.results.length>limit ? prefix+items.at(-1)!.id : null}),
        {headers:safeHeaders});
    }
    const result=await s(`WITH admitted AS (${actor}),target AS (
        SELECT w.id,w.enabled FROM webhooks w JOIN admitted ON admitted.id=w.owner_id WHERE w.id=? AND w.deleted_at IS NULL),
      page AS (SELECT d.id,d.event_id,d.event_type,d.status,d.attempts,d.total_attempts,d.last_error,d.status_code,
          d.next_retry_at,d.created_at,d.updated_at,${retryable} AS can_retry
        FROM webhook_deliveries d JOIN target w ON w.id=d.webhook_id WHERE d.id<? ORDER BY d.id DESC LIMIT ?)
      SELECT target.id AS webhook_id,page.* FROM admitted LEFT JOIN target ON 1=1 LEFT JOIN page ON 1=1 ORDER BY page.id DESC`,
    ...proof(c),id,after??'~',limit+1).all<DeliveryRow>();
    if (!result.success) throw Error('webhook-history');
    if (!result.results.length) return denied();
    if (!result.results[0]?.webhook_id) return problem(requestId,'webhookMissing','not_found');
    const items=result.results.filter(r=>r.id).slice(0,limit).map(row=>({
      id:row.id,webhookId:row.webhook_id,eventId:row.event_id,event:row.event_type,status:row.status,
      attempts:row.attempts,totalAttempts:row.total_attempts,lastError:row.last_error,statusCode:row.status_code,
      nextRetryAt:row.next_retry_at===null?null:iso(row.next_retry_at),createdAt:iso(row.created_at),
      updatedAt:iso(row.updated_at),canRetry:row.can_retry===1,
    }));
    return Response.json(deliveryPage.parse({items,nextCursor:result.results.length>limit ? prefix+items.at(-1)!.id : null}),
      {headers:safeHeaders});
  }

  async function change(c:API,op:Operation) {
    const requestId=c.get('requestId'),id=c.req.param('id')??'';
    const denied=()=>problem(requestId,'forbidden','webhooks_denied');
    const invalid=()=>problem(requestId,'input','invalid_webhook_settings');
    const stale=()=>problem(requestId,'stale','revision_mismatch');
    const missing=()=>problem(requestId,'webhookMissing','not_found');
    const unavailable=()=>problem(requestId,'unavailable','webhooks_unavailable');
    if (!configured(config)) return unavailable();
    const actor=await s(`SELECT a.id FROM principals a WHERE ${guard}`,...proof(c)).first<{id:string}>();
    if (!actor) return denied();
    if (op!=='create' && !linkId.safeParse(id).success) return missing();
    const delivery=op==='test'||op==='retry';
    const bodyless=delivery || op==='delete';
    if (new URL(c.req.url).search || (bodyless && c.req.raw.body!==null))
      return problem(requestId,'invalid','unexpected_body_or_query');
    const key=c.req.header('idempotency-key')??'';
    if (!IDEMPOTENCY_KEY.test(key)) return problem(requestId,'invalid','idempotency_key_required');
    const match=c.req.header('if-match');
    if (!delivery && op!=='create' && match===undefined) return problem(requestId,'precondition','if_match_required');
    const expected=!delivery && op!=='create' ? parseRevision(match!,id) : 0;
    if (expected===null) return stale();
    const input=bodyless ? null : await readBody(c.req.raw);
    const create=op==='create' ? createWebhook.safeParse(input) : null;
    const edit=op==='edit' ? editWebhook.safeParse(input) : null;
    const rotation=op==='rotate' ? rotateWebhook.safeParse(input) : null;
    if ((create&&!create.success) || (edit&&!edit.success) || (rotation&&!rotation.success)) return invalid();
    const action='webhook.'+op;
    const hash=await filterFingerprint([id,expected,create?.data??edit?.data??rotation?.data??null]);
    const authorized=`${guard} AND a.id=?`,values=[...proof(c),actor.id];
    const receipt=async()=>{
      const row=await s(`SELECT k.request_hash,k.response_json FROM principals a LEFT JOIN idempotency_keys k
          ON k.principal_id=a.id AND k.operation=? AND k.key=? AND k.expires_at>${now}
        WHERE ${authorized}`,action,key,...values).first<{request_hash:string|null;response_json:string|null}>();
      if (!row) return denied();
      if (row.response_json===null) return null;
      if (row.request_hash!==hash) return problem(requestId,'conflict','idempotency_conflict');
      const saved=JSON.parse(row.response_json);
      if (delivery) return Response.json(deliveryReceipt.parse(saved),{status:202,headers:safeHeaders});
      const body=webhookReceipt.parse(saved);
      return Response.json(body,{status:op==='create'?201:200,headers:{...safeHeaders,ETag:etag(body.id,body.revision)}});
    };
    const prior=await receipt();
    if (prior) return prior;
    const retry=op==='retry';
    const current=op==='create' ? null : await s(`SELECT w.id,w.name,w.host,w.generation,w.revision,w.enabled,
        w.key_version AS keyVersion,w.nonce,w.ciphertext,${selectedEvents} AS events,
        ${retry?'d.event_id,d.total_attempts AS attempts':'NULL AS event_id,NULL AS attempts'}
      FROM principals a JOIN webhooks w ON w.owner_id=a.id
      ${retry?'JOIN webhook_deliveries d ON d.webhook_id=w.id':''}
      WHERE ${retry?'d.id':'w.id'}=? AND w.deleted_at IS NULL AND ${authorized}`,id,...values).first<State>();
    if (op!=='create' && !current) return await receipt()??missing();
    if (expected && current?.revision!==expected) return await receipt()??stale();
    const hookId=current?.id??uuidV7(Date.now());
    const auditId=uuidV7(Date.now());
    const anchor='EXISTS(SELECT 1 FROM audit_logs WHERE id=?)';
    const restriction=op==='create' ? '1=1' : `EXISTS(SELECT 1 FROM webhooks w
      ${retry?'JOIN webhook_deliveries d ON d.webhook_id=w.id':''}
      WHERE w.owner_id=a.id AND w.id=? AND w.deleted_at IS NULL AND w.revision=?
        ${retry?`AND d.id=? AND d.total_attempts=? AND ${retryable}`:op==='test'?'AND w.enabled=1':''})`;
    const condition=current ? [hookId,current.revision,...(retry?[id,current.attempts]:[])] : [];
    const writes=[
      s(`INSERT INTO audit_logs(id,actor_id,action,resource_id,result,request_id,created_at)
        SELECT ?,a.id,?,?,'applied',?,${now} FROM principals a WHERE ${authorized} AND ${restriction}
          ${op==='test'?`AND NOT (${limited})`:''}
          AND NOT EXISTS(SELECT 1 FROM idempotency_keys WHERE principal_id=a.id AND operation=? AND key=? AND expires_at>${now})`,
      auditId,action,retry?id:hookId,requestId,...values,...condition,action,key),
    ];
    let response:string,success:string,checks:Values;
    if (delivery) {
      const deliveryId=retry?id:uuidV7(Date.now());
      const eventId=current?.event_id??uuidV7(Date.now());
      response=JSON.stringify({webhookId:hookId,deliveryId,eventId});
      writes.push(retry ? s(`UPDATE webhook_deliveries SET status='queued',attempts=0,next_retry_at=${now},
          dispatch_at=${now},updated_at=${now} WHERE id=? AND status='failed' AND ${anchor}`,id,auditId)
        : s(`INSERT INTO webhook_deliveries(id,webhook_id,event_id,event_type,occurred_at,status,next_retry_at,
            dispatch_at,created_at,updated_at) SELECT ?,?,?,'webhook.test',${now},'queued',${now},${now},${now},${now}
          WHERE ${anchor}`,deliveryId,hookId,eventId,auditId));
      success="EXISTS(SELECT 1 FROM webhook_deliveries WHERE id=? AND webhook_id=? AND event_id=? AND status='queued' AND attempts=0)";
      checks=[deliveryId,hookId,eventId];
    } else {
      const revision=expected+1;
      const enabled=Number(op!=='delete' && (create?.data.enabled??edit?.data.enabled??current?.enabled===1));
      const events:Subscription[]=op==='delete' ? [] : create?.data.events??edit?.data.events??JSON.parse(current!.events);
      const eventList=JSON.stringify([...events].sort());
      response=JSON.stringify({id:hookId,revision});
      if (create) {
        const data=create.data;
        if (!endpointHost(data.endpoint,config)) return invalid();
        const box=await seal(config,hookId,1,data.endpoint,data.signingSecret);
        writes.push(s(`INSERT INTO webhooks(id,owner_id,name,host,generation,key_version,nonce,ciphertext,revision,enabled,created_at,updated_at)
          SELECT ?,?,?,?,1,?,?,?,1,?,${now},${now} WHERE ${anchor}`,
        hookId,actor.id,data.name,box.host,box.keyVersion,box.nonce,box.ciphertext,enabled,auditId));
      } else if (rotation) {
        let box:Sealed;
        try {box=await rotate(config,current!,rotation.data.signingSecret);}
        catch {return await receipt()??invalid();}
        writes.push(s(`UPDATE webhooks SET generation=?,key_version=?,nonce=?,ciphertext=?,revision=?,updated_at=${now}
          WHERE id=? AND ${anchor}`,box.generation,box.keyVersion,box.nonce,box.ciphertext,revision,id,auditId));
      } else {
        writes.push(s(`UPDATE webhooks SET name=?,enabled=?,revision=?,updated_at=${now}
          ${op==='delete'?`,deleted_at=${now},nonce=NULL,ciphertext=NULL`:''}
          WHERE id=? AND ${anchor}`,edit?.data.name??current!.name,enabled,revision,hookId,auditId));
      }
      if (!rotation) {
        // Reset the high-water mark for newly subscribed events and re-enables.
        // Preserve unaffected subscriptions so pending events remain eligible.
        const resume=enabled && current?.enabled===0;
        writes.push(
          s(`DELETE FROM webhook_subscriptions WHERE webhook_id=? AND ${anchor}
            AND (?=1 OR event_type NOT IN (SELECT value FROM json_each(?)))`,hookId,auditId,Number(resume),eventList),
          s(`INSERT INTO webhook_subscriptions(webhook_id,event_type,subscribed_at,after_rowid)
            SELECT ?,value,${now},COALESCE((SELECT max(rowid) FROM outbox_events),0) FROM json_each(?)
            WHERE ${anchor} ON CONFLICT(webhook_id,event_type) DO NOTHING`,hookId,eventList,auditId),
          s(`UPDATE webhook_deliveries SET status='cancelled',lease_token=NULL,lease_until=NULL,next_retry_at=NULL,updated_at=${now}
            WHERE webhook_id=? AND status IN ('queued','running','failed') AND ${anchor}
              AND (?=0 OR (event_type!='webhook.test' AND event_type NOT IN (SELECT value FROM json_each(?))))`,
          hookId,auditId,enabled,eventList),
        );
      }
      success=`EXISTS(SELECT 1 FROM webhooks w WHERE w.id=? AND w.owner_id=? AND w.revision=?
        AND w.enabled=? AND ${selectedEvents}=?)`;
      checks=[hookId,actor.id,revision,enabled,eventList];
    }

    // Only a fresh audit row can drive effects. The business result, current
    // owner, JWT deadline and receipt must all survive in the same D1 batch.
    writes.push(
      s(`INSERT INTO idempotency_keys(principal_id,operation,key,request_hash,response_json,expires_at)
        SELECT ?,?,CASE WHEN ${success} AND EXISTS(SELECT 1 FROM principals a WHERE ${authorized}) THEN ? ELSE NULL END,
          ?,?,${now}+86400000 WHERE ${anchor}
        ON CONFLICT(principal_id,operation,key) DO UPDATE SET request_hash=excluded.request_hash,
          response_json=excluded.response_json,expires_at=excluded.expires_at WHERE idempotency_keys.expires_at<=${now}`,
      actor.id,action,...checks,...values,key,hash,response,auditId),
      s(`UPDATE audit_logs SET result=CASE WHEN changes()=1 AND EXISTS(SELECT 1 FROM principals a WHERE ${authorized})
          THEN 'applied' ELSE NULL END WHERE id=?`,...values,auditId),
    );
    const result=await db.batch(writes);
    if (result.length!==writes.length || result.some(row=>!row.success)) throw Error('webhook-write');
    const saved=await receipt();
    if (saved) return saved;
    if (op==='test') {
      const row=await s(`SELECT ${limited} AS limited FROM principals a WHERE ${authorized}`,...values).first<{limited:number}>();
      if (!row) return denied();
      if (row.limited) return problem(requestId,'rate','webhook_test_limited');
    }
    return delivery ? problem(requestId,'conflict','delivery_ineligible') : stale();
  }

  app.get(base+'/webhooks',c=>list(c,false));
  app.get(base+'/webhooks/:id/deliveries',c=>list(c,true));
  app.post(base+'/webhooks',c=>change(c,'create'));
  app.patch(base+'/webhooks/:id',c=>change(c,'edit'));
  app.delete(base+'/webhooks/:id',c=>change(c,'delete'));
  app.post(base+'/webhooks/:id/rotate-secret',c=>change(c,'rotate'));
  app.post(base+'/webhooks/:id/test',c=>change(c,'test'));
  app.post(base+'/webhook-deliveries/:id/retry',c=>change(c,'retry'));
}
