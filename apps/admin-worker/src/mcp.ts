import {accessKeys,verifyOwnerAssertion} from '@shoug-link/access';
import {accessOwnerCurrent,type AccessOwner} from '@shoug-link/access/owner';
import {mcpAccess,mcpManagementResource,type McpSettings} from '@shoug-link/access/mcp';
import {allowedTool,isApprovalTool,isMetadataTool,invocation,providerConsent,providerInvocation,providerProof,parseCommand,toolOutputs,type McpGrantValidator,type Command,type Failure,type McpReply} from '@shoug-link/admin-contract/mcp';
import {isAnalyticsTool,type AnalyticsCommand} from '@shoug-link/admin-contract/mcp-analytics';
import {primaryUrlForLookup} from '@shoug-link/admin-contract/links';
import {filterFingerprint,parsePagePosition,pagePosition,type Position} from './page-cursor.js';
import {evaluateRules,savedRules} from '@shoug-link/admin-contract/rules';
import {CoreError,CoreLinks,uuidV7} from '@shoug-link/core-db';
import {RULES_JSON} from '@shoug-link/core-db/rules';
import type {JWTVerifyGetKey} from 'jose';
import type {AdminD1} from './index.js';
import {executeMcpAnalytics} from './mcp-analytics.js';
import {changePermission,getMcpSettings,listMcpTrash,pendingStatus,proposeLinkChange,type ApprovalConfig} from './mcp-approvals.js';
import {executeMcpApprovalPreview} from './mcp-approval-preview.js';
import type {AnalyticsD1} from '@shoug-link/analytics-db';

export interface McpAdminEnv extends McpSettings {
  CORE_DB?:AdminD1;
  REDIRECT_RULES_ENABLED?:string;
  MCP_GRANTS?:McpGrantValidator;
  ANALYTICS_DB?:AnalyticsD1;
  ANALYTICS_API_ENABLED?:string;
}

type Actor={id:string;permitted:number};
type PublicRow={id:string;hostname:string;slug:string;title:string;status:string;
  revision:number;created_at:number;is_favorite:number};
type Creation=Extract<Command,{tool:'create_short_link'}>['args'];
const fail=(reason:Failure['reason']):Failure=>({ok:false,reason});
const verified=`a.type='owner' AND a.enabled=1 AND a.external_issuer=? AND a.external_subject=?
  AND CAST(strftime('%s','now') AS INTEGER)<?`;
const granted='EXISTS (SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission=?)';
const liveRead="EXISTS (SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission='links:read')";
const visible=`FROM links l JOIN public_urls p ON p.link_id=l.id AND p.is_primary=1
  JOIN domains d ON d.id=p.domain_id
  WHERE l.status IN ('active','paused') AND l.deleted_at IS NULL AND p.enabled=1 AND p.deleted_at IS NULL
    AND d.status='active' AND d.verified_at IS NOT NULL`;
const publicFields=`l.id,d.hostname,p.normalized_slug AS slug,l.title,l.status,l.revision,l.created_at,l.is_favorite`;
const summary=(r:PublicRow)=>({
  id:r.id,slug:r.slug,shortUrl:'https://'+r.hostname+'/'+r.slug,
  title:r.title.replace(/[\u0000-\u001f\u007f]/g,' '),revision:r.revision,status:r.status,
  isFavorite:r.is_favorite===1,createdAt:new Date(r.created_at).toISOString(),
});
function reason(error:unknown):Failure {
  if (error instanceof CoreError) {
    switch (error.code) {
      case 'auth-expired':
      case 'forbidden':return fail('denied');
      case 'slug-taken':
      case 'idempotency-conflict':return fail('conflict');
      case 'invalid-input':return fail('invalid');
      case 'not-found':return fail('missing');
    }
  }
  return fail('unavailable');
}

async function createOne(db:AdminD1,owner:AccessOwner,actorId:string,requestId:string,input:Creation) {
  const {idempotencyKey,...settings}=input;
  try {
    // The same per-item key works for an entire batch or a retry of just
    // the uncertain rows. '/' is outside the public HTTP key alphabet.
    const result=await new CoreLinks(db).create({
      actorId,accessOwner:owner,requestId,idempotencyKey:'mcp-v1/'+idempotencyKey,
    },settings);
    if (!result.domainHostname) return fail('unavailable');
    return toolOutputs.create_short_link.parse({ok:true,link:{
      id:result.id,slug:result.slug,shortUrl:'https://'+result.domainHostname+'/'+result.slug,
    }});
  } catch (error) {return reason(error);}
}

