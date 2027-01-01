import {accessOwnerCurrent,type AccessOwner} from '@shoug-link/access/owner';
import {readAnalytics,type AnalyticsD1} from '@shoug-link/analytics-db';
import {linkId} from '@shoug-link/admin-contract/links';
import {analyticsToolInputs,analyticsToolOutputs,isAnalyticsTool,type AnalyticsCommand} from '@shoug-link/admin-contract/mcp-analytics';
import type {Failure,McpReply} from '@shoug-link/admin-contract/mcp';
import type {AdminD1} from './index.js';

type Admission={actor:string;id:string|null;slug:string|null};
const fail=(reason:Failure['reason']):Failure=>({ok:false,reason});

// Keep the exact owner, expiry and current DB permissions as in the Web
// analytics admission, and additionally bind the actor from the private MCP
// RPC. Do not retrieve link titles/destinations or visitor data.
const admitted=async (db:AdminD1,owner:AccessOwner,actorId:string,needsLinks:boolean,ids:string[])=>{
  const result=await db.prepare(`WITH admitted AS (
    SELECT a.id FROM principals a WHERE a.id=? AND a.type='owner' AND a.enabled=1
      AND a.external_issuer=? AND a.external_subject=? AND CAST(strftime('%s','now') AS INTEGER)<?
      AND EXISTS (SELECT 1 FROM principal_permissions g
        WHERE g.principal_id=a.id AND g.permission='analytics:read')
      AND (?=0 OR EXISTS (SELECT 1 FROM principal_permissions g
        WHERE g.principal_id=a.id AND g.permission='links:read')))
    SELECT admitted.id AS actor,p.link_id AS id,p.normalized_slug AS slug
    FROM admitted LEFT JOIN public_urls p ON p.is_primary=1
      AND p.link_id IN (SELECT value FROM json_each(?))`)
    .bind(actorId,owner.issuer,owner.subject,owner.expiresAtSeconds,Number(needsLinks),JSON.stringify(ids))
    .all<Admission>();
  if (!result.success || !Array.isArray(result.results)) throw new Error('Authorization unavailable');
  return result.results;
};

export async function executeMcpAnalytics(db:AdminD1,analytics:AnalyticsD1|undefined,owner:AccessOwner,
  actorId:string,command:AnalyticsCommand):Promise<McpReply> {
  try {
    if (!accessOwnerCurrent(owner)) return fail('denied');
    // Even the private entrypoint does not trust arbitrary tool arguments.
    if (!isAnalyticsTool(command.tool)) return fail('invalid');
    const parsed=analyticsToolInputs[command.tool].safeParse(command.args);
    if (!parsed.success) return fail('invalid');
    const input={tool:command.tool,args:parsed.data} as AnalyticsCommand;
    const needsLinks=input.tool!=='get_analytics_overview';
    const id=input.tool==='get_link_analytics'?input.args.id:undefined;
    const ids=id?[id]:[];
    const before=await admitted(db,owner,actorId,needsLinks,ids);
    if (!accessOwnerCurrent(owner)||!before.length||before.some(row=>row.actor!==actorId)) return fail('denied');
    if (id&&before[0]?.id!==id) return fail('missing');
    if (!analytics) return fail('unavailable');

    let report;
    try {
      report=await readAnalytics(analytics,{from:input.args.from,through:input.args.through,
        ...(id?{linkId:id}:{}),...(input.tool==='get_top_links'?{dimension:'link' as const}:{})});
    } catch(error) {
      return error instanceof RangeError?fail('invalid'):fail('unavailable');
    }

    // The analytics snapshot and live principal data are in separate stores.
    // Re-check admission after the wait before any statistics, IDs or slugs
    // can leave Admin. The outer RPC revalidates the OAuth provider grant.
    const ranking=input.tool==='get_top_links'?report.dimension?.values:undefined;
    if (input.tool==='get_top_links'&&(!ranking||ranking.some(row=>!linkId.safeParse(row.value).success))) {
      return fail('unavailable');
    }
    const after=await admitted(db,owner,actorId,needsLinks,ranking?ranking.map(row=>row.value):ids);
    if (!accessOwnerCurrent(owner)||!after.length||after.some(row=>row.actor!==actorId)) return fail('denied');
    if (id&&after[0]?.id!==id) return fail('missing');

    if (input.tool==='get_top_links') {
      const names=new Map(after.map(row=>[row.id,row.slug]));
      const ranked=ranking!.flatMap(({value,clicks})=>{
        const slug=names.get(value);
        return slug?[{id:value,slug,clicks}]:[];
      });
      const limit=input.args.limit??20;
      const quality={timeZone:report.timeZone,daily:report.daily.map(({date,status,sampled,directCapReached})=>({
        date,status,sampled,...(directCapReached&&{directCapReached}),
      }))};
      const checked=analyticsToolOutputs.get_top_links.safeParse({...quality,
        links:ranked.slice(0,limit),
        truncated:report.dimension!.truncated||ranked.length!==ranking!.length||ranked.length>limit,
      });
      return checked.success?{ok:true,data:checked.data}:fail('unavailable');
    }
    const checked=analyticsToolOutputs[input.tool].safeParse({...report,link:id?{id,slug:after[0]?.slug}:null});
    return checked.success?{ok:true,data:checked.data}:fail('unavailable');
  } catch {
    return fail('unavailable');
  }
}
