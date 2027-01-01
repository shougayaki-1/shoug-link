import '@shoug-link/admin-contract/no-eval';
import { passwordKey, registerPasswordRoutes, type PasswordConfig } from './password.js';
import { registerUsageRoutes } from './usage.js';
import { registerRules } from './rules.js';
import { registerAliasRoutes } from './aliases.js';

import {updateFolderInput,updateTagInput,classificationReceipt} from '@shoug-link/admin-contract/links';
import { replaceTagsInput, createFolderInput, createTagInput, folder, tag, folderPage, tagPage, pageQuery } from '@shoug-link/admin-contract/links';
import { issueToken, matchingWebCookie, validToken, webAssertion } from './web-session.js';
import { Hono, type Context } from 'hono';
import type { JWTVerifyGetKey } from 'jose';
import { CoreError, CoreLinks, normalizeDestination, accessOwnerCurrent } from '@shoug-link/core-db';
import type { AccessOwner, CoreD1, Statement } from '@shoug-link/core-db';
import type { AdminProblem } from '@shoug-link/admin-contract';
import { accessKeys, externalAssertion, separateAudiences, validAccessConfig, verifyOwnerAssertion } from './access.js';
import {mcpManagementResource,mcpAccess,type McpSettings} from '@shoug-link/access/mcp';
import {nativeInvocation,providerProof} from '@shoug-link/admin-contract/mcp';
import type {McpAdminEnv} from './mcp.js';
import type { AccessConfig, AdminAudiences } from './access.js';
import { versionSummary, createInput, storedSnapshot, linkId, listInput, openapi, updateInput } from './contracts.js';
import type { AnalyticsD1 } from '@shoug-link/analytics-db';
import { analyticsGet, registerAnalytics } from './analytics.js';
import { healthGet, registerHealth, type HealthConfig } from './health.js';
import { registerWebhooks, webhookGet } from './webhooks.js';
import type { WebhookConfig } from '@shoug-link/webhooks';
import {registerMcpApprovals,type ApprovalConfig} from './mcp-approvals.js';
export { openapi };

const API = '/api/v1';
const BODY_MAX = 16_384;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,128}$/;
const safeHeaders = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer','Content-Security-Policy':"frame-ancestors 'none'"};

export type ApiContext = { passwordIntentSecret?: string; strictLimitsEnabled?: boolean; requestId: string; owner: AccessOwner };
type AdminConfig = AccessConfig & PasswordConfig & HealthConfig & { webhooks?:WebhookConfig; strictLimitsEnabled?: boolean; rulesEnabled?: boolean; mcpApprovals?:ApprovalConfig };
type OwnerAction = 'links:password' | `${'folders'|'tags'}:${'create'|'update'|'delete'}` | 'links:read' | 'links:create' | 'links:update' | 'links:delete' | 'links:restore';
type AdminStatement = Omit<Statement,'bind'> & {bind(...values:(string|number|null)[]):AdminStatement;all<T>():Promise<{success:boolean;results:T[]}>};
export type AdminD1 = Omit<CoreD1,'prepare'> & {prepare(sql:string):AdminStatement};
type LinkStatus = 'active' | 'paused' | 'deleted';
type LinkRow = { id: string; slug: string; hostname: string; destination_url: string; status: LinkStatus;
  revision: number; created_at: number };
const problems = {
  invalid:[400,'Bad Request','Invalid request'], auth:[401,'Unauthorized','Authentication required'],
  forbidden:[403,'Forbidden','Permission missing'], missing:[404,'Not Found','Link not found'],
  conflict:[409,'Conflict','Conflict'], tooLarge:[413,'Content Too Large','Request body too large'],
  media:[415,'Unsupported Media Type','Unsupported request media type'], input:[422,'Unprocessable Content','Invalid input'],
  stale:[412,'Precondition Failed','Revision no longer current'], precondition:[428,'Precondition Required','If-Match required'],
  rate:[429,'Too Many Requests','Rate limit reached'],
  webhookMissing:[404,'Not Found','Webhook or delivery not found'],
  internal:[500,'Internal Server Error','Internal failure'], unavailable:[503,'Service Unavailable','Temporarily unavailable'],
} as const;

function problem(requestId: string, kind: keyof typeof problems, code: string): Response {
  const [status,title,detail] = problems[kind];
  const body: AdminProblem = {type:'about:blank',title,status,code,detail,requestId};
  return Response.json(body,{status,headers:{...safeHeaders,'Content-Type':'application/problem+json',
    ...(kind === 'auth' ? {'WWW-Authenticate':'Bearer'} : {})}});
}

function linkBody(row: LinkRow) {
  // Domain comes from the provisioned Core DB, never the request Host or a forwarded URL.
  if (row.hostname.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(row.hostname)) {
    throw new Error('Invalid canonical domain');
  }
  const {id, slug, destination_url:destinationUrl, status:linkStatus, revision} = row;
  return {id,slug,destinationUrl,status:linkStatus,revision,shortUrl:`https://${row.hostname}/${slug}`,createdAt:new Date(row.created_at).toISOString()};
}
const etag=(id:string,revision:number)=>`"sl-${id}-v${revision}"`;
type Assignment = {passwordProtected?: true; usageLimit?: { maxCount: number; requiresConfirmation: boolean }; folderId?:string|null;tagIds?:string[]};
type Settings = {title:string;description:string|null;isFavorite:boolean;startsAt:string|null;expiresAt:string|null};
function linkResponse(row:LinkRow,status:200|201,metadata?:Assignment | (Settings & Assignment),base=API) {
  // The revision ETag is a strong CAS token. Prevent transport transforms
  // from stripping or weakening it (for example, CDN compression).
  return Response.json({...linkBody(row),...metadata}, {status,headers:{...safeHeaders,'Cache-Control':'no-store, no-transform',ETag:etag(row.id,row.revision),
    ...(status===201?{Location:`${base}/links/${row.id}`}:{})}});
}

class RequestProblem extends Error {
  constructor(readonly kind: keyof typeof problems, readonly code: string) { super(code); }
}

// workerd can expose a zero-byte POST as a stream. Check EOF, never just Content-Length.
async function hasEmptyBody(request: Request): Promise<boolean> {
  if (!request.body) return true;
  const reader = request.body.getReader();
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return true;
      if (part.value.byteLength) {
        void reader.cancel().catch(() => undefined);
        return false;
      }
    }
  } catch {
    return false;
  } finally {
    reader.releaseLock();
  }
}

