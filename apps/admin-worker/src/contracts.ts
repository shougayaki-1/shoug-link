import { linkSort, setPasswordInput, passwordStatus } from '@shoug-link/admin-contract/links';
import { resetUsageInput, setUsageInput, usageReceipt, usageView } from '@shoug-link/admin-contract/links';
import {rulesInput,rulesView,simulationInput,simulationResult} from '@shoug-link/admin-contract/rules';
import { aliasPage, aliasReceipt, createAliasInput, domainPage, updateAliasInput } from '@shoug-link/admin-contract/links';

import {updateFolderInput,updateTagInput,classificationReceipt} from '@shoug-link/admin-contract/links';
import { z } from 'zod';
import { replaceTagsInput, createFolderInput, createTagInput, folder, tag, folderPage, tagPage, mutationSnapshot, historyPage, historyDetail, linkId, createInput, updateInput, link, detailedLink, linkPage } from '@shoug-link/admin-contract/links';
export { versionSummary, linkId, createInput, updateInput, listInput, mutationSnapshot } from '@shoug-link/admin-contract/links';

import { analyticsDimension, analyticsReport, analyticsQuality, analyticsTopLinks } from '@shoug-link/admin-contract/analytics';

// V1 stores SQLite booleans as 0/1. Decode before exposing snapshots or replay receipts.
const storedTime = z.number().int().nonnegative().max(253402300799999).nullable()
  .transform(value => value===null?null:new Date(value).toISOString());
export const storedSnapshot = mutationSnapshot.extend({
  startsAt:storedTime, expiresAt:storedTime,
  isFavorite: z.union([z.literal(0), z.literal(1)]).transform(value => value === 1),
});

import { healthStatus, healthPage, healthSummary, checksPage, checkReceipt } from '@shoug-link/admin-contract/health';
import { createWebhook, editWebhook, rotateWebhook, webhookPage, deliveryPage, webhookReceipt, deliveryReceipt } from '@shoug-link/admin-contract/webhooks';
const healthPagination=[{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:200,default:50}},
  {name:'cursor',in:'query',schema:{type:'string',maxLength:140}}];

const problem = z.strictObject({
  type:z.string(), title:z.string(), status:z.number().int(), code:z.string(), detail:z.string(), requestId:z.uuid(),
});