// This is a closed set of operations. No request URL, HTTP headers, SQL,
// authorization hints, actor ID or generic Admin API methods come from MCP.
async function execute(db:AdminD1,owner:AccessOwner,actorId:string,requestId:string,command:Command,config:ApprovalConfig,env:McpAdminEnv):Promise<McpReply> {
  if(isAnalyticsTool(command.tool))return executeMcpAnalytics(db,env.ANALYTICS_API_ENABLED==='true'?env.ANALYTICS_DB:undefined,owner,actorId,command as AnalyticsCommand);
  const guard=`EXISTS(SELECT 1 FROM principals a WHERE a.id=? AND ${verified} AND ${granted})`;
  const proof=[actorId,owner.issuer,owner.subject,owner.expiresAtSeconds,'links:read'];
  const limit='limit' in command.args?command.args.limit??10:10;
  async function page<T>(sql:string,values:(string|number)[],map:(row:T)=>unknown,toPosition:(row:T)=>Position,fingerprint:string) {
    const result=await db.prepare(sql).bind(...values,limit+1).all<T>();
    if (!result.success || result.results.length>limit+1) return fail('unavailable');
    const rows=result.results.slice(0,limit);
    const more=result.results.length>limit;
    return {ok:true as const,data:{items:rows.map(map),more,...(more?{nextCursor:pagePosition(toPosition(rows.at(-1)!),fingerprint)}:{})}};
  }
  switch (command.tool) {
    case 'search_links':
    case 'list_recent_links':{
      const query=command.tool==='search_links'?command.args.query.trim():'';
      const exact=primaryUrlForLookup(query);
      const {folderId,favorite,status,cursor}=command.args;
      const tags=[...(command.args.tagIds??[])].sort();
      const fingerprint=await filterFingerprint(['mcp',command.tool,query,folderId===undefined?'all':folderId,favorite??null,status??null,tags]);
      const position=parsePagePosition(cursor,fingerprint);if(position===null)return fail('invalid');
      const classification=[
        ...(folderId===null?['AND l.folder_id IS NULL']:folderId?['AND l.folder_id=?']:[]),
        ...tags.map(()=>'AND l.id IN (SELECT link_id FROM link_tags WHERE tag_id=?)'),
      ].join(' ');
      // Search only titles, public slugs and exact canonical short URLs.
      // Do not search the raw destination or private notes as the Web can.
      const search=exact?'AND p.normalized_slug=? AND d.hostname=?':query?'AND (instr(lower(l.title),lower(?))>0 OR instr(p.normalized_slug,lower(?))>0)':'';
      const searchValues=exact?[exact.slug,new URL(exact.shortUrl).hostname]:query?[query,query]:[];
      return page<PublicRow>(`SELECT ${publicFields} ${visible} AND ${guard}
        ${search} ${classification}
        ${favorite===undefined?'':'AND l.is_favorite=?'} ${status===undefined?'':'AND l.status=?'}
        ${position?'AND (l.created_at,l.id)<(?,?)':''}
        ORDER BY l.created_at DESC,l.id DESC LIMIT ?`,[...proof,...searchValues,...(folderId?[folderId]:[]),...tags,
          ...(favorite===undefined?[]:[Number(favorite)]),...(status===undefined?[]:[status]),...(position?[position.value,position.id]:[])],summary,
          row=>({value:row.created_at,id:row.id}),fingerprint);
    }
    case 'get_link':
    case 'generate_qr_code':{
      const row=await db.prepare(`SELECT ${publicFields} ${visible} AND l.id=? AND ${guard}`)
        .bind(command.args.id,...proof).first<PublicRow>();
      if (!row) return fail('missing');
      const {id,slug,shortUrl}=summary(row);
      return {ok:true,data:command.tool==='get_link'?summary(row):{id,slug,shortUrl}};
    }
    case 'list_folders':
    case 'list_tags':{
      const folders=command.tool==='list_folders';
      const table=folders?'folders':'tags';
      const query=command.args.query?.trim()??'';
      const parentId=command.tool==='list_folders'?command.args.parentId:undefined;
      const fingerprint=await filterFingerprint(['mcp',command.tool,query,parentId===undefined?'all':parentId]);
      const position=parsePagePosition(command.args.cursor,fingerprint);
      if(position===null||position&&position.value!==0)return fail('invalid');
      // The Web also uses keyset continuation. Preserve the alphabetical
      // MCP sort without exposing the normalized name in a cursor.
      const conditions=`${query?'AND instr(lower(name),lower(?))>0':''} ${parentId===null?'AND parent_id IS NULL':parentId?'AND parent_id=?':''}`;
      const filters=[...(query?[query]:[]),...(parentId?[parentId]:[])];
      const anchor=position?await db.prepare(`SELECT normalized_name FROM ${table} WHERE id=? AND ${guard} ${conditions}`)
        .bind(position.id,...proof,...filters).first<{normalized_name:string}>():null;
      if(position&&!anchor)return fail('invalid');
      return page<{id:string;name:string;parent_id?:string|null}>(`SELECT id,name${folders?',parent_id':''} FROM ${table} WHERE ${guard}
        ${conditions} ${position?'AND (normalized_name,id)>(?,?)':''} ORDER BY normalized_name,id LIMIT ?`,
        [...proof,...filters,...(position&&anchor?[anchor.normalized_name,position.id]:[])],
        row=>({id:row.id,name:row.name,...(folders?{parentId:row.parent_id??null}:{})}),row=>({value:0,id:row.id}),fingerprint);
    }
    case 'get_link_history':{
      const {id,cursor}=command.args;
      const fingerprint=await filterFingerprint(['mcp',command.tool,id]);
      const position=parsePagePosition(cursor,fingerprint);
      if(position===null||position&&(position.id!==id||position.value<1))return fail('invalid');
      const rows=await page<{version:number;change_type:string;created_at:number;restored_from_version:number|null}>(
        `SELECT v.version,v.change_type,v.created_at,v.restored_from_version
          FROM link_versions v WHERE v.link_id=? AND ${guard}
          AND EXISTS(SELECT 1 ${visible} AND l.id=v.link_id) ${position?'AND v.version<?':''}
          ORDER BY v.version DESC LIMIT ?`,[id,...proof,...(position?[position.value]:[])],r=>({
          version:r.version,changeType:r.change_type,createdAt:new Date(r.created_at).toISOString(),
          restoredFromVersion:r.restored_from_version,
        }),row=>({value:row.version,id}),fingerprint);
      return rows.ok && !rows.data.items.length?fail('missing'):rows;
    }
    case 'evaluate_redirect_rules':{
      const row=await db.prepare(`SELECT l.revision,l.destination_url,${RULES_JSON} AS rules
        ${visible} AND l.id=? AND ${guard}`).bind(command.args.id,...proof)
        .first<{rules:string;destination_url:string;revision:number}>();
      if (!row) return fail('missing');
      const rules=savedRules.parse(JSON.parse(row.rules));
      const index=evaluateRules(rules,command.args.context);
      const url=new URL(index===null?row.destination_url:rules[index]!.destinationUrl);
      return {ok:true,data:{index,revision:row.revision,hostname:url.hostname}};
    }
    case 'create_short_link':{
      const receipt=await createOne(db,owner,actorId,requestId,command.args);
      return receipt.ok?{ok:true,data:receipt}:receipt;
    }
    case 'create_short_links':{
      const items=[];
      for (const item of command.args.items) {
        const row=await createOne(db,owner,actorId,requestId,item);
        if (!row.ok && row.reason==='denied') return row;
        items.push(row);
      }
      return {ok:true,data:{items}};
    }
    case 'update_link_metadata':{
      const {id,revision,idempotencyKey,patch}=command.args;
      // The closed metadata schema has been parsed independently here.
      // Give Core its own namespaced key and retain its normal CAS/permissions,
      // idempotent receipt and atomic history/audit/outbox transaction.
      const core=new CoreLinks(db);
      try{
        const result=await core.edit({actorId,accessOwner:owner,requestId,idempotencyKey:'mcp-metadata/'+idempotencyKey},id,revision,patch);
        if(!result.domainHostname||result.revision!==revision+1)return fail('unavailable');
        return {ok:true,data:toolOutputs.update_link_metadata.parse({id:result.id,slug:result.slug,
          shortUrl:'https://'+result.domainHostname+'/'+result.slug,revision:result.revision,status:result.status})};
      }catch(error){
        if(error instanceof CoreError){
          if(['stale','not-editable','ineligible'].includes(error.code))return fail('conflict');
          if(error.code==='invalid-classification')return fail('invalid');
        }
        return reason(error);
      }
    }
    case 'get_link_settings':return getMcpSettings(db,owner,actorId,command.args.id);
    case 'list_trash':return listMcpTrash(db,owner,actorId,command.args);
    case 'propose_link_change':return proposeLinkChange(db,owner,actorId,config,command.args);
    case 'get_pending_action':return pendingStatus(db,owner,actorId,config,command.args.actionId);
    case 'get_pending_action_preview':return executeMcpApprovalPreview(db,owner,actorId,config,command.args.actionId);
    default:return fail('invalid');
  }
}

