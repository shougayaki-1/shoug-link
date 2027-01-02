import {Hono,type Context} from 'hono';
import {CoreError,CoreLinks,normalizeDestination,uuidV7,accessOwnerCurrent,type AccessOwner} from '@shoug-link/core-db';
import {pendingChange,approvalReceipt,approvalDetails,approvalSettings,mcpSettings,trashPage,type ProposalInput,type PendingChange,type ApprovalReceipt,type ApprovalDetails} from '@shoug-link/admin-contract/mcp-approval';
import {filterFingerprint,parsePagePosition,pagePosition} from './page-cursor.js';
import {primaryUrlForLookup,linkId} from '@shoug-link/admin-contract/links';
import type {McpReply} from '@shoug-link/admin-contract/mcp';
import type {AdminD1,ApiContext} from './index.js';

export type ApprovalConfig={adminOrigin:string;resource:string;managementResource?:string};
const clock="CAST(strftime('%s','now') AS INTEGER)";
const guard=`a.id=? AND a.type='owner' AND a.enabled=1 AND a.external_issuer=? AND a.external_subject=? AND ${clock}<?
 AND EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read')`;
const specific=`EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission=?)`;
const bind=(o:AccessOwner,a:string)=>[a,o.issuer,o.subject,o.expiresAtSeconds];
const fail=(reason:'invalid'|'conflict'|'denied'|'missing'|'unavailable'):McpReply=>({ok:false,reason});
const msDate=(v:number|null)=>v===null?null:new Date(v).toISOString();
const clean=(s:string)=>s.replace(/[\u0000-\u001f\u007f]/g,' ');
export function changePermission(kind:PendingChange['kind']) {
  return kind==='trash'?'links:delete':kind==='restore'?'links:restore':'links:update';
}
function exactChange(raw:PendingChange):PendingChange {
  if(raw.kind!=='edit')return raw;
  const p={...raw.patch};
  if(p.destinationUrl!==undefined)p.destinationUrl=normalizeDestination(p.destinationUrl);
  if(p.title!==undefined)p.title=p.title.trim();
  if(p.tagIds!==undefined)p.tagIds=[...p.tagIds].sort();
  return pendingChange.parse({kind:'edit',patch:p});
}
async function digest(input:unknown) {
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(input)));
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
}
type PendingRow={id:string;actor_id:string;kind:PendingChange['kind'];link_id:string;expected_revision:number;status:ApprovalReceipt['status'];expires_at:number;
  applied_revision:number|null;payload_json:string|null;intent_hash:string;latest_revision:number};
