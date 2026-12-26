import { z } from 'zod';
import { linkId, pageQuery } from './links.js';

const result=z.enum(['healthy','broken','unconfirmed','timeout']);
const statusCode=z.number().int().min(100).max(599).nullable();
const checkedAt=z.iso.datetime({precision:3});
const slug=z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const nextCursor=z.string().min(1).max(140).nullable();
export const healthStatus=result.or(z.literal('unchecked'));
export const healthQuery=pageQuery.extend({status:healthStatus.optional()});
export const healthSummary=z.strictObject({
  linkId,slug,domain:z.string().min(1).max(253),status:healthStatus,
  statusCode,checkedAt:checkedAt.nullable(),consecutiveFailures:z.number().int().nonnegative(),
  pending:z.boolean(),canCheck:z.boolean(),
});
export const healthPage=z.strictObject({items:healthSummary.array().max(200),nextCursor});
export const checkSummary=z.strictObject({
  id:linkId,result,statusCode,checkedAt,attempt:z.number().int().positive(),revision:z.number().int().positive(),
});
export const checksPage=z.strictObject({items:checkSummary.array().max(200),nextCursor});
export const checkReceipt=z.strictObject({
  jobId:linkId,linkId,revision:z.number().int().positive(),scheduledAt:z.iso.datetime({precision:3}),
});

export type HealthStatus=z.output<typeof healthStatus>;
export type HealthSummary=z.output<typeof healthSummary>;
export type HealthPage=z.output<typeof healthPage>;
export type ChecksPage=z.output<typeof checksPage>;