/** Require the same live DB owner and applicable permissions before minting
 * a new grant. The authorization UI supplies the original Access assertion,
 * not an unverified caller ID. This is a private RPC method only. */
export async function checkMcpConsent(env:McpAdminEnv,input:unknown,getKey?:JWTVerifyGetKey):Promise<boolean> {
  const config=mcpAccess({...env,MCP_ENABLED:'true'}),db=env.CORE_DB,parsed=providerConsent.safeParse(input);
  if (!config||!db||env.MCP_AUTH_MODE!=='oauth-provider'||!env.MCP_GRANTS||!parsed.success) return false;
  const native=parsed.data.resource===config.origin+'/api/v1';
  if(!native&&parsed.data.resource!==config.origin+'/mcp'&&parsed.data.resource!==mcpManagementResource(env))return false;
  const readScope=native?'native:read':'mcp:read',writeScope=native?'native:create':'mcp:create';
  const scopeList=native?[readScope,writeScope,'offline_access']:[readScope,writeScope,'mcp:propose','mcp:metadata','mcp:analytics','offline_access'];
  if((native?env.NATIVE_ENABLED:env.MCP_ENABLED)!=='true'||
      !parsed.data.scopes.includes(readScope)||
      !parsed.data.scopes.every(s=>scopeList.includes(s))) return false;
  const write=parsed.data.scopes.includes(writeScope),propose=parsed.data.scopes.includes('mcp:propose'),metadata=parsed.data.scopes.includes('mcp:metadata'),analytics=parsed.data.scopes.includes('mcp:analytics');
  if (write&&(native?env.NATIVE_CREATE_ENABLED:env.MCP_CREATE_ENABLED)!=='true') return false;
  if(propose&&(native||env.MCP_APPROVALS_ENABLED!=='true'))return false;
  if(metadata&&(native||env.MCP_METADATA_ENABLED!=='true'))return false;
  if(analytics&&(native||env.MCP_ANALYTICS_ENABLED!=='true'||env.ANALYTICS_API_ENABLED!=='true'||!env.ANALYTICS_DB))return false;
  try {
    const owner=await verifyOwnerAssertion(parsed.data.assertion,config,getKey??accessKeys(config.issuer));
    if (!owner||!accessOwnerCurrent(owner)) return false;
    const row=await db.prepare(`SELECT a.id FROM principals a WHERE ${verified} AND ${granted} AND (?=0 OR ${granted})
      AND (?=0 OR EXISTS(SELECT 1 FROM principal_permissions g WHERE g.principal_id=a.id AND g.permission IN ('links:update','links:delete','links:restore')))
      AND (?=0 OR ${granted}) AND (?=0 OR ${granted})`)
      .bind(owner.issuer,owner.subject,owner.expiresAtSeconds,'links:read',write?1:0,'links:create',propose?1:0,metadata?1:0,'links:update',analytics?1:0,'analytics:read').first<{id:string}>();
    return !!row?.id&&accessOwnerCurrent(owner);
  } catch {return false;}
}