async function readBody(request: Request): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';',1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new RequestProblem('media','json_required');
  }
  if (request.headers.get('content-encoding') && request.headers.get('content-encoding') !== 'identity') {
    throw new RequestProblem('media','content_encoding_not_supported');
  }
  const reader = request.body?.getReader();
  if (!reader) throw new RequestProblem('invalid','empty_body');
  const chunks = new Uint8Array(BODY_MAX);
  let used = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (part.value.byteLength > BODY_MAX - used) {
        void reader.cancel().catch(() => undefined);
        throw new RequestProblem('tooLarge','body_too_large');
      }
      chunks.set(part.value, used);
      used += part.value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(chunks.subarray(0,used))) as unknown;
  } catch (error) {
    if (error instanceof RequestProblem) throw error;
    throw new RequestProblem('invalid','malformed_json');
  } finally { reader.releaseLock(); }
}

type VersionRow = {version:number;change_type:string;created_at:number;restored_from_version:number|null};
function validVersion(value:string) {
  return /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value));
}
function versionBody(row:VersionRow) {
  return versionSummary.parse({version:row.version, changeType:row.change_type,
    createdAt:new Date(row.created_at).toISOString(), restoredFromVersion:row.restored_from_version});
}

type AssignmentRow = {folder_id:string|null;tag_ids:string};
const assignmentFields = `l.folder_id,(SELECT json_group_array(tag_id) FROM
  (SELECT tag_id FROM link_tags WHERE link_id=l.id ORDER BY tag_id)) AS tag_ids`;
