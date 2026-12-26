import { z } from 'zod';

export const linkId = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
export const createInput = z.strictObject({
  destinationUrl:z.string().min(1).max(4096),
  domainId:linkId.optional(),
  slug:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i).optional(),
  title:z.string().max(512).optional(),
  description:z.string().max(4096).optional(),
});
export const updateInput = z.strictObject({
  destinationUrl:z.string().min(1).max(4096).optional(),
  title:z.string().max(512).optional(),
  description:z.string().max(4096).nullable().optional(),
  status:z.enum(['active','paused']).optional(),
}).refine(input=>Object.keys(input).length>0);
export const listInput = z.strictObject({
  limit:z.string().regex(/^(?:[1-9]|[1-9][0-9]|1[0-9]{2}|200)$/).optional(),
  q:z.string().min(1).max(256).refine(value=>!/[\u0000-\u001f\u007f]/.test(value)).optional(),
  status:z.enum(['active','paused','deleted']).optional(),domainId:linkId.optional(),
  cursor:z.string().min(1).max(140).optional(),
});
export const mutationSnapshot = z.object({destinationUrl:z.url(),status:z.enum(['active','paused','deleted']),
  title:z.string(),description:z.string().nullable(),domainId:linkId,slug:z.string()});
export const link = z.strictObject({
  id:linkId, shortUrl:z.url(), slug:z.string(), destinationUrl:z.url(),
  status:z.enum(['active','paused','deleted']), revision:z.number().int().positive(),
  createdAt:z.iso.datetime(),
});
export const detailedLink=link.extend({title:z.string(),description:z.string().nullable()});
const listedLink=detailedLink.extend({etag:z.string()});
export const linkPage=z.strictObject({items:listedLink.array().max(200),nextCursor:z.string().nullable()});

export type CreateLink = z.input<typeof createInput>;
export type UpdateLink = z.input<typeof updateInput>;
export type ListQuery = z.input<typeof listInput>;
export type LinkBody = z.output<typeof link>;
export type DetailedLinkBody = z.output<typeof detailedLink>;
export type LinkPage = z.output<typeof linkPage>;
