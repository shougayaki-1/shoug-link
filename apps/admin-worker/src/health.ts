import type { Context, Hono } from 'hono';
import { NO_CAPTURE_RESTRICTIONS, uuidV7 } from '@shoug-link/core-db';
import { linkId, pageQuery } from '@shoug-link/admin-contract/links';
import { checkReceipt, checksPage, healthPage, healthQuery, healthSummary } from '@shoug-link/admin-contract/health';
import type { AdminD1, ApiContext } from './index.js';

// No deployed binding enables these inputs. Synthetic callers can exercise
// authenticated reads and job admission independently of the network gate.
export type HealthConfig={healthRead?:boolean;healthCheck?:boolean};
type Helpers={
  problem:(id:string,kind:'invalid'|'forbidden'|'missing'|'unavailable'|'conflict'|'rate',code:string)=>Response;
  principalFilter:string;
  safeHeaders:HeadersInit;
  filterFingerprint:(value:unknown)=>Promise<string>;
};
type RecordRow={linkId:string|null;slug:string;domain:string;status:string;statusCode:number|null;
  checkedAt:number|null;consecutiveFailures:number;pending:number;eligible:number;permitted:number};
type CheckRow={linkId:string|null;id:string|null;result:string;statusCode:number|null;checkedAt:number;attempt:number;revision:number};
type ReceiptRow={id:string|null;request_hash:string|null;response_json:string|null;eligible:number;limited:number};
type API=Context<{Variables:ApiContext}>;
const now="(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const permission="EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='health:check')";
const eligible=`${NO_CAPTURE_RESTRICTIONS} AND l.status='active' AND (l.starts_at IS NULL OR l.starts_at<=${now}) AND (l.expires_at IS NULL OR l.expires_at>${now})`;
const limited=`(SELECT count(*) FROM audit_logs WHERE actor_id=a.id AND action='health.check'
  AND created_at>${now}-60000)>=10`;
const operation='admin-v1-health-check';
const iso=(value:number)=>new Date(value).toISOString();

export function healthGet(request:Request) {
  return request.method==='GET' && /^\/internal\/api\/(?:health\/links|links\/[a-f0-9-]{36}\/health\/checks)$/
    .test(new URL(request.url).pathname);
}