const json = (schema: z.ZodType) => ({'application/json':{schema:z.toJSONSchema(schema, {target:'draft-2020-12'})}});
const failure = (description: string) => ({description, content:{'application/problem+json':{
  schema:z.toJSONSchema(problem, {target:'draft-2020-12'}),
}}});
const etag = {description:'Strong opaque revision tag.', schema:{type:'string'}};
const transitionParams=[{name:'id',in:'path',required:true,schema:z.toJSONSchema(linkId)},
  {name:'If-Match',in:'header',required:true,schema:{type:'string'},description:'Strong ETag from authorized read; wildcard is not allowed'},
  {name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',pattern:'^[A-Za-z0-9._:-]{1,128}$'}}];
const authFailures = {'401':failure('Authentication required'), '403':failure('Permission missing'),
  '500':failure('Internal failure'), '503':failure('Temporarily unavailable')};
const transitionFailures={
  ...authFailures,'400':failure('Invalid request or unexpected request body/query'),'404':failure('Link not found'),
  '409':failure('Idempotency or state conflict. rules_restricted prevents combining any redirect rules with a password or usage limit.'),'412':failure('Stale revision or incompatible current state'),
  '422':failure('Ineligible reservation, domain or input'),'428':failure('If-Match required'),
};
const transitionResponses={...transitionFailures,
  '200':{description:'Applied (or original authorized revision replayed)',content:json(detailedLink),headers:{ETag:etag}}};
const passwordSuccess = { description: 'Password state only, including parent revision',
  content: json(passwordStatus), headers: { ETag: etag } };
const usageResponses = {
  ...transitionFailures,
  '200': { description: 'Committed usage settings for this revision, excluding the live count',
    content: json(usageReceipt), headers: { ETag: etag } },
  '409': failure('Idempotency conflict, rules_restricted, changed usage or exhaustion confirmation required'),
  '413': failure('Request body too large'), '415': failure('Unsupported media type'),
};
const aliasPageParams=[
  {name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:200,default:50}},
  {name:'cursor',in:'query',schema:{type:'string',maxLength:140}},
];
const aliasParams=[...transitionParams,{name:'aliasId',in:'path',required:true,schema:z.toJSONSchema(linkId)}];
const aliasSuccess={description:'Alias and updated parent revision',headers:{ETag:etag},content:json(aliasReceipt)};
const aliasFailures={...transitionFailures,'413':failure('Request body too large'),'415':failure('Unsupported request media type')};
const classificationList = (operationId:string,schema:z.ZodType) => ({get:{
  operationId, summary:'List classifications by ascending ID with links:read',
  parameters:[{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:200,default:50}},
    {name:'cursor',in:'query',schema:{type:'string',maxLength:140}}],
  responses:{'200':{description:'Classification page',content:json(schema)},
    ...authFailures,'400':failure('Invalid query or cursor')},
}});
const classificationCreate = (operationId:string, permission:string, input:z.ZodType, result:z.ZodType) => ({
  operationId, summary:'Create a classification with links:read and '+permission,
  description:'Trimmed display name. Uniqueness uses NFKC and lowercase within the same parent or across all tags.',
  parameters:[transitionParams[2]], requestBody:{required:true,content:json(input)},
  responses:{'201':{description:'Created or original result replayed',content:json(result)},
    ...authFailures,'400':failure('Invalid request or idempotency key'),
    '409':failure('Name or idempotency conflict'),'413':failure('Request body too large'),
    '415':failure('Unsupported request media type'),'422':failure('Invalid input or unknown parent')},
});
function analyticsRead(operationId:string,result:z.ZodType,options:{link?:boolean; ranking?:boolean; hourly?:boolean; dimension?:'optional'|'required'}={}) {
  const dates=['from','through'].map(name=>({name,in:'query',schema:{type:'string',format:'date'},required:true}));
  return {get:{
    operationId, summary:'Read estimated redirects with analytics:read'+(options.link||options.ranking?' and links:read':''),
    description:'Inclusive Japan dates through today, up to 366 days. Hourly series is limited to the latest 90 days. Missing or unobserved sampled periods can have null counts. Read daily coverage before interpreting estimates.',
    parameters:[...(options.link?[transitionParams[0]]:[]),...dates,
      ...(options.hourly?[{name:'hourly',in:'query',schema:{type:'boolean',default:false}}]:[]),
      ...(options.dimension?[{name:'dimension',in:'query',required:options.dimension==='required',schema:z.toJSONSchema(analyticsDimension)}]:[])],
    responses:{'200':{description:'Estimates and daily extraction quality',content:json(result)},...authFailures,
      '400':failure('Invalid query, period or retention window'),...(options.link?{'404':failure('Link not found')}: {})},
  }};
}

const classificationDetail = (kind:'Folder'|'Tag',entry:z.ZodType,update:z.ZodType) => {
  const responses={...transitionFailures,
    '200':{description:'Classification ID. Read the resource again for current settings.',content:json(classificationReceipt)},
    '404':failure('Classification not found'),
    '409':failure('Name conflict, classification in use or idempotency conflict'),
    '422':failure('Invalid input, no change, unknown parent or cycle')};
  const permission=kind.toLowerCase()+'s:';
  return {
    get:{operationId:'get'+kind,summary:'Read settings and strong ETag with links:read',
      parameters:[transitionParams[0]],responses:{...authFailures,'400':failure('Unexpected query'),
        '404':failure('Classification not found'),'200':{description:kind,content:json(entry),headers:{ETag:etag}}}},
    patch:{operationId:'update'+kind,summary:'Requires links:read and '+permission+'update',
      parameters:transitionParams,requestBody:{required:true,content:json(update)},
      responses:{...responses,'413':failure('Request body too large'),'415':failure('Unsupported request media type')}},
    delete:{operationId:'delete'+kind,summary:'Delete only when unused with links:read and '+permission+'delete',
      parameters:transitionParams,responses},
  };
};
const hookAccess='Requires webhooks:manage and links:read. No outbound network transport is configured.';
const hookFailures={...authFailures,'400':failure('Invalid request or cursor'),'404':failure('Webhook or delivery not found')};
const hookWriteFailures={...hookFailures,'409':failure('Idempotency conflict or ineligible delivery'),
  '413':failure('Request body too large'),'415':failure('Unsupported media type'),'422':failure('Invalid settings')};
