import { z } from 'zod';
import { createInput,isPublicShortUrl,linkId,versionSummary } from './links.js';
import { ruleContext } from './rules.js';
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
const recent=z.strictObject({limit});
const oneCreate=create.extend({idempotencyKey:key});
export const toolInputs={
  search_links:z.strictObject({query:safeText.min(1).max(128).refine(v=>v.trim().length>0),limit}),
  get_link:byId,
  list_recent_links:recent,
  list_folders:recent,
  list_tags:recent,
  get_link_history:byId.extend({limit}),
  evaluate_redirect_rules:byId.extend({context:ruleContext}),
  generate_qr_code:byId,
  create_short_link:oneCreate,
  create_short_links:z.strictObject({items:oneCreate.array().min(1).max(10)
    .refine(rows=>new Set(rows.map(row=>row.idempotencyKey)).size===rows.length)}),
  ...analyticsToolInputs,
};
export type ToolName=keyof typeof toolInputs;
export type Command={ [K in ToolName]:{tool:K;args:z.output<typeof toolInputs[K]>} }[ToolName];
export const toolNames=Object.keys(toolInputs) as ToolName[];
export function isTool(value:string):value is ToolName {
  return Object.hasOwn(toolInputs,value);
}
export function allowedTool(tool:ToolName,options:{MCP_CREATE_ENABLED?:string;MCP_RULES_ENABLED?:string;MCP_ANALYTICS_ENABLED?:string}) {
  if (tool==='create_short_link' || tool==='create_short_links') return options.MCP_CREATE_ENABLED==='true';
  if (tool==='evaluate_redirect_rules') return options.MCP_RULES_ENABLED==='true';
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
export const providerScope=z.enum(['mcp:read','mcp:create','mcp:analytics','native:read','native:create','offline_access']);
export const providerConsent=z.strictObject({assertion:z.string().min(1).max(8192),resource:z.string().max(300),scopes:providerScope.array().min(1).max(4)});
export const providerProof=z.strictObject({
  issuer:z.string().max(253),subject:z.string().regex(/^[\w-]{1,128}$/),
  resource:z.string().max(300),expiresAtSeconds:z.number().int().positive(),
  scopes:providerScope.array().min(1).max(4),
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
const links=z.strictObject({items:summary.array().max(20),more:z.boolean()});
const categories=z.strictObject({items:idName.array().max(20),more:z.boolean()});
const failed=z.strictObject({ok:z.literal(false),reason:z.enum(['invalid','conflict','denied','missing','unavailable'])});
const created=z.strictObject({ok:z.literal(true),link:short});
export const toolOutputs={
  search_links:links,get_link:summary,list_recent_links:links,list_folders:categories,list_tags:categories,
  get_link_history:z.strictObject({items:versionSummary.array().max(20),more:z.boolean()}),
  evaluate_redirect_rules:z.strictObject({index:z.number().int().min(0).max(11).nullable(),revision:z.number().int().positive(),
    hostname:z.string().min(1).max(253).regex(/^[a-z0-9.:\[\]-]+$/)}),
  generate_qr_code:short,
  create_short_link:created,
  create_short_links:z.strictObject({items:z.union([created,failed]).array().min(1).max(10)}),
  ...analyticsToolOutputs,
} satisfies Record<ToolName,z.ZodType>;

export type Failure=z.output<typeof failed>;
export type McpReply=Failure | {ok:true;data:unknown};
export const failedReply=failed;