const rowFields='p.id,p.actor_id,p.kind,p.link_id,p.expected_revision,p.status,p.expires_at,p.applied_revision,p.payload_json,p.intent_hash,l.revision AS latest_revision';
function receipt(row:PendingRow,config:ApprovalConfig):ApprovalReceipt {
  const status=row.status==='pending'?(row.expires_at<=Math.floor(Date.now()/1000)?'expired':row.latest_revision!==row.expected_revision?'stale':'pending'):row.status;
  return approvalReceipt.parse({actionId:row.id,linkId:row.link_id,expectedRevision:row.expected_revision,kind:row.kind,
    status,expiresAt:new Date(row.expires_at*1000).toISOString(),appliedRevision:row.applied_revision,
    approvalUrl:config.adminOrigin+'/approvals/'+row.id});
}
async function findPending(db:AdminD1,o:AccessOwner,resource:string,id:string,actorId?:string) {
  // The approval creator's current principal must still be the same owner.
  return db.prepare(`SELECT ${rowFields} FROM pending_actions p JOIN links l ON l.id=p.link_id JOIN principals a ON a.id=p.actor_id
    WHERE p.id=? AND p.resource=? AND p.issuer=? AND p.subject=? AND a.external_issuer=? AND a.external_subject=?
    AND a.type='owner' AND a.enabled=1 AND ${clock}<? AND (? IS NULL OR a.id=?)
    AND EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read')`)
    .bind(id,resource,o.issuer,o.subject,o.issuer,o.subject,o.expiresAtSeconds,actorId??null,actorId??null).first<PendingRow>();
}
async function withPermission(db:AdminD1,o:AccessOwner,actorId:string,kind:PendingChange['kind']) {
  return !!await db.prepare(`SELECT a.id FROM principals a WHERE ${guard} AND ${specific}`)
    .bind(...bind(o,actorId),changePermission(kind)).first();
}
async function terminalize(db:AdminD1,o:AccessOwner,config:ApprovalConfig,row:PendingRow,status:'rejected'|'stale'|'expired') {
  // A rejection/expiry/stale receipt never changes a link. The same live owner
  // and permission gate applies, and a concurrent approval may win only once.
  const result=await db.batch([db.prepare(`UPDATE pending_actions SET status=?,payload_json=NULL,resolved_at=${clock}
    WHERE id=? AND actor_id=? AND issuer=? AND subject=? AND resource=? AND status='pending'
      AND EXISTS(SELECT 1 FROM principals a WHERE ${guard} AND ${specific})
      AND (?='expired' AND expires_at<=${clock} OR ?='stale' AND EXISTS(SELECT 1 FROM links l WHERE l.id=link_id AND l.revision<>expected_revision)
        OR ?='rejected' AND expires_at>${clock})`).bind(status,row.id,row.actor_id,o.issuer,o.subject,config.resource,
    ...bind(o,row.actor_id),changePermission(row.kind),status,status,status)]);
  if(!result[0]?.success)throw new Error('pending state unavailable');
}
export async function proposeLinkChange(db:AdminD1,o:AccessOwner,actorId:string,config:ApprovalConfig,input:ProposalInput):Promise<McpReply> {
  try {
    const change=exactChange(input.change),permission=changePermission(change.kind),payload=JSON.stringify(change);
    const hash=await digest([input.id,input.revision,change]);
    if(!accessOwnerCurrent(o)||!await withPermission(db,o,actorId,change.kind))return fail('denied');
    const previous=async()=>db.prepare(`SELECT ${rowFields} FROM pending_actions p JOIN links l ON l.id=p.link_id
      WHERE p.actor_id=? AND p.issuer=? AND p.subject=? AND p.resource=? AND p.intent_key=?
      AND EXISTS(SELECT 1 FROM principals a WHERE ${guard} AND ${specific})`)
      .bind(actorId,o.issuer,o.subject,config.resource,input.idempotencyKey,...bind(o,actorId),permission).first<PendingRow>();
    const pre=await previous();
    if(pre){return pre.intent_hash===hash?{ok:true,data:receipt(pre,config)}:fail('conflict');}
    const now=Math.floor(Date.now()/1000),actionId=uuidV7(Date.now());
    const written=await db.batch([
      // Discard expired pending payloads for this owner/environment only.
      db.prepare(`UPDATE pending_actions SET status='expired',payload_json=NULL,resolved_at=${clock}
        WHERE actor_id=? AND issuer=? AND subject=? AND resource=? AND status='pending' AND expires_at<=${clock}
        AND EXISTS(SELECT 1 FROM principals a WHERE ${guard} AND ${specific})`)
        .bind(actorId,o.issuer,o.subject,config.resource,...bind(o,actorId),permission),
      db.prepare(`INSERT INTO pending_actions(id,actor_id,issuer,subject,resource,link_id,expected_revision,kind,intent_key,intent_hash,payload_json,status,created_at,expires_at)
        SELECT ?,?,?,?,?,l.id,l.revision,?,?,?,?,'pending',?,? FROM links l JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1
        WHERE l.id=? AND l.revision=? AND ((?='restore' AND l.status='deleted' AND p.enabled=0 AND p.deleted_at=l.deleted_at AND l.deleted_at IS NOT NULL)
          OR (?<>'restore' AND l.status IN ('active','paused') AND p.enabled=1 AND p.deleted_at IS NULL AND l.deleted_at IS NULL))
        AND EXISTS(SELECT 1 FROM principals a WHERE ${guard} AND ${specific})
        ON CONFLICT(actor_id,resource,intent_key) DO NOTHING`).bind(actionId,actorId,o.issuer,o.subject,config.resource,
          change.kind,input.idempotencyKey,hash,payload,now,now+600,input.id,input.revision,change.kind,change.kind,
          ...bind(o,actorId),permission),
    ]);
    if(!written.every(x=>x.success))return fail('unavailable');
    const saved=await previous();
    if(!saved)return fail(await withPermission(db,o,actorId,change.kind)?'conflict':'denied');
    if(saved.intent_hash!==hash||!accessOwnerCurrent(o))return fail('conflict');
    return {ok:true,data:receipt(saved,config)};
  }catch(error){return fail(error instanceof CoreError&&error.code==='invalid-input'?'invalid':'unavailable');}
}
export async function pendingStatus(db:AdminD1,o:AccessOwner,actorId:string,config:ApprovalConfig,id:string):Promise<McpReply> {
  const row=await findPending(db,o,config.resource,id,actorId);
  return row&&accessOwnerCurrent(o)&&await withPermission(db,o,actorId,row.kind)?{ok:true,data:receipt(row,config)}:fail('missing');
}