const hookConfig=(operationId:string,summary:string,request?:z.ZodType)=>({
  operationId,summary,description:hookAccess,parameters:transitionParams,
  ...(request?{requestBody:{required:true,content:json(request)}}:{}),
  responses:{'200':{description:'Updated or replayed',content:json(webhookReceipt),headers:{ETag:etag}},
    ...hookWriteFailures,'412':failure('Stale configuration'),'428':failure('If-Match required')},
});
const hookQueue=(operationId:string,summary:string)=>({
  operationId,summary,description:hookAccess,parameters:[transitionParams[0],transitionParams[2]],
  responses:{'202':{description:'Queued or replayed',content:json(deliveryReceipt)},
    ...hookFailures,'409':failure('Ineligible or conflicting key'),'429':failure('Test limit reached')},
});
export const openapi = {
  openapi:'3.1.0', info:{title:'Shoug Link Admin API',version:'0.1.0-draft'}, servers:[{url:'/api/v1'}],
  components:{securitySchemes:{accessOAuth:{type:'http',scheme:'bearer',description:'Cloudflare Access Managed OAuth opaque access token.'}}},
  security:[{accessOAuth:[]}],
  paths:{
    '/domains':{get:{
      operationId:'listDomains',summary:'List verified active domains by ascending ID. Requires links:read.',
      parameters:aliasPageParams,
      responses:{'200':{description:'Active domains',content:json(domainPage)},...authFailures,'400':failure('Invalid page')},
    }},
    '/links/{id}/aliases':{get:{
      operationId:'listLinkAliases',summary:'List non-retired aliases by ascending ID. Requires links:read.',
      parameters:[transitionParams[0],...aliasPageParams],
      responses:{'200':{description:'Alias page with parent link revision',headers:{ETag:etag},content:json(aliasPage)},
        ...authFailures,'400':failure('Invalid page'),'404':failure('Link not found')},
    },post:{
      operationId:'createLinkAlias',summary:'Reserve an alias on an active verified domain without changing the primary URL',
      description:'Requires links:read, links:update and links:create. The parent link ETag guards all aliases. Maximum 200 non-retired aliases per link.',
      parameters:transitionParams,requestBody:{required:true,content:json(createAliasInput)},
      responses:{'201':{...aliasSuccess,headers:{ETag:etag,Location:{description:'New alias',schema:{type:'string'}}}},
        ...aliasFailures,'409':failure('Reserved slug, alias limit or key conflict')},
    }},
    '/links/{id}/aliases/{aliasId}':{patch:{
      operationId:'updateLinkAlias',summary:'Enable or disable an alias with links:read and links:update',
      parameters:aliasParams,requestBody:{required:true,content:json(updateAliasInput)},
      responses:{'200':aliasSuccess,...aliasFailures},
    },delete:{
      operationId:'deleteLinkAlias',summary:'Permanently retire an alias. The slug remains reserved.',
      description:'Requires links:read, links:update and links:delete. No body or query.',
      parameters:aliasParams,responses:{'200':aliasSuccess,...transitionFailures},
    }},
    '/links/{id}/password': {
      get: { operationId: 'getLinkPasswordStatus', summary: 'Read protection status with links:read',
        parameters: [transitionParams[0]], responses: { ...authFailures, '404': failure('Link not found'), '200': passwordSuccess } },
      put: { operationId: 'setLinkPassword', summary: 'Protect all aliases with links:read, links:update and links:password',
        description: 'Disabled pending security and CPU verification. Replaces the existing password and invalidates old forms. Never sent back.',
        parameters: transitionParams, requestBody: { required: true, content: json(setPasswordInput) },
        responses: { ...transitionFailures, '200': passwordSuccess, '413': failure('Request body too large'), '415': failure('Unsupported media type') } },
      delete: { operationId: 'removeLinkPassword', summary: 'Remove protection with links:read, links:update and links:password',
        description: 'All aliases become accessible subject to any remaining restrictions. No body or query.',
        parameters: transitionParams, responses: { ...transitionFailures, '200': passwordSuccess } },
    },
    '/links/{id}/usage-limit': {
      get: { operationId: 'getUsageLimit', summary: 'Read settings and current or retained usage with links:read',
        description: 'Use this parent link ETag as If-Match for all usage changes. Grants increment usedCount without changing settings, revision or ETag.',
        parameters: [transitionParams[0]], responses: { ...authFailures, '404': failure('Link not found'),
          '200': { description: 'Usage limit and count', content: json(usageView), headers: { ETag: etag } } } },
      put: { operationId: 'setUsageLimit', summary: 'Set a shared limit with links:read and links:update',
        description: 'A one-use limit requires confirmation. Set confirmExhausted to true when current usage already meets or exceeds the proposed limit.',
        parameters: transitionParams, requestBody: { required: true, content: json(setUsageInput) }, responses: usageResponses },
      delete: { operationId: 'deleteUsageLimit', summary: 'Remove the limit while retaining grants with links:read and links:update',
        parameters: transitionParams, responses: usageResponses },
    },
    '/links/{id}/usage-limit/reset': { post: { operationId: 'resetUsageLimit',
      summary: 'Explicitly reset an existing limit with links:read and links:update',
      description: 'Requires the parent settings If-Match, expectedUsedCount from a fresh GET and confirmReset=true. A new grant leaves the ETag unchanged but rejects a stale count with 409. Success advances the parent revision and invalidates outstanding forms.',
      parameters: transitionParams, requestBody: { required: true, content: json(resetUsageInput) }, responses: usageResponses } },
    '/links/{id}/rules':{
      get:{operationId:'getLinkRules',summary:'Read ordered rules and default destination with links:read',
        parameters:[transitionParams[0]],responses:{...authFailures,'404':failure('Link not found'),
          '200':{description:'Ordered rules and current link revision',headers:{ETag:etag},content:json(rulesView)}}},
      put:{operationId:'replaceLinkRules',summary:'Replace rules with links:read and links:update',
        parameters:transitionParams,requestBody:{required:true,content:json(rulesInput)},
        responses:{...transitionFailures,'413':failure('Request body too large'),'415':failure('Unsupported media type'),
          '200':{description:'Saved rules for this revision',headers:{ETag:etag},content:json(rulesView)}}},
    },
    '/links/{id}/rules/evaluate':{post:{operationId:'evaluateLinkRules',
      summary:'Simulate proposed rules against the current default URL with links:read. No mutation.',
      parameters:transitionParams.slice(0,2),requestBody:{required:true,content:json(simulationInput)},
      responses:{...transitionFailures,'413':failure('Request body too large'),'415':failure('Unsupported media type'),
        '200':{description:'Index of first match or null for the default',content:json(simulationResult)}}}},
    '/folders':{...classificationList('listFolders',folderPage),
      post:classificationCreate('createFolder','folders:create',createFolderInput,folder)},
    '/tags':{...classificationList('listTags',tagPage),
      post:classificationCreate('createTag','tags:create',createTagInput,tag)},
    '/folders/{id}':classificationDetail('Folder',folder,updateFolderInput),
    '/tags/{id}':classificationDetail('Tag',tag,updateTagInput),
    '/links/{id}/versions':{get:{
      operationId:'listLinkVersions',summary:'Read version metadata, newest first, including logically deleted links',
      parameters:[transitionParams[0],
        {name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:200,default:50}},
        {name:'cursor',in:'query',schema:{type:'string'},description:'Opaque continuation for the same link'}],
      responses:{'200':{description:'Version timeline',content:json(historyPage)},...authFailures,
        '400':failure('Invalid query or cursor'),'404':failure('Link not found')},
    }},
    '/links/{id}/versions/{version}':{get:{
      operationId:'getLinkVersion',summary:'Read a single version with allowlisted link settings',
      parameters:[transitionParams[0],{name:'version',in:'path',required:true,schema:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER}}],
      responses:{'200':{description:'Version with settings',content:json(historyDetail)},...authFailures,
        '404':failure('Version not found')},
    }},
    '/links':{get:{operationId:'listLinks',summary:'List authorized short links (newest creation by default)',
      parameters:[{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:200,default:50}},
        {name:'sort',in:'query',schema:{...z.toJSONSchema(linkSort),default:'newest'},
          description:'Creation time descending or ascending, or most recently updated. Ties use the link ID in the same direction.'},
        {name:'folderId',in:'query',schema:z.toJSONSchema(linkId)},
        {name:'tagIds',in:'query',style:'form',explode:false,description:'Require all selected tags',
          schema:{type:'array',minItems:1,maxItems:10,uniqueItems:true,items:z.toJSONSchema(linkId)}},
        {name:'favorite',in:'query',schema:{type:'boolean'}},
        {name:'q',in:'query',schema:{type:'string',minLength:1,maxLength:256},
          description:'Literal substring of title, primary slug, destination, memo or assigned tag name.'},
        {name:'status',in:'query',schema:{type:'string',enum:['active','paused','deleted']}},
        {name:'domainId',in:'query',schema:z.toJSONSchema(linkId)},{name:'cursor',in:'query',schema:{type:'string',maxLength:140},description:'Opaque continuation for the same filters'}],
      responses:{'200':{description:'Bounded page',content:json(linkPage)},...authFailures,'400':failure('Invalid filter or cursor')},
    },post:{operationId:'createLink',summary:'Create a short link',
      description:'Setting a folder, tags or an initial usage limit also requires links:read. Initial protection requires links:read, links:password and the password feature gate. Restrictions are committed atomically with the reservation.',
      parameters:[{name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',pattern:'^[A-Za-z0-9._:-]{1,128}$'}}],
      requestBody:{required:true,content:json(createInput)},
      responses:{'201':{description:'Created (or original result replayed)',content:json(link),headers:{ETag:etag,
        Location:{description:'Admin resource path',schema:{type:'string'}}}},
        ...authFailures,'400':failure('Invalid request'), '409':failure('Slug or idempotency conflict'),
        '413':failure('Request body too large'), '415':failure('Unsupported request media type'), '422':failure('Invalid input')},
    }},
    '/links/{id}':{get:{operationId:'getLink',summary:'Read a short link by ID',
      parameters:[{name:'id',in:'path',required:true,schema:z.toJSONSchema(linkId)}],
      responses:{'200':{description:'Link found',content:json(link),headers:{ETag:etag}},...authFailures,'404':failure('Link not found')},
    },patch:{operationId:'updateLink',summary:'Update allowed configuration fields using a strong revision tag',
      description:'Requires links:read and links:update. Omitted settings stay unchanged. Use null to remove the folder and [] to clear all tags. Tag IDs must be distinct.',
      parameters:[{name:'id',in:'path',required:true,schema:z.toJSONSchema(linkId)},
        {name:'If-Match',in:'header',required:true,schema:{type:'string'},description:'Strong ETag from authorized read; wildcard is not allowed'},
        {name:'Idempotency-Key',in:'header',required:true,schema:{type:'string',pattern:'^[A-Za-z0-9._:-]{1,128}$'}}],
      requestBody:{required:true,content:{'application/json':{schema:{...z.toJSONSchema(updateInput,{target:'draft-2020-12'}),minProperties:1}}}},
      responses:{'200':{description:'Updated (or original authorized revision replayed)',content:json(detailedLink),headers:{ETag:etag}},
        ...authFailures,'400':failure('Invalid request'),'404':failure('Link not found'),'409':failure('Conflict'),
        '412':failure('Stale or invalid revision tag'),'413':failure('Request body too large'),'415':failure('Unsupported request media type'),
        '422':failure('Invalid input'),'428':failure('If-Match required')},
    },delete:{operationId:'deleteLink',summary:'Logically delete a link while preserving its URL reservation',
      description:'No request body or query. Requires separate delete and read permissions.',parameters:transitionParams,responses:transitionResponses}},
    '/links/{id}/tags':{put:{
      operationId:'replaceLinkTags',summary:'Replace the entire tag set using links:read and links:update',
      description:'Up to 50 distinct tag IDs. An empty array clears all tags. Other settings are preserved.',
      parameters:transitionParams,requestBody:{required:true,content:json(replaceTagsInput)},
      responses:{...transitionResponses,'413':failure('Request body too large'),'415':failure('Unsupported request media type')},
    }},
    '/links/{id}/versions/{version}/restore':{post:{operationId:'restoreLinkVersion',summary:'Restore an earlier version as a new revision',
      description:'Requires restore and read. Restores destination, title, description, favorite, period, status and recorded classifications and rules. Passwords, usage limits and consumption are preserved. Restoring nonempty rules onto a restricted link returns 409 rules_restricted. Missing snapshot fields preserve current classifications or rules. No request body or query.',
      parameters:[...transitionParams,{name:'version',in:'path',required:true,schema:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER}}],
      responses:transitionResponses}},
    '/links/{id}/duplicate':{post:{operationId:'duplicateLink',summary:'Create a new link with a new random slug',
      description:'Requires create and read. Restricted links cannot be duplicated. Copies destination, title and description on the same domain. No request body or query.',
      parameters:transitionParams,responses:{...transitionFailures,'201':{description:'Created or replayed',content:json(link),
        headers:{ETag:etag,Location:{description:'Admin resource path',schema:{type:'string'}}}}}}},
    '/links/{id}/restore':{post:{operationId:'restoreLink',summary:'Restore the exact preserved logical deletion',
      description:'No request body or query. Requires separate restore and read permissions; restores original active/paused state.',
      parameters:transitionParams,responses:transitionResponses}},
    '/analytics/overview':analyticsRead('getAnalyticsOverview',analyticsReport,{hourly:true,dimension:'optional'}),
    '/analytics/timeseries':analyticsRead('getAnalyticsTimeseries',analyticsReport,{hourly:true}),
    '/analytics/dimensions':analyticsRead('getAnalyticsDimensions',analyticsReport,{dimension:'required'}),
    '/analytics/top-links':analyticsRead('getAnalyticsTopLinks',analyticsTopLinks,{ranking:true}),
    '/analytics/quality':analyticsRead('getAnalyticsQuality',analyticsQuality),
    '/links/{id}/analytics':analyticsRead('getLinkAnalytics',analyticsReport,{link:true,hourly:true,dimension:'optional'}),
    '/health/links':{get:{operationId:'listLinkHealth',summary:'Current primary-target health with links:read',
      parameters:[...healthPagination,{name:'status',in:'query',schema:z.toJSONSchema(healthStatus)}],
      responses:{'200':{description:'Health statuses',content:json(healthPage)},...authFailures,'400':failure('Invalid filter or cursor')}}},
    '/links/{id}/health':{get:{operationId:'getLinkHealth',summary:'Current primary-target health with links:read',
      parameters:[transitionParams[0]],responses:{'200':{description:'Health status',content:json(healthSummary)},
        ...authFailures,'400':failure('Unexpected query'),'404':failure('Link not found')}}},
    '/links/{id}/health/checks':{get:{operationId:'listHealthChecks',summary:'Last 90 days, newest first, with links:read',
      parameters:[transitionParams[0],...healthPagination],responses:{'200':{description:'Check history',content:json(checksPage)},
        ...authFailures,'400':failure('Invalid cursor'),'404':failure('Link not found')}}},
    '/links/{id}/health/check':{post:{operationId:'checkLinkHealth',summary:'Queue a check with links:read and health:check',
      description:'No request body or query. Disabled pending outbound verification. Never changes publication.',
      parameters:[transitionParams[0],transitionParams[2]],responses:{'202':{description:'Queued or replayed',content:json(checkReceipt)},
        ...authFailures,'400':failure('Invalid request'),'404':failure('Link not found'),'409':failure('Ineligible, pending or conflicting key'),
        '429':failure('Manual check limit reached')}}},
    '/webhooks':{
      get:{operationId:'listWebhooks',summary:'Read webhook hosts and subscriptions',description:hookAccess,
        parameters:aliasPageParams,responses:{'200':{description:'Redacted settings',content:json(webhookPage)},...hookFailures}},
      post:{operationId:'createWebhook',summary:'Register a webhook, disabled unless explicitly requested',description:hookAccess,
        parameters:[transitionParams[2]],requestBody:{required:true,content:json(createWebhook)},
        responses:{'201':{description:'Created or replayed',content:json(webhookReceipt),headers:{ETag:etag}},...hookWriteFailures}}},
    '/webhooks/{id}':{
      patch:hookConfig('editWebhook','Change name, subscriptions or enabled state',editWebhook),
      delete:hookConfig('deleteWebhook','Revoke subscriptions and discard sealed credentials')},
    '/webhooks/{id}/rotate-secret':{post:hookConfig('rotateWebhookSecret','Replace the signing key',rotateWebhook)},
    '/webhooks/{id}/test':{post:hookQueue('testWebhook','Queue an isolated test event')},
    '/webhooks/{id}/deliveries':{get:{operationId:'listWebhookDeliveries',summary:'Read bounded delivery history',
      description:hookAccess,parameters:[transitionParams[0],...aliasPageParams],
      responses:{'200':{description:'Redacted delivery history',content:json(deliveryPage)},...hookFailures}}},
    '/webhook-deliveries/{id}/retry':{post:hookQueue('retryWebhookDelivery','Retry an eligible failed delivery')},
  },
};
