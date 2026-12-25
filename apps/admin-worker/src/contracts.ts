import { z } from 'zod';

export const linkId = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
export const createInput = z.strictObject({
  destinationUrl:z.string().min(1).max(4096),
  domainId:linkId.optional(),
  slug:z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/i).optional(),
  title:z.string().max(512).optional(),
  description:z.string().max(4096).optional(),
});
const link = z.strictObject({
  id:linkId, shortUrl:z.url(), slug:z.string(), destinationUrl:z.url(),
  status:z.enum(['active','paused','deleted']), revision:z.number().int().positive(),
  createdAt:z.iso.datetime(),
});
const problem = z.strictObject({
  type:z.string(), title:z.string(), status:z.number().int(), code:z.string(), detail:z.string(), requestId:z.uuid(),
});

const json = (schema: z.ZodType) => ({'application/json':{schema:z.toJSONSchema(schema, {target:'draft-2020-12'})}});
const failure = (description: string) => ({description, content:{'application/problem+json':{
  schema:z.toJSONSchema(problem, {target:'draft-2020-12'}),
}}});
const etag = {description:'Strong opaque revision tag.', schema:{type:'string'}};
const authFailures = {'401':failure('Authentication required'), '403':failure('Permission missing'),
  '500':failure('Internal failure'), '503':failure('Temporarily unavailable')};
export const openapi = {
  openapi:'3.1.0', info:{title:'Shoug Link Admin API',version:'0.1.0-draft'}, servers:[{url:'/api/v1'}],
  components:{securitySchemes:{accessOAuth:{type:'http',scheme:'bearer',description:'Cloudflare Access Managed OAuth opaque access token.'}}},
  security:[{accessOAuth:[]}],
  paths:{
    '/links':{post:{operationId:'createLink',summary:'Create a short link',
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
    }},
  },
};