type SettingRow={id:string;slug:string;hostname:string;title:string;revision:number;status:'active'|'paused'|'deleted';destination_url:string;
  folder_id:string|null;tag_ids:string;starts_at:number|null;expires_at:number|null;is_favorite:number;deleted_from_status:'active'|'paused'|null};
const settingsFields=`l.id,p.normalized_slug AS slug,d.hostname,l.title,l.revision,l.status,l.destination_url,l.folder_id,l.starts_at,l.expires_at,l.is_favorite,l.deleted_from_status,
  (SELECT json_group_array(tag_id) FROM (SELECT tag_id FROM link_tags WHERE link_id=l.id ORDER BY tag_id)) AS tag_ids`;
const settingsFrom='FROM links l JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1 JOIN domains d ON d.id=p.domain_id';
export async function getMcpSettings(db:AdminD1,o:AccessOwner,actorId:string,id:string):Promise<McpReply> {
  const row=await db.prepare(`SELECT ${settingsFields} ${settingsFrom} WHERE l.id=? AND EXISTS(SELECT 1 FROM principals a WHERE ${guard})`)
    .bind(id,...bind(o,actorId)).first<SettingRow>();
  if(!row||!accessOwnerCurrent(o))return fail('missing');
  return {ok:true,data:mcpSettings.parse({id:row.id,slug:row.slug,shortUrl:'https://'+row.hostname+'/'+row.slug,title:clean(row.title),revision:row.revision,status:row.status,
    folderId:row.folder_id,tagIds:JSON.parse(row.tag_ids),startsAt:msDate(row.starts_at),expiresAt:msDate(row.expires_at),isFavorite:row.is_favorite===1,
    destinationHostname:new URL(row.destination_url).hostname})};
}
export async function listMcpTrash(db:AdminD1,o:AccessOwner,actorId:string,args:{limit?:number;query?:string;cursor?:string}):Promise<McpReply> {
  const limit=args.limit??10,query=args.query?.trim()??'';
  const fingerprint=await filterFingerprint(['mcp','list_trash',query]);
  const position=parsePagePosition(args.cursor,fingerprint);if(position===null)return fail('invalid');
  const exact=primaryUrlForLookup(query);
  const search=exact?'AND p.normalized_slug=? AND d.hostname=?':query?'AND (instr(lower(l.title),lower(?))>0 OR instr(p.normalized_slug,lower(?))>0)':'';
  const searchValues=exact?[exact.slug,new URL(exact.shortUrl).hostname]:query?[query,query]:[];
  const result=await db.prepare(`SELECT l.id,p.normalized_slug AS slug,d.hostname,l.title,l.revision,l.deleted_at,l.deleted_from_status ${settingsFrom}
    WHERE l.status='deleted' AND p.enabled=0 AND p.deleted_at=l.deleted_at AND l.deleted_at IS NOT NULL
    AND EXISTS(SELECT 1 FROM principals a WHERE ${guard}) ${search} ${position?'AND (l.deleted_at,l.id)<(?,?)':''}
    ORDER BY l.deleted_at DESC,l.id DESC LIMIT ?`)
    .bind(...bind(o,actorId),...searchValues,...(position?[position.value,position.id]:[]),limit+1)
    .all<{id:string;slug:string;hostname:string;title:string;revision:number;deleted_at:number;deleted_from_status:'active'|'paused'}>();
  if(!result.success||result.results.length>limit+1||!accessOwnerCurrent(o))return fail('unavailable');
  const rows=result.results.slice(0,limit),more=result.results.length>limit,last=rows.at(-1);
  return {ok:true,data:trashPage.parse({items:rows.map(r=>({id:r.id,slug:r.slug,shortUrl:'https://'+r.hostname+'/'+r.slug,
    title:clean(r.title),revision:r.revision,status:'deleted',deletedAt:new Date(r.deleted_at).toISOString(),priorStatus:r.deleted_from_status})),more,
    ...(more&&last?{nextCursor:pagePosition({value:last.deleted_at,id:last.id},fingerprint)}:{})})};
}

