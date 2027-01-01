import {z} from 'zod';
import {linkId} from '@shoug-link/admin-contract/links';
import {analyticsToolInputs,analyticsToolOutputs} from '@shoug-link/admin-contract/mcp-analytics';

export const dashboardTool='show_analytics_dashboard';
export const dashboardResource='ui://shoug-link/analytics-dashboard.html';
export const dashboardInput=z.strictObject({from:z.iso.date(),through:z.iso.date(),id:linkId.optional()}).refine(({id,...range})=>
  id ? analyticsToolInputs.get_link_analytics.safeParse({id,...range}).success : analyticsToolInputs.get_analytics_overview.safeParse(range).success);
export const dashboardOutput=analyticsToolOutputs.get_link_analytics.extend({link:analyticsToolOutputs.get_link_analytics.shape.link.nullable()});
export type DashboardInput=z.output<typeof dashboardInput>;
export type DashboardReport=z.output<typeof dashboardOutput>;
export type DashboardRanking=z.output<typeof analyticsToolOutputs.get_top_links>;
export type Period=Pick<DashboardInput,'from'|'through'>;
export const day=86400000;
export function dates({from,through}:Period) {
  const start=Date.parse(from+'T00:00:00Z'),end=Date.parse(through+'T00:00:00Z');
  if(!Number.isFinite(start)||!Number.isFinite(end)||start>end||end-start>=90*day)return [];
  return Array.from({length:1+(end-start)/day},(_,i)=>new Date(start+i*day).toISOString().slice(0,10));
}
export function periodOf(r:DashboardReport):Period {return {from:r.daily[0]!.date,through:r.daily.at(-1)!.date};}
function matchingDates(daily:ReadonlyArray<{date:string}>,range:Period) {
  const expected=dates(range);
  return expected.length===daily.length&&expected.every((date,i)=>date===daily[i]?.date);
}
export function reportFor(value:unknown,args:DashboardInput) {
  const p=dashboardOutput.safeParse(value);
  if(!p.success||!matchingDates(p.data.daily,args)||(p.data.link?.id??undefined)!==args.id)return null;
  return p.data;
}
export function rankFor(value:unknown,args:Period,limit:number) {
  const p=analyticsToolOutputs.get_top_links.safeParse(value);
  if(!p.success||!matchingDates(p.data.daily,args)||p.data.links.length>limit||new Set(p.data.links.map(item=>item.id)).size!==p.data.links.length)return null;
  return p.data;
}
export function summarize(report:DashboardReport) {
  const rows=report.daily;
  const sum=(key:'clicks'|'botClicks')=>{
    const known=rows.flatMap(row=>row[key]===null?[]:[row[key]!]);
    return known.length?known.reduce((a,b)=>a+b,0):null;
  };
  return {clicks:sum('clicks'),bots:sum('botClicks'),observed:rows.filter(r=>r.clicks!==null).length,
    incomplete:rows.some(r=>r.status!=='complete'||r.clicks===null),sampled:rows.some(r=>r.sampled===true),
    uncertain:rows.some(r=>r.sampled===null),capped:rows.some(r=>r.directCapReached)};
}
