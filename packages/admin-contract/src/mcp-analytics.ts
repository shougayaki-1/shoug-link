import {z} from 'zod';
import {analyticsPeriod,analyticsReport,analyticsTopLinks} from './analytics.js';
import {linkId} from './links.js';

const DAY=86_400_000;
const JST=9*3_600_000;
function bounded({from,through}:{from:string;through:string}) {
  // The window consists of inclusive Japan calendar days, not rolling hours.
  const start=Date.parse(from+'T00:00:00+09:00');
  const end=Date.parse(through+'T00:00:00+09:00');
  return Number.isFinite(start)&&Number.isFinite(end)&&end>=start&&
    end-start<90*DAY&&through<=new Date(Date.now()+JST).toISOString().slice(0,10);
}
const topLimit=z.number().int().min(1).max(20).optional();
export const analyticsToolInputs={
  get_analytics_overview:analyticsPeriod.refine(bounded),
  get_link_analytics:analyticsPeriod.extend({id:linkId}).refine(bounded),
  get_top_links:analyticsPeriod.extend({limit:topLimit}).refine(bounded),
};
export type AnalyticsToolName=keyof typeof analyticsToolInputs;
export type AnalyticsCommand={
  [K in AnalyticsToolName]:{tool:K;args:z.output<typeof analyticsToolInputs[K]>}
}[AnalyticsToolName];
export function isAnalyticsTool(tool:string):tool is AnalyticsToolName {
  return Object.hasOwn(analyticsToolInputs,tool);
}

// Reuse the closed Web projections. MCP exposes only daily aggregates and
// bounded ranking, never raw visits or unrestricted dimension values.
const report=analyticsReport.extend({daily:analyticsReport.shape.daily.max(90),
  hourly:z.null(),dimension:z.null()});
export const analyticsToolOutputs={
  get_analytics_overview:report.extend({link:z.null()}),
  get_link_analytics:report.extend({link:analyticsReport.shape.link.unwrap()}),
  get_top_links:analyticsTopLinks.extend({
    daily:analyticsTopLinks.shape.daily.max(90),
    links:analyticsTopLinks.shape.links.max(20),
  }),
} satisfies Record<AnalyticsToolName,z.ZodType>;