async function details(db:AdminD1,o:AccessOwner,config:ApprovalConfig,row:PendingRow):Promise<ApprovalDetails> {
  const r=receipt(row,config);
  if(r.status!=='pending')return approvalDetails.parse({receipt:r,shortUrl:null,before:null,after:null});
  if(!await withPermission(db,o,row.actor_id,row.kind))throw new CoreError('forbidden');
  const raw=await db.prepare(`SELECT ${settingsFields} ${settingsFrom} WHERE l.id=? AND l.revision=? AND EXISTS(SELECT 1 FROM principals a WHERE ${guard} AND ${specific})`)
    .bind(row.link_id,row.expected_revision,...bind(o,row.actor_id),changePermission(row.kind)).first<SettingRow>();
  if(!raw||!row.payload_json||!accessOwnerCurrent(o))throw new CoreError('stale');
  const change=pendingChange.parse(JSON.parse(row.payload_json));
  const names=async(folderId:string|null,ids:string[])=>{
    const folder=folderId?await db.prepare(`SELECT id,name FROM folders WHERE id=? AND EXISTS(SELECT 1 FROM principals a WHERE ${guard} AND ${specific})`)
      .bind(folderId,...bind(o,row.actor_id),changePermission(row.kind)).first<{id:string;name:string}>():null;
    const tags=await db.prepare(`SELECT id,name FROM tags WHERE id IN (SELECT value FROM json_each(?)) AND EXISTS(SELECT 1 FROM principals a WHERE ${guard} AND ${specific}) ORDER BY id`)
      .bind(JSON.stringify(ids),...bind(o,row.actor_id),changePermission(row.kind)).all<{id:string;name:string}>();
    if(folderId&&!folder||!tags.success||tags.results.length!==ids.length)throw new CoreError('invalid-classification');
    return {folder:folder?{...folder,name:clean(folder.name)}:null,tags:tags.results.map(t=>({...t,name:clean(t.name)}))};
  };
  const ids:string[]=JSON.parse(raw.tag_ids);
  const before=approvalSettings.parse({title:raw.title,destinationUrl:raw.destination_url,status:raw.status,
    ...await names(raw.folder_id,ids),startsAt:msDate(raw.starts_at),expiresAt:msDate(raw.expires_at),isFavorite:raw.is_favorite===1});
  let after={...before};
  if(change.kind==='edit'){
    const patch=change.patch;
    after={...after,...(patch.title!==undefined?{title:patch.title}:{}),...(patch.destinationUrl!==undefined?{destinationUrl:patch.destinationUrl}:{}),
      ...(patch.startsAt!==undefined?{startsAt:patch.startsAt}:{}),...(patch.expiresAt!==undefined?{expiresAt:patch.expiresAt}:{}),
      ...(patch.isFavorite!==undefined?{isFavorite:patch.isFavorite}:{}),
      ...await names(patch.folderId===undefined?raw.folder_id:patch.folderId,patch.tagIds??ids)};
  }else if(change.kind==='status')after.status=change.status;
  else if(change.kind==='trash')after.status='deleted';
  else {if(!raw.deleted_from_status)throw new CoreError('invalid-input');after.status=raw.deleted_from_status;}
  if(!accessOwnerCurrent(o)||!await withPermission(db,o,row.actor_id,row.kind))throw new CoreError('forbidden');
  const latest=await findPending(db,o,config.resource,row.id,row.actor_id);
  if(!latest||receipt(latest,config).status!=='pending')throw new CoreError('stale');
  return approvalDetails.parse({receipt:r,shortUrl:'https://'+raw.hostname+'/'+raw.slug,before,after});
}

// Private projection input for the MCP Apps preview. Raw settings never leave
// the Admin boundary: the preview module derives its bounded display fields.
export async function readMcpApprovalDetails(db:AdminD1,o:AccessOwner,actorId:string,config:ApprovalConfig,id:string):Promise<ApprovalDetails>{
  const row=await findPending(db,o,config.resource,id,actorId);
  if(!row)throw new CoreError('not-found');
  if(!accessOwnerCurrent(o)||!await withPermission(db,o,actorId,row.kind))throw new CoreError('forbidden');
  const result=await details(db,o,config,row);
  if(!accessOwnerCurrent(o)||!await withPermission(db,o,actorId,row.kind))throw new CoreError('forbidden');
  return result;
}

