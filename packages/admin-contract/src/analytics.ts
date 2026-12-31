import { z } from 'zod';
import { linkId } from './links.js';

export const analyticsDimension = z.enum(['domain','publicUrl','country','region','os','browser',
  'device','referrer','rule','bot','revision']);
export type AnalyticsDimension = z.infer<typeof analyticsDimension>;
export const analyticsPeriod = z.strictObject({from:z.iso.date(), through:z.iso.date()});
export const analyticsQuery = analyticsPeriod.extend({
  hourly:z.enum(['true','false']).optional(),
  dimension:analyticsDimension.optional(),
});

const count = z.number().int().nonnegative();
const fields = {clicks:count.nullable(), botClicks:count.nullable()};
const quality = {
  status:z.enum(['complete','partial','missing','unrecorded']),
  sampled:z.boolean().nullable(),
};
const daily = z.strictObject({date:z.iso.date(), ...quality, directCapReached:z.literal(true).optional()});
const hourly = z.strictObject({hour:z.iso.datetime(), ...fields, ...quality});
const link = z.strictObject({id:linkId, slug:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)});
export const analyticsQuality = z.strictObject({
  timeZone:z.literal('Asia/Tokyo'),
  daily:daily.array().min(1).max(366),
});

const valueFormats:Record<AnalyticsDimension,z.ZodType> = {
  domain:linkId, publicUrl:linkId, rule:z.union([linkId,z.literal('unknown')]),
  revision:z.string().regex(/^[1-9][0-9]{0,15}$/),
  country:z.string().regex(/^(?:[A-Z]{2}|unknown)$/),
  region:z.string().regex(/^(?:[A-Z]{2}-[A-Z0-9]{1,3}|unknown)$/),
  os:z.enum(['ios','android','windows','macos','linux','unknown']),
  browser:z.enum(['safari','chrome','firefox','edge','unknown']),
  device:z.enum(['mobile','tablet','desktop','unknown']),
  referrer:z.string().max(253).regex(/^(?:unknown|other|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})$/),
  bot:z.enum(['likely','verified','unknown']),
};

const breakdown = z.strictObject({
  name:analyticsDimension, truncated:z.boolean(),
  values:z.strictObject({value:z.string().min(1).max(253), clicks:count}).array().max(200),
}).refine(({name,values})=>values.every(({value})=>valueFormats[name].safeParse(value).success));

// Validate the public projection again at each boundary. No unrecognized raw
// dimension data, URL, SQL diagnostics or machine-local identifiers can pass.
export const analyticsReport = analyticsQuality.extend({
  link:link.nullable(),
  daily:daily.extend({...fields,uniqueEstimate:z.null()}).array().min(1).max(366),
  hourly:hourly.array().max(90*24).nullable(),
  dimension:breakdown.nullable(),
});
export const analyticsTopLinks = analyticsQuality.extend({
  links:link.extend({clicks:count}).array().max(50),
  truncated:z.boolean(),
});

export type AnalyticsReport = z.infer<typeof analyticsReport>;
export type AnalyticsTopLinks = z.infer<typeof analyticsTopLinks>;