function assignment(row:AssignmentRow) {
  return {
    folderId:row.folder_id===null ? null : linkId.parse(row.folder_id),
    tagIds:replaceTagsInput.shape.tagIds.parse(JSON.parse(row.tag_ids)),
  };
}
type ListRow=LinkRow & AssignmentRow & {starts_at:number|null;expires_at:number|null;title:string;description:string|null;is_favorite:number};
function parseRevision(value:string,id:string) {
  const match=/^"sl-([a-f0-9-]{36})-v([1-9][0-9]*)"$/.exec(value);
  const revision=Number(match?.[2]);
  return match?.[1]===id&&Number.isSafeInteger(revision)&&revision<Number.MAX_SAFE_INTEGER?revision:null;
}
async function filterFingerprint(value:unknown) {
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
const principalFilter = `a.type='owner' AND a.enabled=1 AND a.external_issuer=? AND a.external_subject=?
  AND CAST(strftime('%s','now') AS INTEGER) < ?
  AND EXISTS (SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission=?)`;

const aliasHelpers={principalFilter,problem,readBody,safeHeaders,etag,parseRevision,IDEMPOTENCY_KEY};
export type AliasHelpers=typeof aliasHelpers;

const principalFor = (db:AdminD1) => (owner: AccessOwner, action: OwnerAction) => db.prepare(
    `SELECT a.id FROM principals a WHERE ${principalFilter}`,
  ).bind(owner.issuer,owner.subject,owner.expiresAtSeconds,action).first<{id:string}>();
async function createLink(c:Context<{Variables:ApiContext}>,db:AdminD1,core:CoreLinks,base:string,namespace='') {
    const principal = principalFor(db);
    const requestId = c.get('requestId');
    const accessOwner = c.get('owner');
    const actor = await principal(accessOwner,'links:create');
    if (!actor) return problem(requestId,'forbidden','links_create_denied');
    const idempotencyKey = c.req.header('idempotency-key') ?? '';
    if (!IDEMPOTENCY_KEY.test(idempotencyKey)) return problem(requestId,'invalid','idempotency_key_required');
    const input = createInput.safeParse(await readBody(c.req.raw));
    if (!input.success) return problem(requestId,'input','invalid_link');
    const {password, ...settings} = input.data;
    const {folderId=null,tagIds=[],usageLimit}=settings;
    let enrollment;
    if (password !== undefined) {
      const intentSecret = c.get('passwordIntentSecret');
      if (!intentSecret) return problem(requestId,'unavailable','password_protection_unavailable');
      if ((await principal(accessOwner,'links:password'))?.id !== actor.id) return problem(requestId,'forbidden','password_denied');
      enrollment = { password, intentSecret };
    }
    if (usageLimit && !c.get('strictLimitsEnabled')) return problem(requestId,'unavailable','usage_limits_unavailable');
    if ((folderId || tagIds.length || usageLimit || password !== undefined) && (await principal(accessOwner,'links:read'))?.id!==actor.id) {
      return problem(requestId,'forbidden','links_create_denied');
    }
    const destination = normalizeDestination(input.data.destinationUrl);
    const receipt = await core.create({actorId:actor.id,idempotencyKey:namespace+idempotencyKey,accessOwner,requestId},settings,enrollment);
    if (enrollment && !await db.prepare(`SELECT a.id FROM principals a WHERE ${principalFilter} AND a.id=?
      AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:read')
      AND EXISTS(SELECT 1 FROM principal_permissions WHERE principal_id=a.id AND permission='links:create')`)
      .bind(accessOwner.issuer,accessOwner.subject,accessOwner.expiresAtSeconds,'links:password',actor.id).first()) {
      return problem(requestId,'forbidden','password_denied');
    }
    if (!receipt.domainHostname) throw new Error('Admin creation receipt has no canonical domain');
    return linkResponse({id:receipt.id,slug:receipt.slug,hostname:receipt.domainHostname,destination_url:destination,
      status:receipt.status,revision:receipt.revision,created_at:receipt.updatedAt},201,{folderId,tagIds:[...tagIds].sort(),usageLimit,
        passwordProtected: password === undefined ? undefined : true},base);
}

function handleError(error:Error,c:Context<{Variables:ApiContext}>) {
    const requestId = c.get('requestId') ?? crypto.randomUUID();
    if (error instanceof RequestProblem) return problem(requestId,error.kind,error.code);
    if (error instanceof CoreError) {
      switch (error.code) {
        case 'auth-expired':return problem(requestId,'auth','access_required');
        case 'usage-changed':return problem(requestId,'conflict','usage_count_changed');
        case 'usage-exhausted':return problem(requestId,'conflict','confirm_exhausted');
        case 'password-restricted':return problem(requestId,'conflict','password_restricted');
        case 'usage-restricted':return problem(requestId,'conflict','usage_limit_restricted');
        case 'rules-restricted':return problem(requestId,'conflict','rules_restricted');
        case 'alias-limit':return problem(requestId,'conflict','alias_limit');
        case 'classification-in-use':return problem(requestId,'conflict','classification_in_use');
        case 'classification-taken':return problem(requestId,'conflict','classification_name_taken');
        case 'invalid-classification':return problem(requestId,'input','invalid_classification');
        case 'forbidden':
          if (/\/(folders|tags)\/[^/]+$/.test(c.req.path)) return problem(requestId,'forbidden','classification_denied');
          if (c.req.path.endsWith('/password')) return problem(requestId,'forbidden','password_denied');
          if (c.req.path.includes('/usage-limit')) return problem(requestId,'forbidden','usage_limit_denied');
          if (c.req.path.includes('/aliases')) return problem(requestId,'forbidden','alias_change_denied');
          if (c.req.path.endsWith('/folders')) return problem(requestId,'forbidden','folders_create_denied');
          if (c.req.method==='POST' && c.req.path.endsWith('/tags')) return problem(requestId,'forbidden','tags_create_denied');
          return problem(requestId,'forbidden',(c.req.method==='PATCH'||c.req.method==='PUT')?'links_update_denied':
          c.req.method==='DELETE'?'links_delete_denied':c.req.path.endsWith('/duplicate')?'links_create_denied':c.req.path.endsWith('/restore')?'links_restore_denied':'links_create_denied');
        case 'not-found':return problem(requestId,'missing','not_found');
        case 'stale':return problem(requestId,'stale','revision_mismatch');
        case 'not-editable':return problem(requestId,'conflict','link_deleted');
        case 'slug-taken':return problem(requestId,'conflict','slug_taken');
        case 'idempotency-conflict':return problem(requestId,'conflict','idempotency_conflict');
        case 'invalid-input':return problem(requestId,'input','invalid_link');
        case 'ineligible':return problem(requestId,'input','domain_unavailable');
        case 'slug-exhausted':return problem(requestId,'unavailable','slug_unavailable');
      }
    }
    return problem(requestId,'internal','unexpected_failure');
}

function registerReads(app:Hono<{Variables:ApiContext}>,db:AdminD1,base:string) {
  const principal = principalFor(db);
  for (const resource of ['folders','tags'] as const) {
    app.get(`${base}/${resource}`, async c => {
      const requestId=c.get('requestId'), owner=c.get('owner');
      const params=new URL(c.req.url).searchParams;
      const parsed=pageQuery.safeParse(Object.fromEntries(params));
      if (!parsed.success || params.size!==Object.keys(parsed.data).length) {
        return problem(requestId,'invalid','invalid_list_query');
      }
      const {cursor}=parsed.data;
      const limit=Number(parsed.data.limit ?? 50);
      const prefix=resource+'.';
      const after=cursor?.slice(prefix.length) ?? '';
      if (cursor && (!cursor.startsWith(prefix) || !linkId.safeParse(after).success)) {
        return problem(requestId,'invalid','invalid_cursor');
      }
      // Both SQL fragments are constants. Never interpolate a query or path parameter.
      const fields=resource==='folders' ? 'parent_id AS parentId,sort_order AS sortOrder' : 'color';
      const result=await db.prepare(`WITH admitted AS (SELECT a.id FROM principals a WHERE ${principalFilter}),
        page AS (SELECT id,name,${fields} FROM ${resource}
          WHERE id>? AND EXISTS(SELECT 1 FROM admitted) ORDER BY id LIMIT ?)
        SELECT page.* FROM admitted LEFT JOIN page ON 1=1 ORDER BY page.id`)
        .bind(owner.issuer,owner.subject,owner.expiresAtSeconds,'links:read',after,limit+1)
        .all<{id:string|null}>();
      if (!result.success) throw new Error('Classification read failed');
      if (!result.results.length) return problem(requestId,'forbidden','links_read_denied');
      const items=result.results[0]?.id===null ? [] : result.results.slice(0,limit);
      const nextCursor=result.results.length>limit ? prefix+items.at(-1)!.id : null;
      const schema=resource==='folders' ? folderPage : tagPage;
      return Response.json(schema.parse({items,nextCursor}),{headers:safeHeaders});
    });
  }
  app.get(`${base}/links`, async c => {
    const requestId=c.get('requestId'),owner=c.get('owner');
    const url=new URL(c.req.raw.url);
    const params:Record<string,string> = Object.create(null);
    for(const [key,value] of url.searchParams){
      if(Object.hasOwn(params,key))return problem(requestId,'invalid','invalid_list_query');
      params[key]=value;
    }
    const parsed=listInput.safeParse(params);
    if(!parsed.success)return problem(requestId,'invalid','invalid_list_query');
    const {q,status,domainId,cursor,favorite,sort='newest'}=parsed.data;
    const favoriteValue = favorite === undefined ? null : Number(favorite === 'true');
    const limit=Number(parsed.data.limit??50);
    // 0002 restricts normalized slugs to 64 ASCII letters, digits, '-' and '_'.
    // For impossible substrings SQLite can filter links before looking up URLs.
    const searchSlug = q !== undefined && /^[A-Za-z0-9_-]{1,64}$/.test(q);
    const filterValues = [q??null, status??null, domainId??null];
    // Preserve existing newest-first cursors. Only fixed SQL fragments are
    // selected here. The request never supplies an identifier or direction.
    if (sort!=='newest') filterValues.push('sort',sort);
    const timestamp=sort==='updated'?'updated_at':'created_at';
    const direction=sort==='oldest'?'ASC':'DESC';
    const after=sort==='oldest'?'>':'<';
    if (favorite !== undefined) filterValues.push(favorite);
    const {folderId,tagIds}=parsed.data;
    const tags=tagIds?.split(',').sort() ?? [];
    if (folderId || tags.length) filterValues.push('classification',folderId??null,...tags);
    const classification = [
      ...(folderId ? ['AND l.folder_id=?'] : []),
      ...tags.map(()=>'AND l.id IN (SELECT link_id FROM link_tags WHERE tag_id=?)'),
    ].join(' ');
    const fingerprint = await filterFingerprint(filterValues);
    const position:(number|string)[]=[];
    if(cursor!==undefined){
      const match=/^(0|[1-9][0-9]{0,14})\.([a-f0-9-]{36})\.([a-f0-9]{64})$/.exec(cursor);
      if(!match?.[2]||!linkId.safeParse(match[2]).success||match[3]!==fingerprint||!Number.isSafeInteger(Number(match[1]))) {
        return problem(requestId,'invalid','invalid_cursor');
      }
      position.push(Number(match[1]),match[2]);
    }
    // One guarded read: an authorized empty page is one sentinel row; a
    // missing current owner/permission is zero rows, never an empty success.
    // On SQLite, CROSS JOIN keeps the ordered links stream ahead of primary
    // URL lookups. Otherwise a small page sorts every reservation first.
    const result=await db.prepare(`WITH admitted AS(SELECT a.id FROM principals a WHERE ${principalFilter}),
      page AS (SELECT l.id,${assignmentFields},p.normalized_slug AS slug,d.hostname,l.destination_url,l.title,l.description,l.is_favorite,l.starts_at,l.expires_at,l.status,l.revision,l.created_at,l.${timestamp} AS sort_at
        FROM links l CROSS JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1 JOIN domains d ON d.id=p.domain_id
        WHERE EXISTS(SELECT 1 FROM admitted) AND ((? IS NULL AND l.status<>'deleted') OR l.status=?)
          AND (? IS NULL OR d.id=?) AND (? IS NULL OR l.is_favorite=?)
          ${classification}
          AND (? IS NULL OR instr(lower(l.title),lower(?))>0 OR
            ${searchSlug ? 'instr(p.normalized_slug,lower(?))>0 OR' : ''}
            instr(lower(l.destination_url),lower(?))>0 OR
            instr(lower(l.description),lower(?))>0 OR l.id IN (
              SELECT link_id FROM link_tags WHERE tag_id IN (SELECT id FROM tags WHERE instr(lower(name),lower(?))>0)))
          ${position.length?`AND (l.${timestamp},l.id) ${after} (?,?)`:''}
        ORDER BY l.${timestamp} ${direction},l.id ${direction} LIMIT ?)
      SELECT page.* FROM admitted LEFT JOIN page ON 1=1 ORDER BY page.sort_at ${direction},page.id ${direction}`)
      .bind(owner.issuer,owner.subject,owner.expiresAtSeconds,'links:read',status??null,status??null,domainId??null,domainId??null,
        favoriteValue,favoriteValue,...(folderId?[folderId]:[]),...tags,
        q??null,q??null,...(searchSlug?[q]:[]),q??null,q??null,q??null,...position,limit+1)
      .all<(ListRow & {sort_at:number})|{id:null}>();
    if(!result.success||!Array.isArray(result.results)||result.results.length>limit+1)throw new Error('Invalid list result');
    if(!result.results.length)return problem(requestId,'forbidden','links_read_denied');
    if(result.results.length===1&&result.results[0]?.id===null)return Response.json({items:[],nextCursor:null},{headers:safeHeaders});
    const authorizedRows=result.results.map(row=>{
      if(row.id===null||![0,1].includes(row.is_favorite)||!linkId.safeParse(row.id).success||!Number.isSafeInteger(row.created_at)||
        !Number.isSafeInteger(row.sort_at)||row.sort_at<0||row.sort_at>253402300799999||
        !Number.isSafeInteger(row.revision)||row.revision<1||typeof row.title!=='string'||
        (row.description!==null&&typeof row.description!=='string'))throw new Error('Invalid list row');
      return {...linkBody(row),...assignment(row),title:row.title,description:row.description,isFavorite:row.is_favorite===1,
        startsAt:row.starts_at===null?null:new Date(row.starts_at).toISOString(),
        expiresAt:row.expires_at===null?null:new Date(row.expires_at).toISOString(),etag:etag(row.id,row.revision)};
    });
    const page=authorizedRows.slice(0,limit);
    const last=result.results[limit-1];
    const nextCursor=result.results.length>limit&&last?.id!==null&&last!==undefined?`${last.sort_at}.${last.id}.${fingerprint}`:null;
    return Response.json({items:page,nextCursor},{headers:safeHeaders});
  });

  app.get(`${base}/links/:id`, async c => {
    const requestId = c.get('requestId');
    const owner = c.get('owner');
    if (!await principal(owner,'links:read')) return problem(requestId,'forbidden','links_read_denied');
    const id = linkId.safeParse(c.req.param('id'));
    if (!id.success) return problem(requestId,'missing','not_found');
    const row = await db.prepare(`SELECT l.id,${assignmentFields},p.normalized_slug AS slug,d.hostname,l.destination_url,l.status,l.revision,l.created_at
      FROM links l JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1 JOIN domains d ON d.id=p.domain_id
      WHERE l.id=? AND EXISTS (SELECT 1 FROM principals a WHERE ${principalFilter})`,
    ).bind(id.data,owner.issuer,owner.subject,owner.expiresAtSeconds,'links:read').first<LinkRow & AssignmentRow>();
    return row ? linkResponse(row,200,assignment(row)) : problem(requestId,'missing','not_found');
  });

  app.get(`${base}/links/:id/versions`, async c => {
    const requestId = c.get('requestId');
    const owner = c.get('owner');
    const id = c.req.param('id');
    if (!await principal(owner,'links:read')) return problem(requestId,'forbidden','links_read_denied');
    if (!linkId.safeParse(id).success) return problem(requestId,'missing','not_found');

    const query = new URL(c.req.url).searchParams;
    const limit = query.get('limit') ?? '50';
    const cursor = query.get('cursor');
    if ([...query.keys()].some(key => !['cursor','limit'].includes(key) || query.getAll(key).length !== 1)
        || !listInput.shape.limit.safeParse(limit).success) {
      return problem(requestId,'invalid','invalid_list_query');
    }
    const [target, before] = cursor?.split('.') ?? [];
    if (cursor !== null && (target !== id || !before || cursor !== id+'.'+before || !validVersion(before))) {
      return problem(requestId,'invalid','invalid_cursor');
    }
    // Keep snapshots out of the timeline query, even for the lookahead row.
    const result = await db.prepare(`WITH admitted AS (SELECT a.id FROM principals a WHERE ${principalFilter}),
      page AS (SELECT version, change_type, created_at, restored_from_version FROM link_versions
        WHERE link_id=? AND version<=? AND EXISTS(SELECT 1 FROM admitted)
        ORDER BY version DESC LIMIT ?)
      SELECT l.id, page.* FROM admitted LEFT JOIN links l ON l.id=?
        LEFT JOIN page ON 1=1 ORDER BY page.version DESC`)
      .bind(owner.issuer,owner.subject,owner.expiresAtSeconds,'links:read',id,
        before ? Number(before)-1 : Number.MAX_SAFE_INTEGER,Number(limit)+1,id)
      .all<VersionRow & {id:string|null}>();
    if (!result.success) throw new Error('History read failed');
    const first = result.results[0];
    if (!first) return problem(requestId,'forbidden','links_read_denied');
    if (!first.id) return problem(requestId,'missing','not_found');
    const items = first.version === null ? [] : result.results.slice(0,Number(limit)).map(versionBody);
    const nextCursor = result.results.length > Number(limit) ? id+'.'+items.at(-1)?.version : null;
    return Response.json({items,nextCursor},{headers:safeHeaders});
  });

  app.get(`${base}/links/:id/versions/:version`, async c => {
    const requestId = c.get('requestId');
    const owner = c.get('owner');
    const {id,version} = c.req.param();
    if (!await principal(owner,'links:read')) return problem(requestId,'forbidden','links_read_denied');
    if (!linkId.safeParse(id).success || !validVersion(version)) return problem(requestId,'missing','not_found');
    const row = await db.prepare(`SELECT v.version,v.change_type,v.created_at,v.restored_from_version,
        v.schema_version,v.snapshot_json FROM principals a LEFT JOIN link_versions v
        ON v.link_id=? AND v.version=? WHERE ${principalFilter}`)
      .bind(id,Number(version),owner.issuer,owner.subject,owner.expiresAtSeconds,'links:read')
      .first<VersionRow & {schema_version:number;snapshot_json:string}>();
    if (!row) return problem(requestId,'forbidden','links_read_denied');
    if (row.version === null) return problem(requestId,'missing','not_found');
    if (row.schema_version !== 1) return problem(requestId,'unavailable','unsupported_snapshot');
    // Strip all unrecognized fields. Never return raw stored JSON to the client.
    const snapshot = storedSnapshot.parse(JSON.parse(row.snapshot_json));
    return Response.json({...versionBody(row),snapshot},{headers:safeHeaders});
  });
}

export function createInternalAdminApi(config: AdminConfig, db: AdminD1, secret: string, getKey?: JWTVerifyGetKey, analytics?: AnalyticsD1) {
  const app = new Hono<{Variables:ApiContext}>();
  app.use('/internal/api/*',async (c,next)=>{
    const requestId = crypto.randomUUID();
    c.set('requestId',requestId);
    if (!validAccessConfig(config) || !/^[0-9a-f]{64}$/.test(secret)) {
      return problem(requestId,'unavailable','access_not_configured');
    }
    const request = c.req.raw;
    const url = new URL(request.url);
    const filterable = request.method === 'GET' &&
      /^\/internal\/api\/(?:domains|folders|tags|links(?:\/[a-f0-9-]{36}\/(?:versions|aliases))?)$/.test(url.pathname);
    if (url.origin !== config.origin || (url.search && !filterable && !analyticsGet(request) && !healthGet(request) && !webhookGet(request))) return problem(requestId,'missing','not_found');
    const assertion = webAssertion(request,config.origin);
    if (!assertion) return problem(requestId,'forbidden','web_session_required');
    const owner = await verifyOwnerAssertion(assertion,config,getKey ?? accessKeys(config.issuer));
    if (!owner || !accessOwnerCurrent(owner)) return problem(requestId,'auth','access_required');
    if (request.method !== 'GET' && !await validToken(secret,assertion,request.headers.get('x-csrf-token'))) {
      return problem(requestId,'forbidden','csrf_required');
    }
    c.set('owner',owner);
    c.set('strictLimitsEnabled',config.strictLimitsEnabled === true);
    c.set('passwordIntentSecret',passwordKey(config));
    await next();
    if (!accessOwnerCurrent(owner)) {
      c.res=undefined;
      c.res=problem(requestId,'auth','access_required');
    }
  });
  app.get('/internal/api/csrf',async c=>{
    const token = await issueToken(secret,c.req.header('cf-access-jwt-assertion')!,c.get('owner').expiresAtSeconds);
    return Response.json({token},{headers:safeHeaders});
  });
  registerPasswordRoutes(app,db,'/internal/api',aliasHelpers);
  registerUsageRoutes(app,db,'/internal/api',aliasHelpers,config.strictLimitsEnabled === true);
  registerLinks(app,db,'/internal/api',config.rulesEnabled===true);
  registerAnalytics(app,db,'/internal/api',analytics,{problem,safeHeaders,principalFilter});
  registerMcpApprovals(app,db,config.mcpApprovals,{problem,safeHeaders,hasEmptyBody});
  registerHealth(app,db,'/internal/api',config,{problem,safeHeaders,principalFilter,filterFingerprint});
  registerWebhooks(app,db,'/internal/api',config.webhooks,{...aliasHelpers,filterFingerprint});
  app.onError(handleError);
  app.notFound(c=>problem(c.get('requestId') ?? crypto.randomUUID(),'missing','not_found'));
  return app;
}

export function createExternalAdminApi(config: AdminConfig, db: AdminD1, getVerificationKey?: JWTVerifyGetKey, analytics?: AnalyticsD1) {
  const app = new Hono<{Variables:ApiContext}>();
  app.use(`${API}/*`, async (c,next) => {
    const requestId = crypto.randomUUID();
    c.set('requestId',requestId);
    if (!validAccessConfig(config)) return problem(requestId,'unavailable','access_not_configured');
    const request = c.req.raw;
    if (new URL(request.url).origin !== config.origin) return problem(requestId,'missing','not_found');
    const admission = externalAssertion(request, config.origin);
    if ('error' in admission) {
      return problem(requestId, admission.error === 'external_client_only' ? 'forbidden' : 'auth', admission.error);
    }
    let owner: AccessOwner | null;
    try {
      owner = await verifyOwnerAssertion(admission.assertion,config,getVerificationKey ?? accessKeys(config.issuer));
    } catch { return problem(requestId,'unavailable','access_verification_unavailable'); }
    if (!owner||!accessOwnerCurrent(owner)) return problem(requestId,'auth','access_required');
    c.set('owner',owner);
    c.set('strictLimitsEnabled',config.strictLimitsEnabled === true);
    c.set('passwordIntentSecret',passwordKey(config));
    await next();
    // No settings or mutation receipt leaves the Worker after the verified
    // assertion's exact expiry, including asynchronous body/DB reads.
    if(!accessOwnerCurrent(owner)){
      // Hono merges existing response headers on replacement by default.
      // Discard the prior response completely, including resource ETag/Location.
      c.res=undefined;
      c.res=problem(requestId,'auth','access_required');
    }
  });

  registerPasswordRoutes(app,db,API,aliasHelpers);
  registerUsageRoutes(app,db,API,aliasHelpers,config.strictLimitsEnabled === true);
  registerLinks(app,db,API,config.rulesEnabled===true);
  registerAnalytics(app,db,API,analytics,{problem,safeHeaders,principalFilter});
  registerHealth(app,db,API,config,{problem,safeHeaders,principalFilter,filterFingerprint});
  registerWebhooks(app,db,API,config.webhooks,{...aliasHelpers,filterFingerprint});
  app.onError(handleError);
  app.notFound(c => problem(c.get('requestId') ?? crypto.randomUUID(),'missing','not_found'));
  return app;
}

/** Native Provider resource. Only the separate named RPC entrypoint calls
 * this function; the public Admin fetch handler never delegates here.
 * Reuse the exact existing link handlers, with a closed RPC command set. */
export async function invokeNativeApi(env:McpAdminEnv,input:unknown):Promise<Response> {
  const requestId=crypto.randomUUID();
  const config=mcpAccess({...env,MCP_ENABLED:'true'}),db=env.CORE_DB;
  const parsed=nativeInvocation.safeParse(input);
  if(env.MCP_AUTH_MODE!=='oauth-provider'||env.NATIVE_ENABLED!=='true'||!config||!db||!env.MCP_GRANTS?.validateNative) {
    return problem(requestId,'unavailable','access_not_configured');
  }
  if(!parsed.success) return problem(requestId,'invalid','invalid_request');
  const command=parsed.data,write=command.operation==='create';
  const validate=async():Promise<AccessOwner|null>=>{
    const checked=providerProof.safeParse(await env.MCP_GRANTS!.validateNative!(command.oauthToken));
    if(!checked.success) return null;
    const {issuer,subject,resource,expiresAtSeconds,scopes}=checked.data;
    if(issuer!==config.issuer||subject!==config.ownerSubject||resource!==config.origin+'/api/v1'||
      !scopes.includes('native:read')||scopes.some(s=>!['native:read','native:create','offline_access'].includes(s))||
      (write&&!scopes.includes('native:create'))) return null;
    const owner={issuer,subject,expiresAtSeconds};
    return accessOwnerCurrent(owner)?owner:null;
  };
  try {
    if(write&&env.NATIVE_CREATE_ENABLED!=='true')return problem(requestId,'forbidden','links_create_denied');
    const owner=await validate();
    if(!owner)return problem(requestId,'auth','access_required');
    if(!await principalFor(db)(owner,'links:read'))return problem(requestId,'forbidden','links_read_denied');
    const app=new Hono<{Variables:ApiContext}>();
    app.use(`${API}/*`,async(c,next)=>{
      c.set('owner',owner);c.set('requestId',requestId);
      await next();
    });
    // No additional mutation routes. RPC schema limits reads to session,
    // list and detail; all other registered read handlers are unreachable.
    registerReads(app,db,API);
    app.get(API+'/session',()=>Response.json({ok:true},{headers:safeHeaders}));
    app.post(API+'/links',c=>createLink(c,db,new CoreLinks(db),API,'native-v1/'));
    app.onError(handleError);
    app.notFound(()=>problem(requestId,'missing','not_found'));
    const path=command.operation==='session'?API+'/session':command.operation==='get'?API+'/links/'+command.id:
      API+'/links'+(command.operation==='list'&&command.query?'?'+command.query:'');
    const request=new Request(config.origin+path,command.operation==='create'?{
      method:'POST',headers:{'content-type':'application/json','idempotency-key':command.idempotencyKey},
      body:JSON.stringify(command.body),
    }:{method:'GET'});
    const result=await app.fetch(request);
    // No business result leaves this boundary after grant revocation, expiry
    // or loss of the applicable live DB permissions.
    const finalOwner=await validate();
    if(!finalOwner)return problem(requestId,'auth','access_required');
    if(!await principalFor(db)(finalOwner,'links:read')||(write&&!await principalFor(db)(finalOwner,'links:create'))) {
      return problem(requestId,'forbidden','permission_missing');
    }
    return result;
  } catch {return problem(requestId,'unavailable','access_verification_unavailable');}
}

function registerLinks(app:Hono<{Variables:ApiContext}>,db:AdminD1,base:string,rulesEnabled:boolean) {
  const core = new CoreLinks(db);
  const principal = principalFor(db);

  registerAliasRoutes(app,db,base,core,aliasHelpers);
  registerRules(app,db,base,core,aliasHelpers,rulesEnabled);
  registerReads(app,db,base);
  app.post(`${base}/links`,c=>createLink(c,db,core,base));

  for (const resource of ['folders', 'tags'] as const) {
    const detail=`${base}/${resource}/:id`;
    app.get(detail,async c=>{
      const owner=c.get('owner'), requestId=c.get('requestId');
      const actor=await principal(owner,'links:read');
      if (!actor) return problem(requestId,'forbidden','links_read_denied');
      if (new URL(c.req.url).search) return problem(requestId,'invalid','unexpected_query');
      const id=linkId.safeParse(c.req.param('id'));
      if (!id.success) return problem(requestId,'missing','not_found');
      const result=await core.getClassification({actorId:actor.id,accessOwner:owner},resource,id.data);
      return Response.json((resource==='folders'?folder:tag).parse(result.item),
        {headers:{...safeHeaders,ETag:result.etag}});
    });
    app.on(['PATCH','DELETE'],detail,async c=>{
      const accessOwner=c.get('owner'), requestId=c.get('requestId');
      const deleting=c.req.method==='DELETE';
      const action=deleting?'delete':'update';
      const actor=await principal(accessOwner,`${resource}:${action}`);
      if (!actor || (await principal(accessOwner,'links:read'))?.id!==actor.id) {
        return problem(requestId,'forbidden',`${resource}_${action}_denied`);
      }
      if (new URL(c.req.url).search || (deleting && !(await hasEmptyBody(c.req.raw)))) {
        return problem(requestId,'invalid','unexpected_body_or_query');
      }
      const id=linkId.safeParse(c.req.param('id'));
      if (!id.success) return problem(requestId,'missing','not_found');
      const match=c.req.header('if-match');
      if (match===undefined) return problem(requestId,'precondition','if_match_required');
      if (!/^"sl-class-[a-f0-9]{64}"$/.test(match)) return problem(requestId,'stale','revision_mismatch');
      const idempotencyKey=c.req.header('idempotency-key') ?? '';
      if (!IDEMPOTENCY_KEY.test(idempotencyKey)) return problem(requestId,'invalid','idempotency_key_required');
      const scope={actorId:actor.id,accessOwner,requestId,idempotencyKey};
      const body=deleting?undefined:await readBody(c.req.raw);
      const parsed=resource==='folders'?updateFolderInput.safeParse(body):updateTagInput.safeParse(body);
      if (!deleting && !parsed.success) return problem(requestId,'input','invalid_classification');
      const receipt=await core.changeClassification(scope,id.data,match,
        {resource,patch:deleting?null:parsed.data!});
      return Response.json(classificationReceipt.parse(receipt),{headers:safeHeaders});
    });

    app.post(`${base}/${resource}`, async c => {
      const requestId = c.get('requestId');
      const accessOwner = c.get('owner');
      const actor = await principal(accessOwner, `${resource}:create`);
      if (!actor || (await principal(accessOwner, 'links:read'))?.id !== actor.id) {
        return problem(requestId, 'forbidden', `${resource}_create_denied`);
      }
      if (new URL(c.req.url).search) return problem(requestId, 'invalid', 'unexpected_query');
      const idempotencyKey = c.req.header('idempotency-key') ?? '';
      if (!IDEMPOTENCY_KEY.test(idempotencyKey)) return problem(requestId, 'invalid', 'idempotency_key_required');
      const schema = resource === 'folders' ? createFolderInput : createTagInput;
      const input = schema.safeParse(await readBody(c.req.raw));
      if (!input.success) return problem(requestId, 'input', 'invalid_classification');
      const scope = {actorId:actor.id, accessOwner, requestId, idempotencyKey};
      const receipt = await core.createClassification(scope, {resource, ...input.data});
      const response = resource === 'folders' ? folder : tag;
      return Response.json(response.parse(receipt), {status:201, headers:safeHeaders});
    });
  }

  // A mutation receipt points to an immutable version, not the possibly
  // changed current row. Both operation and independent read authority must
  // still belong to this exact actor before returning the stored settings.
  const mutationResponse=async(requestId:string,owner:AccessOwner,actorId:string,
    action:'links:update'|'links:delete'|'links:restore',changeType:'edit'|'delete'|'restore',
    receipt:Awaited<ReturnType<CoreLinks['edit']>>)=>{
    const row=await db.prepare(`SELECT v.snapshot_json,l.created_at FROM link_versions v JOIN links l ON l.id=v.link_id
      WHERE v.link_id=? AND v.version=? AND v.change_type=? AND EXISTS(SELECT 1 FROM principals a WHERE ${principalFilter} AND a.id=?
        AND EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read'))`)
      .bind(receipt.id,receipt.revision,changeType,owner.issuer,owner.subject,owner.expiresAtSeconds,action,actorId)
      .first<{snapshot_json:string;created_at:number}>();
    if(!row)return problem(requestId,'forbidden',`links_${action.split(':')[1]}_denied`);
    const snapshot=storedSnapshot.safeParse(JSON.parse(row.snapshot_json));
    if(!snapshot.success||!receipt.domainHostname||snapshot.data.status!==receipt.status||snapshot.data.domainId!==receipt.domainId||
        snapshot.data.slug!==receipt.slug)throw new Error('Invalid mutation receipt');
    return linkResponse({id:receipt.id,slug:receipt.slug,hostname:receipt.domainHostname,destination_url:snapshot.data.destinationUrl,
      status:receipt.status,revision:receipt.revision,created_at:row.created_at},200,{folderId:snapshot.data.folderId,tagIds:snapshot.data.tagIds,title:snapshot.data.title,description:snapshot.data.description,isFavorite:snapshot.data.isFavorite,startsAt:snapshot.data.startsAt,expiresAt:snapshot.data.expiresAt});
  };

  const updateLink=async (c:Context<{Variables:ApiContext}>,tagsOnly:boolean)=>{
    if (tagsOnly && new URL(c.req.url).search) {
      return problem(c.get('requestId'),'invalid','unexpected_query');
    }
    const requestId=c.get('requestId'),owner=c.get('owner');
    const actor=await principal(owner,'links:update');
    // An edit returns the original configuration receipt. Update permission
    // cannot be used to read previously protected settings without read grant.
    if(!actor||(await principal(owner,'links:read'))?.id!==actor.id)return problem(requestId,'forbidden','links_update_denied');
    const id=linkId.safeParse(c.req.param('id'));
    if(!id.success)return problem(requestId,'missing','not_found');
    const match=c.req.header('if-match');
    if(match===undefined)return problem(requestId,'precondition','if_match_required');
    const revision=parseRevision(match,id.data);
    if(revision===null)return problem(requestId,'stale','revision_mismatch');
    const idempotencyKey=c.req.header('idempotency-key')??'';
    if(!IDEMPOTENCY_KEY.test(idempotencyKey))return problem(requestId,'invalid','idempotency_key_required');
    const scope={actorId:actor.id,idempotencyKey,accessOwner:owner,requestId};
    const body=await readBody(c.req.raw);
    if (tagsOnly) {
      const input=replaceTagsInput.safeParse(body);
      if(!input.success)return problem(requestId,'input','invalid_link');
      const receipt=await core.replaceTags(scope,id.data,revision,input.data.tagIds);
      return mutationResponse(requestId,owner,actor.id,'links:update','edit',receipt);
    }
    const input=updateInput.safeParse(body);
    if(!input.success)return problem(requestId,'input','invalid_link');
    const receipt=await core.edit(scope,id.data,revision,input.data);
    return mutationResponse(requestId,owner,actor.id,'links:update','edit',receipt);
  };
  app.patch(`${base}/links/:id`,c=>updateLink(c,false));
  app.put(`${base}/links/:id/tags`,c=>updateLink(c,true));

  const transition=async(request:Request,requestId:string,owner:AccessOwner,rawId:string,op:'delete'|'restore'|'duplicate',version?:string)=>{
    const action=op==='delete'?'links:delete':op==='duplicate'?'links:create':'links:restore';
    const actor=await principal(owner,action);
    if(!actor||(await principal(owner,'links:read'))?.id!==actor.id)return problem(requestId,'forbidden',`links_${op}_denied`);
    const id=linkId.safeParse(rawId);
    if(!id.success)return problem(requestId,'missing','not_found');
    const match=request.headers.get('if-match');
    if(match===null)return problem(requestId,'precondition','if_match_required');
    const revision=parseRevision(match,id.data);
    if(revision===null)return problem(requestId,'stale','revision_mismatch');
    const idempotencyKey=request.headers.get('idempotency-key')??'';
    if(!IDEMPOTENCY_KEY.test(idempotencyKey))return problem(requestId,'invalid','idempotency_key_required');
    if(new URL(request.url).search || !(await hasEmptyBody(request)))return problem(requestId,'invalid','unexpected_body_or_query');
    const scope={actorId:actor.id,idempotencyKey,accessOwner:owner,requestId};
    if (op==='duplicate') {
      const receipt=await core.duplicate(scope,id.data,revision);
      const row=await db.prepare(`SELECT v.snapshot_json FROM link_versions v WHERE v.link_id=? AND v.version=1
        AND EXISTS(SELECT 1 FROM principals a WHERE ${principalFilter} AND a.id=?
        AND EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read'))`)
        .bind(receipt.id,owner.issuer,owner.subject,owner.expiresAtSeconds,action,actor.id).first<{snapshot_json:string}>();
      if (!row) return problem(requestId,'forbidden','links_create_denied');
      const snapshot=storedSnapshot.parse(JSON.parse(row.snapshot_json));
      if (!receipt.domainHostname || snapshot.slug!==receipt.slug || snapshot.domainId!==receipt.domainId) throw Error();
      return linkResponse({id:receipt.id,slug:receipt.slug,hostname:receipt.domainHostname,
        destination_url:snapshot.destinationUrl,status:receipt.status,revision:1,created_at:receipt.updatedAt},201,undefined,base);
    }
    if (version!==undefined && !validVersion(version)) return problem(requestId,'missing','not_found');
    const receipt=version===undefined ? await core.adminTransition(scope,op,id.data,revision)
      : await core.edit(scope,id.data,revision,{},Number(version),rulesEnabled);
    return mutationResponse(requestId,owner,actor.id,op==='delete'?'links:delete':'links:restore',op,receipt);
  };
  app.post(`${base}/links/:id/duplicate`,c=>transition(c.req.raw,c.get('requestId'),c.get('owner'),c.req.param('id'),'duplicate'));
  app.post(`${base}/links/:id/versions/:version/restore`,c=>transition(c.req.raw,c.get('requestId'),c.get('owner'),
    c.req.param('id'),'restore',c.req.param('version')));
  app.delete(`${base}/links/:id`,c=>transition(c.req.raw,c.get('requestId'),c.get('owner'),c.req.param('id'),'delete'));
  app.post(`${base}/links/:id/restore`,c=>transition(c.req.raw,c.get('requestId'),c.get('owner'),c.req.param('id'),'restore'));
}

type WorkerEnv = AdminAudiences & McpSettings & {
  STAGING_IDENTITY_CHECK_ENABLED?: string;
  PASSWORD_PROTECTION_ENABLED?: string; PASSWORD_INTENT_SECRET?: string;
  REDIRECT_RULES_ENABLED?: string; STRICT_LIMITS_ENABLED?: string;
  ANALYTICS_API_ENABLED?: string; ANALYTICS_DB?: AnalyticsD1;
  WEB_CSRF_SECRET?:string; CORE_DB?: AdminD1; ADMIN_API_ENABLED?: string; ADMIN_ORIGIN?: string;
  ACCESS_ISSUER?: string; ACCESS_OWNER_SUBJECT?: string };
type WorkerContext = { access?: { aud?: string } };

const stagingOrigin = 'https://link-dev.shoug.org';
const webCheck = '/internal/api/identity-check';
const externalCheck = API + '/identity-check';
export const stagingDocument = '/identity-check';

// This endpoint establishes only the preconfigured owner's identity. It never
// issues credentials, grants permissions, registers an owner or enters the DB router.
async function identityCheck(request: Request, url: URL, env: WorkerEnv, ctx?: WorkerContext) {
  const empty = (status: number) => new Response(null, { status, headers: safeHeaders });
  const host = request.headers.get('host');
  if (env.STAGING_IDENTITY_CHECK_ENABLED !== 'true' || env.ADMIN_API_ENABLED !== 'false' ||
      env.WEB_API_ENABLED !== 'false' || env.ADMIN_ORIGIN !== stagingOrigin ||
      request.method !== 'GET' || url.href !== stagingOrigin + url.pathname ||
      (host !== null && host.toLowerCase() !== url.hostname)) return empty(404);
  const { ACCESS_ISSUER: issuer, ACCESS_OWNER_SUBJECT: ownerSubject,
    ACCESS_AUDIENCE: externalAudience, WEB_ACCESS_AUDIENCE: webAudience } = env;
  if (!issuer || !ownerSubject || !externalAudience || !webAudience || !separateAudiences(env)) {
    return empty(503);
  }
  const externalConfig = { origin: stagingOrigin, issuer, ownerSubject, audience: externalAudience };
  const webConfig = { ...externalConfig, audience: webAudience };
  if (!validAccessConfig(externalConfig) || !validAccessConfig(webConfig)) return empty(503);
  const document = url.pathname === stagingDocument;
  const config = url.pathname === externalCheck ? externalConfig : webConfig;
  if (ctx?.access?.aud !== config.audience) return empty(401);
  // A top-level navigation cannot set the Web API's custom header. Keep this
  // static receipt separate from the API checks and never return any claims.
  if (document && (request.headers.get('sec-fetch-mode') !== 'navigate' ||
      request.headers.get('sec-fetch-dest') !== 'document' ||
      (request.headers.has('origin') && request.headers.get('origin') !== stagingOrigin))) return empty(403);
  const admission = document ? {assertion:matchingWebCookie(request)}
    : url.pathname === webCheck ? {assertion:webAssertion(request, stagingOrigin)} : externalAssertion(request, stagingOrigin);
  if ('error' in admission || !admission.assertion) return empty(401);
  try {
    const owner = await verifyOwnerAssertion(admission.assertion, config, accessKeys(issuer));
    if (!owner || !accessOwnerCurrent(owner)) return empty(401);
    if (!document) return empty(204);
    return new Response('Stagingの本人確認が完了しました。管理機能はまだ無効です。', {
      headers:{...safeHeaders, 'Content-Type':'text/plain; charset=utf-8',
        'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'; base-uri 'none'"},
    });
  } catch {
    return empty(503);
  }
}

export default {
  fetch(request: Request, env: WorkerEnv, ctx?: WorkerContext): Response | Promise<Response> {
    const url = new URL(request.url);
    if ([webCheck, externalCheck, stagingDocument].includes(url.pathname)) return identityCheck(request, url, env, ctx);
    const analytics=env.ANALYTICS_API_ENABLED==='true' ? env.ANALYTICS_DB : undefined;
    if (url.pathname.startsWith('/internal/api/')) {
      if (env.WEB_API_ENABLED !== 'true' || !env.CORE_DB || !env.ADMIN_ORIGIN || !env.ACCESS_ISSUER ||
          !env.ACCESS_OWNER_SUBJECT || !env.WEB_CSRF_SECRET || !env.WEB_ACCESS_AUDIENCE ||
          !separateAudiences(env)) {
        return problem(crypto.randomUUID(),'unavailable','access_not_configured');
      }
      if (ctx?.access?.aud !== env.WEB_ACCESS_AUDIENCE) return problem(crypto.randomUUID(),'auth','access_required');
      const approvalConfig=env.MCP_AUTH_MODE==='oauth-provider'&&env.MCP_APPROVALS_ENABLED==='true'?mcpAccess(env):null;
      return createInternalAdminApi({origin:env.ADMIN_ORIGIN,issuer:env.ACCESS_ISSUER,audience:env.WEB_ACCESS_AUDIENCE,
        passwordProtectionEnabled:env.PASSWORD_PROTECTION_ENABLED==='true',passwordIntentSecret:env.PASSWORD_INTENT_SECRET,
        ownerSubject:env.ACCESS_OWNER_SUBJECT,rulesEnabled:env.REDIRECT_RULES_ENABLED==='true',strictLimitsEnabled:env.STRICT_LIMITS_ENABLED==='true',
        ...(approvalConfig?{mcpApprovals:{adminOrigin:env.ADMIN_ORIGIN,resource:approvalConfig.origin+'/mcp',managementResource:mcpManagementResource(env)??undefined}}:{})},env.CORE_DB,env.WEB_CSRF_SECRET,undefined,analytics).fetch(request);
    }
    if (env.ADMIN_API_ENABLED !== 'true' || !env.CORE_DB || !env.ADMIN_ORIGIN || !env.ACCESS_ISSUER ||
      !env.ACCESS_AUDIENCE || !env.ACCESS_OWNER_SUBJECT || !separateAudiences(env)) {
      return problem(crypto.randomUUID(),'unavailable','access_not_configured');
    }
    // This is the platform's per-invocation admission result, not a header or a JWT claim.
    // Missing context (including Service Binding and Static Assets router paths) does not fall back.
    if (ctx?.access?.aud !== env.ACCESS_AUDIENCE) {
      return problem(crypto.randomUUID(),'auth','access_required');
    }
    return createExternalAdminApi({origin:env.ADMIN_ORIGIN,issuer:env.ACCESS_ISSUER,audience:env.ACCESS_AUDIENCE,
      passwordProtectionEnabled:env.PASSWORD_PROTECTION_ENABLED==='true',passwordIntentSecret:env.PASSWORD_INTENT_SECRET,
      ownerSubject:env.ACCESS_OWNER_SUBJECT,rulesEnabled:env.REDIRECT_RULES_ENABLED==='true',strictLimitsEnabled:env.STRICT_LIMITS_ENABLED==='true'},env.CORE_DB,undefined,analytics).fetch(request);
  },
};
