import { z } from 'zod';
import { createInput,isPublicShortUrl,linkId,versionSummary } from './links.js';
import {mcpCursor,mcpPageFields} from './mcp-page.js';
import { ruleContext } from './rules.js';
import {approvalReceipt,mcpSettings,proposalInput,trashPage,mcpEditPatch,mcpRevision} from './mcp-approval.js';
import {approvalPreviewInput,approvalPreview} from './mcp-approval-preview.js';
import {analyticsToolInputs,analyticsToolOutputs,isAnalyticsTool} from './mcp-analytics.js';

const safeText=z.string().max(512).regex(/^[^\u0000-\u001f\u007f]*$/);
const limit=z.number().int().min(1).max(20).optional();
const byId=z.strictObject({id:linkId});
const create=createInput.pick({destinationUrl:true,slug:true,title:true}).extend({
  destinationUrl:z.string().min(1).max(4096).refine(value=>{
    if (!/^https?:\/\/[^/?#]+/i.test(value) || /^https?:\/\/[^/?#]*@/i.test(value) ||
        /[\u0000-\u0020\u007f\\]/.test(value) || !URL.canParse(value)) return false;
    const url=new URL(value);
    return !url.username && !url.password && url.href.length<=4096;
  }),
  title:safeText.optional(),
});
const key=z.string().regex(/^[A-Za-z0-9._:-]{8,80}$/);
const recent=z.strictObject({limit,cursor:mcpCursor.optional()});
const categoryQuery=safeText.min(1).max(128).refine(v=>v.trim().length>0).optional();
const linkFilters={folderId:linkId.nullable().optional(),tagIds:linkId.array().max(10).refine(ids=>new Set(ids).size===ids.length).optional(),
  favorite:z.boolean().optional(),status:z.enum(['active','paused']).optional()};
const linkPageInput=recent.extend(linkFilters);
const oneCreate=create.extend({idempotencyKey:key});
// Direct writes deliberately contain no field that changes public routing,
// URL identity, publication status or period. This schema rejects mixed
// metadata-and-impacting edits before any operation is performed.
const metadataPatch=z.strictObject({
  title:mcpEditPatch.shape.title,isFavorite:mcpEditPatch.shape.isFavorite,
  folderId:mcpEditPatch.shape.folderId,tagIds:mcpEditPatch.shape.tagIds,
}).refine(p=>Object.keys(p).length>0);
const metadataInput=z.strictObject({id:linkId,revision:mcpRevision.max(Number.MAX_SAFE_INTEGER-1),
  idempotencyKey:key,patch:metadataPatch});
export const toolInputs={
  search_links:linkPageInput.extend({query:safeText.min(1).max(326).refine(v=>v.trim().length>0)}),
  get_link:byId,
  list_recent_links:linkPageInput,
  list_folders:recent.extend({query:categoryQuery,parentId:linkId.nullable().optional()}),
  list_tags:recent.extend({query:categoryQuery}),
  get_link_history:byId.extend({limit,cursor:mcpCursor.optional()}),
  evaluate_redirect_rules:byId.extend({context:ruleContext}),
  generate_qr_code:byId,
  create_short_link:oneCreate,
  create_short_links:z.strictObject({items:oneCreate.array().min(1).max(10)
    .refine(rows=>new Set(rows.map(row=>row.idempotencyKey)).size===rows.length)}),
  update_link_metadata:metadataInput,
  get_link_settings:byId,
  list_trash:recent.extend({query:safeText.min(1).max(326).refine(v=>v.trim().length>0).optional()}),
  propose_link_change:proposalInput,
  get_pending_action:z.strictObject({actionId:linkId}),
  get_pending_action_preview:approvalPreviewInput,
  ...analyticsToolInputs,
};
export type ToolName=keyof typeof toolInputs;
export type Command={ [K in ToolName]:{tool:K;args:z.output<typeof toolInputs[K]>} }[ToolName];
export const toolNames=Object.keys(toolInputs) as ToolName[];
export function isTool(value:string):value is ToolName {
  return Object.hasOwn(toolInputs,value);
}
export function isMetadataTool(tool:ToolName) {return tool==='update_link_metadata';}
export function isApprovalTool(tool:ToolName) {
  return tool==='get_link_settings'||tool==='list_trash'||tool==='propose_link_change'||tool==='get_pending_action'||tool==='get_pending_action_preview';
}
export function allowedTool(tool:ToolName,options:{MCP_CREATE_ENABLED?:string;MCP_RULES_ENABLED?:string;MCP_APPROVALS_ENABLED?:string;MCP_ANALYTICS_ENABLED?:string;MCP_METADATA_ENABLED?:string}) {
  if (tool==='create_short_link' || tool==='create_short_links') return options.MCP_CREATE_ENABLED==='true';
  if (tool==='evaluate_redirect_rules') return options.MCP_RULES_ENABLED==='true';
  if(isMetadataTool(tool))return options.MCP_METADATA_ENABLED==='true';
  if(isApprovalTool(tool))return options.MCP_APPROVALS_ENABLED==='true';
  if(isAnalyticsTool(tool))return options.MCP_ANALYTICS_ENABLED==='true';
  return true;
}
export const invocation=z.strictObject({
  assertion:z.string().min(1).max(8192),
  tool:z.string().max(64),
  args:z.record(z.string(),z.unknown()),
});
// Official OAuth Provider access tokens are opaque. Bound their size, never
// interpret them as a JWT or accept a caller-supplied subject/permission.
export const providerToken=z.string().min(1).max(8192).regex(/^[^\u0000-\u0020\u007f-\u009f]+$/);
export const providerInvocation=z.strictObject({
  oauthToken:providerToken,
  tool:z.string().max(64),
  args:z.record(z.string(),z.unknown()),
});
export const providerScope=z.enum(['mcp:read','mcp:create','mcp:propose','mcp:metadata','mcp:analytics','native:read','native:create','offline_access']);
export const providerConsent=z.strictObject({assertion:z.string().min(1).max(8192),resource:z.string().max(300),scopes:providerScope.array().min(1).max(6)});
export const providerProof=z.strictObject({
  issuer:z.string().max(253),subject:z.string().regex(/^[\w-]{1,128}$/),
  resource:z.string().max(300),expiresAtSeconds:z.number().int().positive(),
  scopes:providerScope.array().min(1).max(6),
});
export type ProviderProof=z.output<typeof providerProof>;
export type McpGrantValidator={validate:(token:string)=>Promise<unknown>;validateNative?:(token:string)=>Promise<unknown>};
const nativeToken=providerToken;
const nativeCreate=createInput.pick({destinationUrl:true,slug:true,title:true});
export const nativeInvocation=z.discriminatedUnion('operation',[
  z.strictObject({operation:z.literal('session'),oauthToken:nativeToken}),
  z.strictObject({operation:z.literal('list'),oauthToken:nativeToken,query:z.string().max(2048)}),
  z.strictObject({operation:z.literal('get'),oauthToken:nativeToken,id:linkId}),
  z.strictObject({operation:z.literal('create'),oauthToken:nativeToken,body:nativeCreate,
    idempotencyKey:z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/)}),
]);
export type NativeInvocation=z.output<typeof nativeInvocation>;