type Helpers={problem:(id:string,kind:'missing'|'invalid'|'forbidden'|'stale'|'input'|'unavailable'|'conflict',code:string)=>Response; safeHeaders:HeadersInit;hasEmptyBody:(r:Request)=>Promise<boolean>};
export function registerMcpApprovals(app:Hono<{Variables:ApiContext}>,db:AdminD1,config:ApprovalConfig|undefined,h:Helpers) {
  if(!config)return;
  const handle=async(c:Context<{Variables:ApiContext}>,decision?:'approve'|'reject')=>{
    const o=c.get('owner'),requestId=c.get('requestId'),id=linkId.safeParse(c.req.param('id'));
    if(!id.success)return h.problem(requestId,'missing','approval_not_found');
    // Only the two server-configured resources are eligible. Bind the
    // subsequent Web single-use execution to the exact saved resource.
    const base=await findPending(db,o,config.resource,id.data);
    const resource=base?config.resource:config.managementResource;
    const row=base??(resource?await findPending(db,o,resource,id.data):null);
    const selected=resource?{adminOrigin:config.adminOrigin,resource}:config;
    if(!row)return h.problem(requestId,'missing','approval_not_found');
    if(!accessOwnerCurrent(o)||!await withPermission(db,o,row.actor_id,row.kind))return h.problem(requestId,'forbidden','approval_permission_denied');
    const respond=(x:unknown)=>Response.json(x,{headers:h.safeHeaders});
    try{
      const r=receipt(row,selected);
      if(!decision)return respond(await details(db,o,selected,row));
      if(!await h.hasEmptyBody(c.req.raw))return h.problem(requestId,'invalid','unexpected_body');
      if(r.status==='expired'||r.status==='stale'){await terminalize(db,o,selected,row,r.status);}
      else if(r.status!=='pending')return respond(r);
      else if(decision==='reject'){await terminalize(db,o,selected,row,'rejected');}
      else {
        if(!row.payload_json)throw new Error('pending payload missing');
        const change=pendingChange.parse(JSON.parse(row.payload_json));
        const scope={actorId:row.actor_id,accessOwner:o,requestId,idempotencyKey:'mcp-approval/'+row.id,
          approval:{id:row.id,resource:selected.resource,payload:row.payload_json}};
        const core=new CoreLinks(db);
        if(change.kind==='edit')await core.edit(scope,row.link_id,row.expected_revision,change.patch);
        else if(change.kind==='status')await core.edit(scope,row.link_id,row.expected_revision,{status:change.status});
        else await core.adminTransition(scope,change.kind==='trash'?'delete':'restore',row.link_id,row.expected_revision);
      }
      const latest=await findPending(db,o,selected.resource,row.id,row.actor_id);
      if(!latest||!accessOwnerCurrent(o)||!await withPermission(db,o,row.actor_id,row.kind))return h.problem(requestId,'forbidden','approval_permission_denied');
      return respond(receipt(latest,selected));
    }catch(error){
      // A response may be lost after a committed batch; read the immutable
      // terminal receipt without repeating an action or inventing success.
      const latest=await findPending(db,o,selected.resource,row.id,row.actor_id).catch(()=>null);
      if(latest&&accessOwnerCurrent(o)&&await withPermission(db,o,row.actor_id,row.kind)){
        const r=receipt(latest,selected);
        if(decision&&r.status!=='pending')return respond(r);
      }
      if(error instanceof CoreError){
        if(error.code==='forbidden'||error.code==='auth-expired')return h.problem(requestId,'forbidden','approval_permission_denied');
        if(error.code==='stale')return h.problem(requestId,'stale','approval_stale');
        if(error.code==='invalid-input'||error.code==='invalid-classification')return h.problem(requestId,'input','approval_invalid');
        if(error.code==='ineligible'||error.code==='not-editable')return h.problem(requestId,'conflict','approval_ineligible');
      }
      return h.problem(requestId,'unavailable','approval_unavailable');
    }
  };
  app.get('/internal/api/approvals/:id',c=>handle(c));
  app.post('/internal/api/approvals/:id/approve',c=>handle(c,'approve'));
  app.post('/internal/api/approvals/:id/reject',c=>handle(c,'reject'));
}