/** Called by the named WorkerEntrypoint only. A test can inject local verification keys, never identity. */
export async function invokeMcp(env:McpAdminEnv,input:unknown,getKey?:JWTVerifyGetKey):Promise<McpReply> {
  const config=mcpAccess(env),db=env.CORE_DB;
  if (!config || !db) return fail('unavailable');
  const provider=env.MCP_AUTH_MODE==='oauth-provider';
  if (!provider && env.MCP_AUTH_MODE!==undefined) return fail('unavailable');
  const parsed=provider?providerInvocation.safeParse(input):invocation.safeParse(input);
  if (!parsed.success) return fail('invalid');
  const {tool,args}=parsed.data;
  try {
    const command=parseCommand(tool,args);
    if (!command) return fail('invalid');
    const write=command.tool==='create_short_link'||command.tool==='create_short_links';
    const approvals=isApprovalTool(command.tool),metadata=isMetadataTool(command.tool),analytics=isAnalyticsTool(command.tool);
    if((approvals||analytics||metadata)&&!provider)return fail('denied');
    const permission=metadata?'links:update':analytics?'analytics:read':command.tool==='propose_link_change'?changePermission(command.args.change.kind):write?'links:create':'links:read';
    const needsRead=(analytics&&command.tool!=='get_analytics_overview')||command.tool==='propose_link_change'||metadata;
    // Provider credentials are accepted only in the explicit provider mode.
    // Independently consult the private validator, never caller-supplied claims.
    const validate=async():Promise<{owner:AccessOwner;resource:string}|null>=>{
      if ('oauthToken' in parsed.data) {
        if (!env.MCP_GRANTS) return null;
        const raw=await env.MCP_GRANTS.validate(parsed.data.oauthToken);
        const answer=providerProof.safeParse(raw);
        if (!answer.success) return null;
        const {issuer,subject,resource,expiresAtSeconds,scopes}=answer.data;
        if (issuer!==config.issuer||subject!==config.ownerSubject||(resource!==config.origin+'/mcp'&&resource!==mcpManagementResource(env))||
            !scopes.includes('mcp:read')||scopes.some(s=>!['mcp:read','mcp:create','mcp:propose','mcp:metadata','mcp:analytics','offline_access'].includes(s))||
            (write&&!scopes.includes('mcp:create'))||(approvals&&!scopes.includes('mcp:propose'))||(metadata&&!scopes.includes('mcp:metadata'))||(analytics&&!scopes.includes('mcp:analytics'))) return null;
        const candidate={issuer,subject,expiresAtSeconds};
        return accessOwnerCurrent(candidate)?{owner:candidate,resource}:null;
      }
      const owner=await verifyOwnerAssertion(parsed.data.assertion,config,getKey??accessKeys(config.issuer));
      return owner?{owner,resource:config.origin+'/mcp'}:null;
    };
    const admitted=await validate();
    if(!admitted||!accessOwnerCurrent(admitted.owner))return fail('denied');
    const {owner,resource}=admitted;
    const proof=[owner.issuer,owner.subject,owner.expiresAtSeconds];
    const actor=await db.prepare(`SELECT a.id,(${granted} AND (?=0 OR ${liveRead})) AS permitted FROM principals a WHERE ${verified}`)
      .bind(permission,needsRead?1:0,...proof).first<Actor>();
    if (!actor?.id) return fail('denied');
    const requestId=crypto.randomUUID();
    let result:McpReply=fail('denied');
    if (actor.permitted===1 && allowedTool(command.tool,env) &&
        (command.tool!=='evaluate_redirect_rules'||env.REDIRECT_RULES_ENABLED==='true')) {
      try {
        result=await execute(db,owner,actor.id,requestId,command,{adminOrigin:env.ADMIN_ORIGIN!,resource},env);
        if (result.ok) result={ok:true,data:toolOutputs[command.tool].parse(result.data)};
      } catch (error) {result=reason(error);}
    }
    // Preview and status expose one operation's receipt only while its
    // specific permission is still live, even across the final log fence.
    const releasePermission=result.ok&&command.tool==='get_pending_action_preview'
      ?changePermission(toolOutputs.get_pending_action_preview.parse(result.data).receipt.kind)
      :result.ok&&command.tool==='get_pending_action'
        ?changePermission(toolOutputs.get_pending_action.parse(result.data).kind):permission;
    const releaseNeedsRead=needsRead||command.tool==='get_pending_action'||command.tool==='get_pending_action_preview';
    const partial=result.ok && command.tool==='create_short_links' &&
      toolOutputs.create_short_links.parse(result.data).items.some(row=>!row.ok);
    const status=result.ok?(partial?'partial':'success'):result.reason;
    // No assertions, tokens, arguments, URLs or account labels in the log.
    // The final statement also gates release of the result on a live grant.
    const rows=await db.batch([db.prepare(`INSERT INTO mcp_operation_logs(id,actor_id,tool_name,result,request_id,created_at)
      SELECT ?,a.id,?,?,?,? FROM principals a WHERE a.id=? AND ${verified} AND (?='denied' OR (${granted} AND (?=0 OR ${liveRead})))`)
      .bind(uuidV7(Date.now()),command.tool,status,requestId,Date.now(),actor.id,...proof,status,releasePermission,releaseNeedsRead?1:0)]);
    if (!rows[0]?.success || rows[0].meta.changes!==1 || !accessOwnerCurrent(owner)) return fail('denied');
    // Logout/revocation during the operation must not release a result.
    if(provider){const latest=await validate();if(!latest||latest.resource!==resource||latest.owner.subject!==owner.subject||latest.owner.issuer!==owner.issuer)return fail('denied');}
    return result;
  } catch {return fail('unavailable');}
}
