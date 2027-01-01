import {z} from 'zod';
import {isPublicShortUrl,linkId} from './links.js';
import {approvalReceipt} from './mcp-approval.js';

// This is a closed, read-only projection of the persisted Web approval.
// In particular, no raw destination URL, path, query, notes, or proposal
// payload is part of the schema. The only URLs are public short URLs and the
// existing authenticated Web approval receipt URL.
export const approvalPreviewInput=z.strictObject({actionId:linkId});
const safeText=z.string().max(512).regex(/^[^\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]*$/);
const host=z.string().min(1).max(253).regex(/^[a-z0-9.:[\]-]+$/i);
const shortUrl=z.string().max(326).refine(v=>{
  try{const u=new URL(v);return isPublicShortUrl({slug:u.pathname.slice(1),shortUrl:v});}catch{return false;}
});
const named=z.strictObject({id:linkId,name:safeText.max(128)});
const status=z.enum(['active','paused','deleted']);
const time=z.iso.datetime({precision:3}).nullable();
const pair=<T extends z.ZodType,L extends string>(field:L,schema:T)=>z.strictObject({field:z.literal(field),before:schema,after:schema});
export const approvalPreviewDiff=z.discriminatedUnion('field',[
  pair('title',safeText),
  // A change within the same hostname is still an explicit changed row.
  // The Web approval shows the exact URL; never claim identical hosts mean
  // identical targets.
  pair('destination',host).extend({fullUrlInWeb:z.literal(true)}),
  pair('status',status),pair('folder',named.nullable()),pair('tags',named.array().max(50)),
  pair('startsAt',time),pair('expiresAt',time),pair('isFavorite',z.boolean()),
]);
export const approvalPreview=z.strictObject({
  receipt:approvalReceipt,
  target:z.strictObject({shortUrl,title:safeText}).nullable(),
  changes:approvalPreviewDiff.array().max(8),
}).refine(v=>new Set(v.changes.map(c=>c.field)).size===v.changes.length&&
  (v.receipt.status==='pending'?v.target!==null:v.target===null&&v.changes.length===0));
export type ApprovalPreview=z.output<typeof approvalPreview>;
export type ApprovalPreviewDiff=z.output<typeof approvalPreviewDiff>;
