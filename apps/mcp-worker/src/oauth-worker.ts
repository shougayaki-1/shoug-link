import { WorkerEntrypoint } from 'cloudflare:workers';
import {OAuthAuthorizationServer,OAuthResourceServer,OAuthError,type AuthRequest,type ConsentDescription,type ValidatedAccessToken} from '@cloudflare/workers-oauth-provider';
import {accessKeys,verifyOwnerAssertion,type AccessConfig} from '@shoug-link/access';
import {accessOwnerCurrent} from '@shoug-link/access/owner';
import {mcpAccess} from '@shoug-link/access/mcp';
import {providerProof,providerToken,type ProviderProof} from '@shoug-link/admin-contract/mcp';
import {serveAuthorized,type McpEnv} from './index.js';

export interface OAuthEnv extends McpEnv {
  OAUTH_KV?:KVNamespace;
}
type OwnerProps={issuer:string;subject:string};
type AccessCtx=ExecutionContext&{access?:{aud?:string}};
const scopeRead='mcp:read',scopeCreate='mcp:create';
const headers={
  'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
const deny=(status:number)=>new Response(null,{status,headers});
const esc=(v:string)=>v.replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const current=(n:number)=>Number.isSafeInteger(n)&&n>Math.floor(Date.now()/1000);
function configFor(env:OAuthEnv) {
  return env.MCP_AUTH_MODE==='oauth-provider' && env.OAUTH_KV && env.MCP_ADMIN?.checkConsent ? mcpAccess(env):null;
}
function scopes(env:OAuthEnv) {
  return env.MCP_CREATE_ENABLED==='true'?[scopeRead,scopeCreate,'offline_access']:[scopeRead,'offline_access'];
}
// The first client is the local Codex public OAuth client. Do not permit
// arbitrary callback hosts, wildcard callbacks, external metadata fetches or
// service credentials. Other clients require their exact separate approval.
function loopback(uri:unknown):boolean {
  if(typeof uri!=='string'||uri.length>2048) return false;
  try {
    const u=new URL(uri);
    return u.protocol==='http:'&&u.hostname==='127.0.0.1'&&!!u.port&&
      !u.username&&!u.password&&!u.hash&&u.pathname.length<=256;
  } catch {return false;}
}
function authorizationServer(config:AccessConfig,env:OAuthEnv) {
  return new OAuthAuthorizationServer<OAuthEnv>({
    issuer:config.origin,resources:[config.origin+'/mcp'],defaultResource:config.origin+'/mcp',
    authorizeEndpoint:'/authorize',tokenEndpoint:'/oauth/token',clientRegistrationEndpoint:'/oauth/register',
    accessTokenTTL:900,refreshTokenTTL:1800,clientRegistrationTTL:86400,
    scopesSupported:scopes(env),allowTokenExchangeGrant:false,clientIdMetadataDocumentEnabled:false,
    allowPrivateUseRedirectUris:false,
    clientRegistrationCallback({clientMetadata}){
      const uris=clientMetadata.redirect_uris;
      if(!Array.isArray(uris)||uris.length<1||uris.length>4||!uris.every(loopback)||
          clientMetadata.token_endpoint_auth_method!=='none') return {description:'This staging application accepts local public OAuth clients only.'};
    },
    tokenExchangeCallback({userId,resource,props,requestedScope}) {
      if(userId!==config.ownerSubject||resource!==config.origin+'/mcp'||
         props?.issuer!==config.issuer||props?.subject!==config.ownerSubject||
         !requestedScope.every(s=>scopes(env).includes(s))) throw new OAuthError('invalid_grant',{description:'Grant is no longer available'});
    },
  });
}
function grantProof(config:AccessConfig,answer:ValidatedAccessToken<unknown>|null):ProviderProof|null {
  if(!answer||answer.audience!==config.origin+'/mcp'||answer.userId!==config.ownerSubject) return null;
  const props=answer.props as OwnerProps|undefined;
  const proof=providerProof.safeParse({issuer:props?.issuer,subject:props?.subject,resource:answer.audience,
    expiresAtSeconds:answer.expiresAt,scopes:answer.scope});
  if(!proof.success||proof.data.issuer!==config.issuer||proof.data.subject!==config.ownerSubject||
    !proof.data.scopes.includes(scopeRead)||!current(proof.data.expiresAtSeconds)) return null;
  return proof.data;
}
function validGrantRequest(config:AccessConfig,env:OAuthEnv,r:AuthRequest) {
  return r.resource===config.origin+'/mcp'&&r.responseType==='code'&&r.codeChallengeMethod==='S256'&&
    !!r.codeChallenge&&loopback(r.redirectUri)&&r.scope.includes(scopeRead)&&r.scope.every(s=>scopes(env).includes(s));
}
function consentPage(d:ConsentDescription,handle:string) {
  const names:Record<string,string>={[scopeRead]:'リンクを検索・閲覧・QR表示',[scopeCreate]:'本人の明示依頼に応じて短縮リンクを発行',
    offline_access:'短時間の再接続を許可'};
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>Shoug Link 接続確認</title><h1>Shoug Link ステージングに接続</h1>'+
    '<p>クライアント: '+esc(d.clientName)+'</p><p>接続先: '+esc(d.redirectHost)+'</p>'+
    '<p>クライアントの名前は自己申告です。今この端末から開始した接続の場合のみ許可してください。</p>'+
    '<ul>'+d.scope.map(s=>'<li>'+esc(names[s]??s)+'</li>').join('')+'</ul>'+
    '<form method="post" action="/authorize"><input type="hidden" name="handle" value="'+esc(handle)+'">'+
    '<button name="decision" value="approve">許可</button> <button name="decision" value="deny">拒否</button></form>';
}
async function authorize(request:Request,env:OAuthEnv,ctx:AccessCtx,config:AccessConfig,auth:OAuthAuthorizationServer<OAuthEnv>):Promise<Response> {
  // The /authorize route alone must be Access-protected. It requires the
  // runtime-authenticated dedicated audience AND a verified fixed-owner JWT.
  // The /mcp resource route never accepts this browser credential by itself.
  if(ctx.access?.aud!==config.audience||request.headers.has('cf-access-client-id')||
      request.headers.has('cf-access-client-secret')) return deny(401);
  const jwt=request.headers.get('cf-access-jwt-assertion');
  const owner=jwt&&await verifyOwnerAssertion(jwt,config,accessKeys(config.issuer));
  if(!owner||!accessOwnerCurrent(owner)) return deny(401);
  const oauth=auth.getOAuthApi(env);
  try {
    if(request.method==='GET') {
      const r=await oauth.parseAuthRequest(request);
      if(!validGrantRequest(config,env,r)) return deny(400);
      if(!await env.MCP_ADMIN?.checkConsent?.({assertion:jwt,scopes:r.scope})) return deny(403);
      const d=await oauth.describeConsent(r),tx=await oauth.beginConsent(r);
      for(const [name,value] of Object.entries(headers)) tx.headers.set(name,value);
      tx.headers.set('Content-Type','text/html; charset=utf-8');
      return new Response(consentPage(d,tx.handle),{headers:tx.headers});
    }
    if(request.method!=='POST') return deny(405);
    if(request.headers.get('origin')!==config.origin||request.headers.get('sec-fetch-site')==='cross-site'||
        request.headers.get('content-type')?.split(';')[0]!=='application/x-www-form-urlencoded') return deny(403);
    // A bounded form carries a one-time browser-bound handle only.
    const body=await boundedBody(request,4096);
    if(body===null) return deny(413);
    const form=new URLSearchParams(body);
    const handle=form.get('handle'),decision=form.get('decision');
    if(!handle||handle.length>1024||form.getAll('handle').length!==1||form.getAll('decision').length!==1||
        [...form.keys()].some(x=>!['handle','decision'].includes(x))||
        (decision!=='approve'&&decision!=='deny')) return deny(400);
    if(decision==='deny') {
      const result=await oauth.denyConsent(request,handle);
      for(const [name,value] of Object.entries(headers)) result.headers.set(name,value);
      return new Response(null,{status:302,headers:result.headers});
    }
    const approved=await oauth.approveConsent(request,handle);
    if(!validGrantRequest(config,env,approved.request)||!accessOwnerCurrent(owner)) return deny(400);
    if(!await env.MCP_ADMIN?.checkConsent?.({assertion:jwt,scopes:approved.request.scope})) return deny(403);
    const result=await oauth.completeAuthorization({request:approved.request,userId:owner.subject,
      metadata:{},scope:approved.request.scope,props:{issuer:owner.issuer,subject:owner.subject}});
    for(const [name,value] of Object.entries(headers)) approved.headers.set(name,value);
    approved.headers.set('Location',result.redirectTo);
    return new Response(null,{status:302,headers:approved.headers});
  } catch {return deny(400);}
}
async function boundedBody(request:Request,limit:number):Promise<string|null> {
  const reader=request.body?.getReader();
  if(!reader) return null;
  const buf=new Uint8Array(limit);let size=0;
  try {
    for(;;){
      const r=await reader.read();
      if(r.done) break;
      if(r.value.length>limit-size){void reader.cancel().catch(()=>{});return null;}
      buf.set(r.value,size);size+=r.value.length;
    }
    return new TextDecoder('utf-8',{fatal:true}).decode(buf.subarray(0,size));
  }catch{return null;}finally{reader.releaseLock();}
}
function secureResource(config:AccessConfig,auth:OAuthAuthorizationServer<OAuthEnv>) {
  return new OAuthResourceServer<OAuthEnv,unknown>({
    resourceMetadata:{resource:config.origin+'/mcp',authorization_servers:[config.origin],resource_name:'Shoug Link'},
    requiredScopes:[scopeRead],
    validateToken:(env)=>async(resource,token)=> {
      if(resource!==config.origin+'/mcp'||!providerToken.safeParse(token).success) return null;
      const result=await auth.validateToken<unknown>(resource,token,env);
      return grantProof(config,result)?result:null;
    },
    handler:{fetch(request,env,ctx){
      // Creation is hidden unless explicitly enabled and granted. The Admin
      // boundary independently validates the same credential and scope.
      const scopedEnv={...env,MCP_CREATE_ENABLED:env.MCP_CREATE_ENABLED==='true'&&ctx.auth.scope.includes(scopeCreate)?'true':'false'};
      const exp=ctx.auth.expiresAt;
      return serveAuthorized(request,scopedEnv,{oauthToken:ctx.auth.token},()=>typeof exp==='number'&&current(exp));
    }},
  });
}

export default {
  async fetch(request:Request,env:OAuthEnv,ctx:AccessCtx):Promise<Response> {
    const config=configFor(env); if(!config) return deny(503);
    const url=new URL(request.url),host=request.headers.get('host');
    if(url.origin!==config.origin||(host&&host.toLowerCase()!==url.host)) return deny(404);
    try {
      const auth=authorizationServer(config,env);
      if(url.pathname==='/authorize') return authorize(request,env,ctx,config,auth);
      if(url.pathname==='/mcp'||url.pathname==='/.well-known/oauth-protected-resource/mcp'||
        url.pathname==='/.well-known/oauth-protected-resource') {
        if(url.pathname==='/mcp'&&(request.headers.has('cookie')||request.headers.has('cf-access-client-id')||
            request.headers.has('cf-access-client-secret')||url.search)) return deny(403);
        return secureResource(config,auth).fetch(request,env,ctx);
      }
      // Standard protocol-owned endpoints only. Reject unneeded browser routes,
      // cookies and oversized POSTs before invoking the official provider.
      if(!['/.well-known/oauth-authorization-server','/oauth/token','/oauth/register','/oauth/revoke'].includes(url.pathname)) return deny(404);
      if(request.method==='POST') {
        if(request.headers.has('cookie')||request.headers.has('content-encoding')) return deny(403);
        const body=await boundedBody(request,16_384); if(body===null) return deny(413);
        request=new Request(request.url,{method:request.method,headers:request.headers,body});
      }
      return auth.fetch(request,env,ctx);
    }catch{return deny(503);}
  },
};

/** Only the Admin worker binds this named entrypoint. It revalidates the token
 * through the authoritative provider and returns an exact, minimal proof.
 * No public HTTP path calls this method and no proof is accepted from clients. */
export class McpGrantValidator extends WorkerEntrypoint<OAuthEnv> {
  async validate(token:unknown):Promise<ProviderProof|null> {
    const config=configFor(this.env),key=providerToken.safeParse(token);
    if(!config||!key.success) return null;
    const auth=authorizationServer(config,this.env);
    const answer=await auth.validateToken<unknown>(config.origin+'/mcp',key.data,this.env);
    return grantProof(config,answer);
  }
}