export function parseCommand(tool:string,input:unknown):Command|undefined {
  if (!isTool(tool)) return;
  const result=toolInputs[tool].safeParse(input);
  if (!result.success) return;
  // The discriminator is the exact schema key used to parse the arguments.
  return {tool,args:result.data} as Command;
}

const idName=z.strictObject({id:linkId,name:safeText});
const short=z.strictObject({id:linkId,slug:z.string().min(1).max(64),shortUrl:z.string().max(326)}).refine(isPublicShortUrl);
const summary=short.safeExtend({
  revision:z.number().int().positive(),title:safeText,status:z.enum(['active','paused']),
  isFavorite:z.boolean(),createdAt:z.iso.datetime(),
});
const links=z.strictObject({items:summary.array().max(20),...mcpPageFields});
const categories=z.strictObject({items:idName.array().max(20),...mcpPageFields});
const folders=z.strictObject({items:idName.extend({parentId:linkId.nullable().optional()}).array().max(20),...mcpPageFields});
const failed=z.strictObject({ok:z.literal(false),reason:z.enum(['invalid','conflict','denied','missing','unavailable'])});
const created=z.strictObject({ok:z.literal(true),link:short});
export const toolOutputs={
  search_links:links,get_link:summary,list_recent_links:links,list_folders:folders,list_tags:categories,
  get_link_history:z.strictObject({items:versionSummary.array().max(20),...mcpPageFields}),
  evaluate_redirect_rules:z.strictObject({index:z.number().int().min(0).max(11).nullable(),revision:z.number().int().positive(),
    hostname:z.string().min(1).max(253).regex(/^[a-z0-9.:\[\]-]+$/)}),
  generate_qr_code:short,
  create_short_link:created,
  create_short_links:z.strictObject({items:z.union([created,failed]).array().min(1).max(10)}),
  update_link_metadata:short.safeExtend({revision:mcpRevision,status:z.enum(['active','paused'])}),
  get_link_settings:mcpSettings,list_trash:trashPage,propose_link_change:approvalReceipt,get_pending_action:approvalReceipt,get_pending_action_preview:approvalPreview,
  ...analyticsToolOutputs,
} satisfies Record<ToolName,z.ZodType>;

export type Failure=z.output<typeof failed>;
export type McpReply=Failure | {ok:true;data:unknown};
export const failedReply=failed;
