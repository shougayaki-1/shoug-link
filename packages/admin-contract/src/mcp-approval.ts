import {z} from 'zod';
import {mcpPageFields} from './mcp-page.js';
import {isPublicShortUrl,linkId,updateInput} from './links.js';

export const mcpRevision=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const expectedRevision=mcpRevision.max(Number.MAX_SAFE_INTEGER-1);
export const mcpIntentKey=z.string().regex(/^[A-Za-z0-9._:-]{8,80}$/);
const title=z.string().max(512).regex(/^[^\u0000-\u001f\u007f]*$/);
const destination=z.string().min(1).max(4096).refine(value=>{
  if(!/^https?:\/\/[^/?#]+/i.test(value)||/[\u0000-\u0020\u007f\\]/.test(value)||!URL.canParse(value))return false;
  const u=new URL(value);return !u.username&&!u.password&&u.href.length<=4096;
});
// Only changes explicitly requested for ordinary management. No password,
// usage counter, history restore, alias, rule, domain or arbitrary operation.
export const mcpEditPatch=z.strictObject({title:title.optional(),destinationUrl:destination.optional(),
  folderId:updateInput.shape.folderId,tagIds:updateInput.shape.tagIds,
  startsAt:updateInput.shape.startsAt,expiresAt:updateInput.shape.expiresAt,
  isFavorite:updateInput.shape.isFavorite}).refine(x=>Object.keys(x).length>0);
export const pendingChange=z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('edit'),patch:mcpEditPatch}),
  z.strictObject({kind:z.literal('status'),status:z.enum(['active','paused'])}),
  z.strictObject({kind:z.literal('trash')}),z.strictObject({kind:z.literal('restore')}),
]);
export type PendingChange=z.output<typeof pendingChange>;
export const proposalInput=z.strictObject({id:linkId,revision:expectedRevision,idempotencyKey:mcpIntentKey,change:pendingChange});
export type ProposalInput=z.output<typeof proposalInput>;
export const approvalStatus=z.enum(['pending','applied','rejected','expired','stale']);
export const approvalReceipt=z.strictObject({actionId:linkId,linkId,expectedRevision,
  kind:z.enum(['edit','status','trash','restore']),status:approvalStatus,expiresAt:z.iso.datetime(),
  appliedRevision:mcpRevision.nullable(),approvalUrl:z.url().refine(value=>{
    const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.search&&!u.hash&&
      /^\/approvals\/[a-f0-9-]{36}$/.test(u.pathname)&&linkId.safeParse(u.pathname.slice(11)).success;
  })}).refine(r=>new URL(r.approvalUrl).pathname==='/approvals/'+r.actionId &&
    (r.status==='applied'?r.appliedRevision===r.expectedRevision+1:r.appliedRevision===null));
export type ApprovalReceipt=z.output<typeof approvalReceipt>;

const short=z.strictObject({id:linkId,slug:z.string().max(64),shortUrl:z.string().max(326)}).refine(isPublicShortUrl);
const publicSettings=short.safeExtend({title,revision:mcpRevision,status:z.enum(['active','paused','deleted']),
  folderId:linkId.nullable(),tagIds:linkId.array().max(50),startsAt:z.iso.datetime().nullable(),
  expiresAt:z.iso.datetime().nullable(),isFavorite:z.boolean(),destinationHostname:z.string().max(253)});
export const mcpSettings=publicSettings;
export const trashItem=short.safeExtend({title,revision:mcpRevision,status:z.literal('deleted'),
  deletedAt:z.iso.datetime(),priorStatus:z.enum(['active','paused'])});
export const trashPage=z.strictObject({items:trashItem.array().max(20),...mcpPageFields});

// This detailed projection is exclusively for the existing authenticated Web
// approval route. MCP never receives the exact destination or notes.
const named=z.strictObject({id:linkId,name:z.string().max(128)});
export const approvalSettings=z.strictObject({title:z.string().max(512),destinationUrl:z.url(),
  status:z.enum(['active','paused','deleted']),folder:named.nullable(),tags:named.array().max(50),
  startsAt:z.iso.datetime().nullable(),expiresAt:z.iso.datetime().nullable(),isFavorite:z.boolean()});
export const approvalDetails=z.strictObject({receipt:approvalReceipt,shortUrl:z.url().nullable(),
  before:approvalSettings.nullable(),after:approvalSettings.nullable()});
export type ApprovalDetails=z.output<typeof approvalDetails>;
