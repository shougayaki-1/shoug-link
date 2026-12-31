import type { Context, Hono } from 'hono';
import { readAnalytics, type AnalyticsD1 } from '@shoug-link/analytics-db';
import { analyticsQuality, analyticsQuery, analyticsReport, analyticsTopLinks } from '@shoug-link/admin-contract/analytics';
import { linkId } from '@shoug-link/admin-contract/links';
import type { AdminD1, ApiContext } from './index.js';

const views = ['overview','timeseries','dimensions','top-links','quality'] as const;
type View = typeof views[number] | 'link';

export function analyticsGet(request:Request) {
  if (request.method!=='GET') return false;
  const path=new URL(request.url).pathname;
  return views.some(view=>path==='/internal/api/analytics/'+view) ||
    /^\/internal\/api\/links\/[a-f0-9-]{36}\/analytics$/.test(path);
}

type Helpers = {
  problem:(requestId:string,kind:'unavailable'|'forbidden'|'missing'|'invalid',code:string)=>Response;
  safeHeaders:HeadersInit;
  principalFilter:string;
};
type Admission = {actor:string; id:string|null; slug:string|null};

export function registerAnalytics(app:Hono<{Variables:ApiContext}>,db:AdminD1,base:string,
  analytics:AnalyticsD1|undefined,{problem,safeHeaders,principalFilter}:Helpers) {
  const read=async (c:Context<{Variables:ApiContext}>,view:View)=>{
    const owner=c.get('owner'), requestId=c.get('requestId');
    const denied=()=>problem(requestId,'forbidden','analytics_read_denied');
    const missing=()=>problem(requestId,'missing','not_found');
    const invalid=()=>problem(requestId,'invalid','invalid_analytics_query');
    const unavailable=()=>problem(requestId,'unavailable','analytics_unavailable');
    const needsLinks=view==='link'||view==='top-links';
    const id=view==='link' ? c.req.param('id') : undefined;
    // Check the same principal, exact JWT deadline and required permissions in
    // a single Core statement, both before and after waiting on Analytics D1.
    const admit=async (ids:string[])=>{
      const result=await db.prepare(`WITH admitted AS (
          SELECT a.id FROM principals a WHERE ${principalFilter}
            AND (?=0 OR EXISTS (SELECT 1 FROM principal_permissions g
              WHERE g.principal_id=a.id AND g.permission='links:read')))
        SELECT admitted.id AS actor,p.link_id AS id,p.normalized_slug AS slug
        FROM admitted LEFT JOIN public_urls p ON p.is_primary=1
          AND p.link_id IN (SELECT value FROM json_each(?))`)
        .bind(owner.issuer,owner.subject,owner.expiresAtSeconds,'analytics:read',Number(needsLinks),JSON.stringify(ids))
        .all<Admission>();
      if (!result.success) throw new Error('Authorization unavailable');
      return result.results;
    };
    const validId=linkId.safeParse(id);
    const ids=validId.success ? [validId.data] : [];
    const [initial]=await admit(ids);
    if (!initial) return denied();
    if (view==='link' && (!validId.success || initial.id!==validId.data)) return missing();
    if (!analytics) return unavailable();

    const params=new URL(c.req.url).searchParams;
    const parsed=analyticsQuery.safeParse(Object.fromEntries(params));
    if (!parsed.success || params.size!==Object.keys(parsed.data).length) return invalid();
    const {from,through,hourly,dimension}=parsed.data;
    if ((view==='dimensions' && !dimension) ||
        (view==='timeseries' && dimension!==undefined) ||
        (view==='dimensions' && hourly!==undefined) ||
        ((view==='quality'||view==='top-links') && (dimension!==undefined || hourly!==undefined)) ||
        through>new Date(Date.now()+9*3_600_000).toISOString().slice(0,10)) return invalid();

    let report;
    try {
      report=await readAnalytics(analytics,{from,through,dimension:view==='top-links'?'link':dimension,
        linkId:id,hourly:hourly==='true'});
    } catch (error) {
      return error instanceof RangeError ? invalid() : unavailable();
    }
    const ranking=view==='top-links' ? report.dimension!.values : [];
    if (ranking.some(row=>!linkId.safeParse(row.value).success)) return unavailable();
    const rows=await admit(view==='top-links' ? ranking.map(row=>row.value) : ids);
    if (!rows.length || rows.some(row=>row.actor!==initial.actor)) return denied();
    if (view==='link' && rows[0]!.id!==id) return missing();
    const respond=(result:{success:boolean;data?:unknown})=>result.success
      ? Response.json(result.data,{headers:safeHeaders}) : unavailable();
    if (view==='quality' || view==='top-links') {
      const quality={timeZone:report.timeZone,daily:report.daily.map(({date,status,sampled,directCapReached})=>({date,status,sampled,...(directCapReached && {directCapReached})}))};
      if (view==='quality') return respond(analyticsQuality.safeParse(quality));
      const names=new Map(rows.map(row=>[row.id,row.slug]));
      const links=ranking.flatMap(({value,clicks})=>{
        const slug=names.get(value);
        return slug ? [{id:value,slug,clicks}] : [];
      });
      return respond(analyticsTopLinks.safeParse({...quality,links,
        truncated:report.dimension!.truncated || links.length!==ranking.length}));
    }
    return respond(analyticsReport.safeParse({...report,link:id ? {id,slug:rows[0]!.slug} : null}));
  };
  for (const view of views) app.get(base+'/analytics/'+view,c=>read(c,view));
  app.get(base+'/links/:id/analytics',c=>read(c,'link'));
}
