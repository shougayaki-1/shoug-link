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
const link = z.strictObject({
  id:linkId, shortUrl:z.url(), slug:z.string(), destinationUrl:z.url(),
  status:z.enum(['active','paused','deleted']), revision:z.number().int().positive(),
  createdAt:z.iso.datetime(),
});
const detailedLink=link.extend({title:z.string(),description:z.string().nullable()});
const listedLink=detailedLink.extend({etag:z.string()});
const linkPage=z.strictObject({items:listedLink.array().max(200),nextCursor:z.string().nullable()});
const problem = z.strictObject({
  type:z.string(), title:z.string(), status:z.number().int(), code:z.string(), detail:z.string(), requestId:z.uuid(),
});

export const versionSummary = z.strictObject({
  version:z.number().int().positive(),
  changeType:z.enum(['create','edit','delete','restore']),
  createdAt:z.iso.datetime(),
  restoredFromVersion:z.number().int().positive().nullable(),
});
const historyPage = z.strictObject({items:versionSummary.array().max(200),nextCursor:z.string().nullable()});
const historyDetail = versionSummary.extend({snapshot:mutationSnapshot});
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
const transitionResponses={
  '200':{description:'Applied (or original authorized revision replayed)',content:json(detailedLink),headers:{ETag:etag}},
  ...authFailures,'400':failure('Invalid request or unexpected request body/query'),'404':failure('Link not found'),
  '409':failure('Idempotency conflict'),'412':failure('Stale revision or incompatible current state'),
  '422':failure('Ineligible reservation, domain or input'),'428':failure('If-Match required'),
};
export const openapi = {
  openapi:'3.1.0', info:{title:'Shoug Link Admin API',version:'0.1.0-draft'}, servers:[{url:'/api/v1'}],
  components:{securitySchemes:{accessOAuth:{type:'http',scheme:'bearer',description:'Cloudflare Access Managed OAuth opaque access token.'}}},
  security:[{accessOAuth:[]}],
  paths:{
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
    '/links':{get:{operationId:'listLinks',summary:'List authorized short links (newest creation first)',
      parameters:[{name:'limit',in:'query',schema:{type:'integer',minimum:1,maximum:200,default:50}},
        {name:'q',in:'query',schema:{type:'string',minLength:1,maxLength:256}},{name:'status',in:'query',schema:{type:'string',enum:['active','paused','deleted']}},
        {name:'domainId',in:'query',schema:z.toJSONSchema(linkId)},{name:'cursor',in:'query',schema:{type:'string',maxLength:140},description:'Opaque continuation for the same filters'}],
      responses:{'200':{description:'Bounded page',content:json(linkPage)},...authFailures,'400':failure('Invalid filter or cursor')},
    },post:{operationId:'createLink',summary:'Create a short link',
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
    '/links/{id}/restore':{post:{operationId:'restoreLink',summary:'Restore the exact preserved logical deletion',
      description:'No request body or query. Requires separate restore and read permissions; restores original active/paused state.',
      parameters:transitionParams,responses:transitionResponses}},
  },
};