export function registerHealth(app:Hono<{Variables:ApiContext}>,db:AdminD1,base:string,
    config:HealthConfig,{problem,safeHeaders,principalFilter,filterFingerprint}:Helpers) {
  const s=(sql:string,...values:(string|number|null)[])=>db.prepare(sql).bind(...values);
  const json=(value:unknown,status=200)=>Response.json(value,{status,headers:safeHeaders});
  async function route(c:API,view:'all'|'one'|'history'|'manual') {
    const owner=c.get('owner'),requestId=c.get('requestId');
    const invalid=()=>problem(requestId,'invalid','invalid_health_request');
    const missing=()=>problem(requestId,'missing','not_found');
    const denied=()=>problem(requestId,'forbidden','health_denied');
    const access=[owner.issuer,owner.subject,owner.expiresAtSeconds,'links:read'];
    const guard=principalFilter+(view==='manual' ? ' AND '+permission : '');
    const actor=await s(`SELECT a.id FROM principals a WHERE ${guard}`,...access).first<{id:string}>();
    if (!actor) return denied();
    if (config.healthRead!==true || (view==='manual' && config.healthCheck!==true))
      return problem(requestId,'unavailable','health_unavailable');
    const id=view==='all' ? null : c.req.param('id')??null;
    if (view!=='all' && !linkId.safeParse(id).success) return missing();
    const query=new URL(c.req.url).searchParams;
    if (view==='manual') {
      if (c.req.raw.body!==null || query.size || !id) return invalid();
      const key=c.req.header('idempotency-key')??'';
      if (!/^[A-Za-z0-9._:-]{1,128}$/.test(key)) return problem(requestId,'invalid','idempotency_key_required');
      const hash=await filterFingerprint({linkId:id});
      const jobId=uuidV7(Date.now());
      const auditId=uuidV7(Date.now());
      const authorized=`${guard} AND a.id=?`;
      const values=[...access,actor.id];
      // Do not enqueue on a replay. Anchor both the audit and the immutable
      // receipt to the new job, rechecking grants and expiry at commit.
      const writes=[
        s(`INSERT INTO jobs(id,type,payload_json,status,scheduled_at,dispatch_at,created_at,updated_at)
          SELECT ?,'health',json_object('schemaVersion',1,'linkId',l.id,'revision',l.revision),
            'queued',${now},${now},${now},${now}
          FROM principals a JOIN links l ON l.id=? WHERE ${authorized} AND ${eligible} AND NOT (${limited})
            AND NOT EXISTS(SELECT 1 FROM idempotency_keys WHERE principal_id=a.id AND operation=? AND key=? AND expires_at>${now})
          ON CONFLICT DO NOTHING`,jobId,id,...values,operation,key),
        s(`INSERT INTO audit_logs(id,actor_id,action,resource_id,result,request_id,created_at)
          SELECT ?,?,'health.check',?,'applied',?,created_at FROM jobs WHERE id=? AND changes()=1`,
        auditId,actor.id,id,requestId,jobId),
        s(`INSERT INTO idempotency_keys(principal_id,operation,key,request_hash,response_json,expires_at)
          SELECT ?,?,CASE WHEN changes()=1 AND EXISTS(SELECT 1 FROM audit_logs WHERE id=?)
            AND EXISTS(SELECT 1 FROM principals a WHERE ${authorized}) THEN ? ELSE NULL END,?,
            json_object('jobId',id,'linkId',?,'revision',json_extract(payload_json,'$.revision'),
              'scheduledAt',scheduled_at),created_at+86400000
          FROM jobs WHERE id=?
          ON CONFLICT(principal_id,operation,key) DO UPDATE SET request_hash=excluded.request_hash,
            response_json=excluded.response_json,expires_at=excluded.expires_at WHERE idempotency_keys.expires_at<=${now}`,
        actor.id,operation,auditId,...values,key,hash,id,jobId),
        s(`UPDATE jobs SET status=CASE WHEN changes()=1 AND EXISTS(
            SELECT 1 FROM idempotency_keys WHERE principal_id=? AND operation=? AND key=?
              AND request_hash=? AND json_extract(response_json,'$.jobId')=jobs.id)
            AND EXISTS(SELECT 1 FROM principals a WHERE ${authorized}) THEN 'queued' ELSE NULL END
          WHERE id=? AND EXISTS(SELECT 1 FROM audit_logs WHERE id=?)`,actor.id,operation,key,hash,...values,jobId,auditId),
      ];
      const result=await db.batch(writes);
      if (result.length!==writes.length || result.some(row=>!row.success || row.meta.changes!==result[0]!.meta.changes))
        throw Error('health-check-write');
      const receipt=await s(`SELECT l.id,k.request_hash,k.response_json,${eligible} AS eligible,${limited} AS limited
        FROM principals a LEFT JOIN links l ON l.id=? AND l.status<>'deleted'
        LEFT JOIN idempotency_keys k ON k.principal_id=a.id AND k.operation=? AND k.key=? AND k.expires_at>${now}
        WHERE ${authorized}`,id,operation,key,...values).first<ReceiptRow>();
      if (!receipt) return denied();
      if (receipt.request_hash && receipt.request_hash!==hash) return problem(requestId,'conflict','idempotency_conflict');
      if (!receipt.id) return missing();
      if (receipt.response_json) {
        const saved=JSON.parse(receipt.response_json);
        if (saved?.linkId!==id || !Number.isSafeInteger(saved?.scheduledAt)) throw Error('health-check-receipt');
        return json(checkReceipt.parse({...saved,scheduledAt:iso(saved.scheduledAt)}),202);
      }
      if (receipt.limited) return problem(requestId,'rate','health_rate_limited');
      return problem(requestId,'conflict',receipt.eligible?'health_check_pending':'health_ineligible');
    }

    const args=Object.fromEntries(query);
    const parsed=healthQuery.safeParse(args);
    if (!parsed.success || query.size!==Object.keys(args).length || (view==='one' && query.size) ||
        (view==='history' && !pageQuery.safeParse(args).success)) return invalid();
    const {cursor,status}=parsed.data;
    const limit=Number(parsed.data.limit??50);
    const admitted=`SELECT a.id,${permission} AS permitted FROM principals a WHERE ${guard} AND a.id=?`;
    if (view==='history') {
      const [target,time,check,...extra]=cursor?.split('.')??[];
      if (cursor && (target!==id || !time || !/^[1-9]\d{0,14}$/.test(time) || !linkId.safeParse(check).success || extra.length))
        return invalid();
      const result=await s(`WITH admitted AS (${admitted}),
        target AS (SELECT l.id FROM links l WHERE l.id=? AND l.status<>'deleted' AND EXISTS(SELECT 1 FROM admitted)),
        page AS (SELECT c.id,c.result,c.status_code AS statusCode,c.checked_at AS checkedAt,c.attempt,c.source_revision AS revision
          FROM health_checks c JOIN link_health h ON h.id=c.health_id JOIN target t ON t.id=h.link_id
          WHERE h.target_key='primary' AND c.checked_at>=${now}-7776000000 AND (c.checked_at,c.id)<(?,?)
          ORDER BY c.checked_at DESC,c.id DESC LIMIT ?)
        SELECT target.id AS linkId,page.* FROM admitted LEFT JOIN target ON 1=1 LEFT JOIN page ON 1=1
        ORDER BY checkedAt DESC,page.id DESC`,...access,actor.id,id,Number(time??Number.MAX_SAFE_INTEGER),check??'',limit+1)
        .all<CheckRow>();
      if (!result.success) throw Error('health-check-read');
      const first=result.results[0];
      if (!first) return denied();
      if (!first.linkId) return missing();
      const rows=first.id ? result.results.slice(0,limit) : [];
      const items=rows.map(row=>({id:row.id,result:row.result,statusCode:row.statusCode,checkedAt:iso(row.checkedAt),
        attempt:row.attempt,revision:row.revision}));
      const last=rows.at(-1);
      return json(checksPage.parse({items,nextCursor:last && result.results.length>limit ?
        [id,last.checkedAt,last.id].join('.') : null}));
    }

    const [scope,before,...extra]=cursor?.split('.')??[];
    if (cursor && (scope!==(status??'all') || !linkId.safeParse(before).success || extra.length)) return invalid();
    const result=await s(`WITH admitted AS (${admitted}), page AS (
      SELECT l.id AS linkId,p.normalized_slug AS slug,d.hostname AS domain,COALESCE(h.status,'unchecked') AS status,
        h.status_code AS statusCode,h.checked_at AS checkedAt,COALESCE(h.consecutive_failures,0) AS consecutiveFailures,
        ${eligible} AS eligible,${NO_CAPTURE_RESTRICTIONS} AND EXISTS(SELECT 1 FROM jobs j WHERE j.type='health' AND j.status IN ('queued','running')
          AND json_extract(j.payload_json,'$.linkId')=l.id AND json_extract(j.payload_json,'$.revision')=l.revision) AS pending
      FROM links l JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1 JOIN domains d ON d.id=p.domain_id
      LEFT JOIN link_health h ON h.link_id=l.id AND h.target_key='primary' AND ${NO_CAPTURE_RESTRICTIONS} AND EXISTS(
        SELECT 1 FROM link_versions v WHERE v.link_id=l.id AND v.version=h.source_revision
          AND json_extract(v.snapshot_json,'$.destinationUrl')=l.destination_url)
      WHERE l.status<>'deleted' AND EXISTS(SELECT 1 FROM admitted) AND ${id ? 'l.id=?' : 'l.id>?'}
        AND (? IS NULL OR COALESCE(h.status,'unchecked')=?) ORDER BY l.id LIMIT ?)
      SELECT admitted.permitted,page.* FROM admitted LEFT JOIN page ON 1=1 ORDER BY page.linkId`,
    ...access,actor.id,id??before??'',status??null,status??null,limit+1).all<RecordRow>();
    if (!result.success) throw Error('health-read');
    if (!result.results.length) return denied();
    const items=result.results.filter(row=>row.linkId).slice(0,limit).map(({eligible,permitted,pending,checkedAt,...row})=>
      healthSummary.parse({...row,pending:!!pending,checkedAt:checkedAt===null?null:iso(checkedAt),
        canCheck:config.healthCheck===true && !!eligible && !!permitted && !pending}));
    if (id) return items[0] ? json(items[0]) : missing();
    return json(healthPage.parse({items,nextCursor:result.results.length>limit ?
      [status??'all',items.at(-1)?.linkId].join('.') : null}));
  }
  app.get(base+'/health/links',c=>route(c,'all'));
  app.get(base+'/links/:id/health',c=>route(c,'one'));
  app.get(base+'/links/:id/health/checks',c=>route(c,'history'));
  app.post(base+'/links/:id/health/check',c=>route(c,'manual'));
}
