import { aliasPage, aliasReceipt, createAliasInput, domainPage, linkId, pageQuery, updateAliasInput } from '@shoug-link/admin-contract/links';
import type { AliasChange, CoreLinks } from '@shoug-link/core-db';
import type { Hono, Context } from 'hono';
import type { AdminD1, ApiContext, AliasHelpers } from './index.js';

type Variables = {Variables:ApiContext};
type AliasRow = {
  link_id:string|null; revision:number; id:string|null; domain_id:string; hostname:string;
  normalized_slug:string; enabled:number; created_at:number;
};

function pagination(url:string, prefix:string) {
  const params=new URL(url).searchParams;
  const input=pageQuery.safeParse(Object.fromEntries(params));
  if (!input.success || params.size!==Object.keys(input.data).length) return null;
  const {cursor}=input.data;
  const after=cursor?.slice(prefix.length)??'';
  if (cursor && (!cursor.startsWith(prefix) || !linkId.safeParse(after).success)) return null;
  return {limit:Number(input.data.limit??50),after};
}

export function registerAliasRoutes(app:Hono<Variables>,db:AdminD1,base:string,core:CoreLinks,helpers:AliasHelpers) {
  const {principalFilter,problem,readBody,safeHeaders,etag,parseRevision,IDEMPOTENCY_KEY}=helpers;

  app.get(`${base}/domains`, async c=>{
    const requestId=c.get('requestId'), owner=c.get('owner');
    const page=pagination(c.req.url,'domains.');
    if (!page) return problem(requestId,'invalid','invalid_list_query');
    const {limit,after}=page;
    const result=await db.prepare(`WITH admitted AS (SELECT a.id FROM principals a WHERE ${principalFilter}),
        page AS (SELECT id,hostname,is_default FROM domains WHERE status='active' AND verified_at IS NOT NULL
          AND id>? AND EXISTS(SELECT 1 FROM admitted) ORDER BY id LIMIT ?)
      SELECT page.* FROM admitted LEFT JOIN page ON 1=1 ORDER BY page.id`)
      .bind(owner.issuer,owner.subject,owner.expiresAtSeconds,'links:read',after,limit+1)
      .all<{id:string|null;hostname:string;is_default:number}>();
    if (!result.success) throw new Error('Domain read failed');
    if (!result.results.length) return problem(requestId,'forbidden','links_read_denied');
    const items=result.results[0]?.id===null ? [] : result.results.slice(0,limit).map(row=>({
      id:row.id,hostname:row.hostname,isDefault:row.is_default===1,
    }));
    const nextCursor=result.results.length>limit?'domains.'+items.at(-1)!.id:null;
    return Response.json(domainPage.parse({items,nextCursor}),{headers:safeHeaders});
  });

  app.get(`${base}/links/:id/aliases`,async c=>{
    const requestId=c.get('requestId'), owner=c.get('owner'), id=c.req.param('id');
    if (!linkId.safeParse(id).success) return problem(requestId,'missing','not_found');
    const prefix='aliases.'+id+'.';
    const page=pagination(c.req.url,prefix);
    if (!page) return problem(requestId,'invalid','invalid_list_query');
    const {limit,after}=page;
    const result=await db.prepare(`WITH admitted AS (SELECT a.id FROM principals a WHERE ${principalFilter}),
        target AS (SELECT id,revision FROM links WHERE id=? AND EXISTS(SELECT 1 FROM admitted)),
        page AS (SELECT u.id,u.domain_id,u.normalized_slug,d.hostname,u.enabled,u.created_at
          FROM public_urls u JOIN domains d ON d.id=u.domain_id
          WHERE u.link_id=(SELECT id FROM target) AND u.is_primary=0 AND u.deleted_at IS NULL AND u.id>?
          ORDER BY u.id LIMIT ?)
      SELECT target.id AS link_id,target.revision,page.* FROM admitted
        LEFT JOIN target ON 1=1 LEFT JOIN page ON 1=1 ORDER BY page.id`)
      .bind(owner.issuer,owner.subject,owner.expiresAtSeconds,'links:read',id,after,limit+1).all<AliasRow>();
    if (!result.success) throw new Error('Alias read failed');
    const first=result.results[0];
    if (!first) return problem(requestId,'forbidden','links_read_denied');
    if (first.link_id===null) return problem(requestId,'missing','not_found');
    const items=first.id===null ? [] : result.results.slice(0,limit).map(row=>({
      id:row.id,domainId:row.domain_id,slug:row.normalized_slug,shortUrl:`https://${row.hostname}/${row.normalized_slug}`,
      enabled:row.enabled===1,createdAt:new Date(row.created_at).toISOString(),deletedAt:null,
    }));
    const nextCursor=result.results.length>limit?prefix+items.at(-1)!.id:null;
    const body=aliasPage.parse({linkId:id,revision:first.revision,items,nextCursor});
    return Response.json(body,{headers:{...safeHeaders,ETag:etag(id,first.revision)}});
  });

  const mutate=async (c:Context<Variables>,action:AliasChange['action'])=>{
    const requestId=c.get('requestId'),owner=c.get('owner');
    const id=c.req.param('id')??'',aliasId=c.req.param('aliasId')??'';
    const permission=action==='create'?'links:create':action==='delete'?'links:delete':'links:update';
    const authorize=()=>db.prepare(`SELECT a.id FROM principals a WHERE ${principalFilter}
      AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:read')
      AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:update')`)
      .bind(owner.issuer,owner.subject,owner.expiresAtSeconds,permission).first<{id:string}>();
    const actor=await authorize();
    if (!actor) return problem(requestId,'forbidden','alias_change_denied');
    if (!linkId.safeParse(id).success || (action!=='create' && !linkId.safeParse(aliasId).success)) {
      return problem(requestId,'missing','not_found');
    }
    const match=c.req.header('if-match');
    if (match===undefined) return problem(requestId,'precondition','if_match_required');
    const revision=parseRevision(match,id);
    if (revision===null) return problem(requestId,'stale','revision_mismatch');
    const idempotencyKey=c.req.header('idempotency-key')??'';
    if (!IDEMPOTENCY_KEY.test(idempotencyKey)) return problem(requestId,'invalid','idempotency_key_required');
    if (new URL(c.req.url).search || (action==='delete' && c.req.raw.body!==null)) {
      return problem(requestId,'invalid','unexpected_body_or_query');
    }
    let change:AliasChange;
    if (action==='create') {
      const input=createAliasInput.safeParse(await readBody(c.req.raw));
      if (!input.success) return problem(requestId,'input','invalid_alias');
      change={action,...input.data};
    } else if (action==='edit') {
      const input=updateAliasInput.safeParse(await readBody(c.req.raw));
      if (!input.success) return problem(requestId,'input','invalid_alias');
      change={action,aliasId,...input.data};
    } else change={action,aliasId};

    const receipt=await core.changeAlias({actorId:actor.id,accessOwner:owner,requestId,idempotencyKey},id,revision,change);
    if ((await authorize())?.id!==actor.id) return problem(requestId,'forbidden','alias_change_denied');
    if (receipt.id!==id || receipt.revision!==revision+1 ||
        (change.action!=='create' && change.aliasId!==receipt.publicUrlId)) throw new Error('Invalid alias receipt');
    const body=aliasReceipt.parse({linkId:id,revision:receipt.revision,alias:{
      id:receipt.publicUrlId,domainId:receipt.domainId,slug:receipt.slug,
      shortUrl:`https://${receipt.domainHostname}/${receipt.slug}`,enabled:receipt.enabled,
      createdAt:new Date(receipt.createdAt).toISOString(),
      deletedAt:receipt.deletedAt===null?null:new Date(receipt.deletedAt).toISOString(),
    }});
    return Response.json(body,{status:action==='create'?201:200,headers:{
      ...safeHeaders,ETag:etag(id,receipt.revision),
      ...(action==='create'?{Location:`${base}/links/${id}/aliases/${receipt.publicUrlId}`}:{}),
    }});
  };
  app.post(`${base}/links/:id/aliases`,c=>mutate(c,'create'));
  app.patch(`${base}/links/:id/aliases/:aliasId`,c=>mutate(c,'edit'));
  app.delete(`${base}/links/:id/aliases/:aliasId`,c=>mutate(c,'delete'));
}
