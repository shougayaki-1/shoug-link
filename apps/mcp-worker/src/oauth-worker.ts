import { WorkerEntrypoint } from 'cloudflare:workers';
import {OAuthAuthorizationServer,OAuthResourceServer,OAuthError,type AuthRequest,type ConsentDescription,type ValidatedAccessToken} from '@cloudflare/workers-oauth-provider';
import {accessKeys,verifyOwnerAssertion,type AccessConfig} from '@shoug-link/access';
import {accessOwnerCurrent} from '@shoug-link/access/owner';
import {mcpAccess,mcpManagementResource} from '@shoug-link/access/mcp';
import {nativeInvocation,providerProof,providerToken,type ProviderProof} from '@shoug-link/admin-contract/mcp';
import {serveAuthorized,servePublicDiscovery,type McpEnv} from './index.js';

export interface OAuthEnv extends McpEnv {
  OAUTH_KV?:KVNamespace;
  NATIVE_ADMIN?:{invoke:(input:unknown)=>Promise<Response>};
}
type OwnerProps={issuer:string;subject:string;resource:string};
type AccessCtx=ExecutionContext&{access?:{aud?:string}};
const scopeRead='mcp:read',scopeCreate='mcp:create',scopePropose='mcp:propose',scopeMetadata='mcp:metadata',scopeAnalytics='mcp:analytics',nativeRead='native:read',nativeCreate='native:create';
const grantLifetime=7*24*60*60;
const nativeCallback='org.shoug.link.staging:/oauth/callback';
// OpenAI's fixed callback for OAuth servers completing RFC 9207 issuer
// identification. This is an exact string, never a host/path wildcard.
const chatgptCallback='https://chatgpt.com/connector_platform_oauth_redirect';
const chatgptScopes=[scopeRead,scopeAnalytics,'offline_access'];
const chatgptEnabled=(env:OAuthEnv)=>env.MCP_CHATGPT_ENABLED==='true'&&['https://mcp-dev.link.shoug.org','https://mcp.link.shoug.org'].includes(env.MCP_ORIGIN??'')&&
  env.MCP_ENABLED==='true'&&env.MCP_ANALYTICS_ENABLED==='true';
const managementPath='/mcp/manage';
const managementResource=(env:OAuthEnv)=>chatgptEnabled(env)?mcpManagementResource(env):null;
const API='/api/v1';
const headers={
  'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
  'Content-Security-Policy':"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
const deny=(status:number)=>new Response(null,{status,headers});
const esc=(v:string)=>v.replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const current=(n:number)=>Number.isSafeInteger(n)&&n>Math.floor(Date.now()/1000);
function configFor(env:OAuthEnv) {
  return env.MCP_AUTH_MODE==='oauth-provider' && env.OAUTH_KV && env.MCP_ADMIN?.checkConsent &&
    (env.MCP_ENABLED==='true'||(env.NATIVE_ENABLED==='true'&&env.NATIVE_ADMIN)) ?
      mcpAccess({...env,MCP_ENABLED:'true'}):null;
}
function resources(config:AccessConfig,env:OAuthEnv) {
  return [
    ...(env.MCP_ENABLED==='true'?[config.origin+'/mcp']:[]),
    ...(managementResource(env)?[managementResource(env)!]:[]),
    ...(env.NATIVE_ENABLED==='true'&&env.NATIVE_ADMIN?[config.origin+API]:[]),
  ];
}
function resourceScopes(config:AccessConfig,env:OAuthEnv,resource:string):string[] {
  if((resource===config.origin+'/mcp'||resource===managementResource(env))&&env.MCP_ENABLED==='true') return [
    scopeRead,...(env.MCP_CREATE_ENABLED==='true'?[scopeCreate]:[]),
    ...(env.MCP_APPROVALS_ENABLED==='true'?[scopePropose]:[]),...(env.MCP_METADATA_ENABLED==='true'?[scopeMetadata]:[]),...(env.MCP_ANALYTICS_ENABLED==='true'?[scopeAnalytics]:[]),'offline_access'];
  if(resource===config.origin+API&&env.NATIVE_ENABLED==='true'&&env.NATIVE_ADMIN) return [
    nativeRead,...(env.NATIVE_CREATE_ENABLED==='true'?[nativeCreate]:[]),'offline_access'];
  return [];
}
// Local Codex, native iOS and the separately enabled analytic-only ChatGPT
// public client. No arbitrary callback hosts, wildcard URIs, remote metadata
// fetches or service credentials.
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
    issuer:config.origin,resources:resources(config,env),defaultResource:resources(config,env)[0]!,
    authorizeEndpoint:'/authorize',tokenEndpoint:'/oauth/token',clientRegistrationEndpoint:'/oauth/register',
    // Refresh is granted only with explicit offline_access. The official
    // Provider supports a fixed, per-grant lifetime at initial code exchange.
    // No idle/rolling extension is configured, so renewal cannot outlive it.
    accessTokenTTL:900,refreshTokenTTL:0,clientRegistrationTTL:31_536_000,
    scopesSupported:[...new Set(resources(config,env).flatMap(r=>resourceScopes(config,env,r)))],
    allowTokenExchangeGrant:false,clientIdMetadataDocumentEnabled:false,allowPrivateUseRedirectUris:true,
    clientRegistrationCallback({clientMetadata}){
      const uris=clientMetadata.redirect_uris;
      if(!Array.isArray(uris)||uris.length<1||uris.length>4||
          !((env.MCP_ENABLED==='true'&&uris.every(loopback))||
            (env.NATIVE_ENABLED==='true'&&uris.length===1&&uris[0]===nativeCallback)||
            (chatgptEnabled(env)&&uris.length===1&&uris[0]===chatgptCallback))||
          clientMetadata.token_endpoint_auth_method!=='none') return {description:'Only the enabled, registered public clients are supported.'};
    },
    tokenExchangeCallback({userId,resource,props,requestedScope}) {
      const allowed=resourceScopes(config,env,resource);
      if(userId!==config.ownerSubject||props?.resource!==resource||
         props?.issuer!==config.issuer||props?.subject!==config.ownerSubject||
         !allowed.length||!requestedScope.includes(allowed[0]!)||
         !requestedScope.every(s=>allowed.includes(s))) throw new OAuthError('invalid_grant',{description:'Grant is no longer available'});
      return {refreshTokenTTL:requestedScope.includes('offline_access')?grantLifetime:0};
    },
  });
}
function grantProof(config:AccessConfig,resource:string,answer:ValidatedAccessToken<unknown>|null):ProviderProof|null {
  const native=resource===config.origin+API;
  if(!answer||(!native&&resource!==config.origin+'/mcp'&&resource!==config.origin+managementPath)||
      answer.audience!==resource||answer.userId!==config.ownerSubject) return null;
  const props=answer.props as OwnerProps|undefined;
  const proof=providerProof.safeParse({issuer:props?.issuer,subject:props?.subject,resource:answer.audience,
    expiresAtSeconds:answer.expiresAt,scopes:answer.scope});
  const allowed=native?[nativeRead,nativeCreate,'offline_access']:[scopeRead,scopeCreate,scopePropose,scopeMetadata,scopeAnalytics,'offline_access'];
  if(!proof.success||props?.resource!==resource||proof.data.issuer!==config.issuer||proof.data.subject!==config.ownerSubject||
    !proof.data.scopes.some(s=>s===allowed[0])||!proof.data.scopes.every(s=>allowed.includes(s))||
    !current(proof.data.expiresAtSeconds)) return null;
  return proof.data;
}
function validGrantRequest(config:AccessConfig,env:OAuthEnv,r:AuthRequest) {
  if(!r.resource||r.responseType!=='code'||r.codeChallengeMethod!=='S256'||!r.codeChallenge)return false;
  const allowed=resourceScopes(config,env,r.resource);
  const validScopes=allowed.length>0&&r.scope.includes(allowed[0]!)&&r.scope.every(s=>allowed.includes(s));
  if(!validScopes)return false;
  if(r.resource===config.origin+API)return r.redirectUri===nativeCallback;
  if(r.resource===managementResource(env))return r.redirectUri===chatgptCallback;
  if(r.redirectUri===chatgptCallback)return chatgptEnabled(env)&&r.scope.every(s=>chatgptScopes.includes(s));
  return loopback(r.redirectUri);
}
// A browser enforces form-action across the consent POST's OAuth redirect.
// The library already verifies the exact registered URI and we additionally
// accept only the canonical loopback origin, approved native scheme or exact
// approved ChatGPT callback's origin.
// Never interpolate a caller-supplied path, query, fragment or arbitrary origin.
function consentHeaders(output:Headers,redirectUri:string) {
  const source=redirectUri===nativeCallback?'org.shoug.link.staging:':
    redirectUri===chatgptCallback?'https://chatgpt.com':loopback(redirectUri)?new URL(redirectUri).origin:null;
  if(!source) throw Error('Invalid consent redirect');
  for(const [name,value] of Object.entries(headers))output.set(name,value);
  output.set('Content-Security-Policy',headers['Content-Security-Policy'].replace("form-action 'self'","form-action 'self' "+source));
}
function consentPage(d:ConsentDescription,handle:string,origin:string) {
  const names:Record<string,string>={[scopeRead]:'リンクを検索・閲覧・QR表示',[scopeCreate]:'本人の明示依頼に応じて短縮リンクを発行',
    [scopePropose]:'設定・ごみ箱を確認し、変更を提案（実行には本人が管理画面で承認）',
    [scopeMetadata]:'本人の明示依頼に応じて名前・お気に入り・フォルダ・タグだけを直接変更（管理画面での再承認不要）',
    [scopeAnalytics]:'アクセス分析の集計結果を確認',
    [nativeRead]:'iPhoneからリンクを検索・閲覧',[nativeCreate]:'iPhoneから短縮リンクを発行',
    offline_access:'最大7日間、再認証せずに接続を更新'};
  const environment=origin==='https://mcp.link.shoug.org'?'本番':
    origin==='https://mcp-dev.link.shoug.org'?'ステージング':'テスト';
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>Shoug Link 接続確認</title><h1>Shoug Link '+environment+'に接続</h1>'+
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
      if(!await env.MCP_ADMIN?.checkConsent?.({assertion:jwt,resource:r.resource,scopes:r.scope})) return deny(403);
      const d=await oauth.describeConsent(r),tx=await oauth.beginConsent(r);
      consentHeaders(tx.headers,r.redirectUri);
      tx.headers.set('Content-Type','text/html; charset=utf-8');
      // Fetch's non-CORS form POST under no-referrer serializes Origin as
      // null (Chromium and WebKit). Send only the origin, never the consent
      // URL/path/query, so the exact Origin CSRF check remains mandatory.
      tx.headers.set('Referrer-Policy','strict-origin');
      return new Response(consentPage(d,tx.handle,config.origin),{headers:tx.headers});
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
      consentHeaders(result.headers,result.request.redirectUri);
      result.headers.set('Content-Type','text/html; charset=utf-8');
      return new Response('接続を終了します。',{status:303,headers:result.headers});
    }
    const approved=await oauth.approveConsent(request,handle);
    if(!validGrantRequest(config,env,approved.request)||!accessOwnerCurrent(owner)) return deny(400);
    if(!await env.MCP_ADMIN?.checkConsent?.({assertion:jwt,resource:approved.request.resource,scopes:approved.request.scope})) return deny(403);
    const result=await oauth.completeAuthorization({request:approved.request,userId:owner.subject,
      metadata:{},scope:approved.request.scope,props:{issuer:owner.issuer,subject:owner.subject,resource:approved.request.resource}});
    consentHeaders(approved.headers,approved.request.redirectUri);
    approved.headers.set('Location',result.redirectTo);
    approved.headers.set('Content-Type','text/html; charset=utf-8');
    return new Response('接続を完了しています。',{status:303,headers:approved.headers});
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
function secureResource(config:AccessConfig,auth:OAuthAuthorizationServer<OAuthEnv>,resource:string=config.origin+'/mcp') {
  return new OAuthResourceServer<OAuthEnv,unknown>({
    resourceMetadata:{resource,authorization_servers:[config.origin],resource_name:resource===config.origin+managementPath?'Shoug Link 管理':'Shoug Link'},
    requiredScopes:[scopeRead],
    validateToken:(env)=>async(audience,token)=> {
      if(audience!==resource||!providerToken.safeParse(token).success||(resource!==config.origin+'/mcp'&&resource!==managementResource(env))) return null;
      const result=await auth.validateToken<unknown>(resource,token,env);
      return grantProof(config,resource,result)?result:null;
    },
    handler:{fetch(request,env,ctx){
      // Creation is hidden unless explicitly enabled and granted. The Admin
      // boundary independently validates the same credential and scope.
      const scopedEnv={...env,MCP_CREATE_ENABLED:env.MCP_CREATE_ENABLED==='true'&&ctx.auth.scope.includes(scopeCreate)?'true':'false',
        MCP_METADATA_ENABLED:env.MCP_METADATA_ENABLED==='true'&&ctx.auth.scope.includes(scopeMetadata)?'true':'false',
        MCP_APPROVALS_ENABLED:env.MCP_APPROVALS_ENABLED==='true'&&ctx.auth.scope.includes(scopePropose)?'true':'false',
        MCP_ANALYTICS_ENABLED:env.MCP_ANALYTICS_ENABLED==='true'&&ctx.auth.scope.includes(scopeAnalytics)?'true':'false'};
      const exp=ctx.auth.expiresAt;
      return serveAuthorized(request,scopedEnv,{oauthToken:ctx.auth.token},()=>typeof exp==='number'&&current(exp),resource);
    }},
  });
}

function secureNativeResource(config:AccessConfig,auth:OAuthAuthorizationServer<OAuthEnv>) {
  const resource=config.origin+API;
  return new OAuthResourceServer<OAuthEnv,unknown>({
    resourceMetadata:{resource,authorization_servers:[config.origin],resource_name:'Shoug Link iOS'},
    requiredScopes:[nativeRead],
    validateToken:(env)=>async(audience,token)=>{
      if(audience!==resource||!providerToken.safeParse(token).success)return null;
      const result=await auth.validateToken<unknown>(resource,token,env);
      return grantProof(config,resource,result)?result:null;
    },
    handler:{async fetch(request,env,ctx){
      if(env.NATIVE_ENABLED!=='true'||!env.NATIVE_ADMIN||!ctx.auth.expiresAt||!current(ctx.auth.expiresAt)) return deny(401);
      const url=new URL(request.url),h=request.headers;
      if(h.has('cookie')||h.has('cf-access-client-id')||h.has('cf-access-client-secret')||
        (h.has('origin')&&h.get('origin')!==config.origin)||h.get('sec-fetch-site')==='cross-site')return deny(403);
      let payload:unknown;
      const credential={oauthToken:ctx.auth.token};
      if(request.method==='GET'&&url.pathname===API+'/session'&&!url.search)payload={...credential,operation:'session'};
      else if(request.method==='GET'&&url.pathname===API+'/links'&&url.search.length<=2049)
        payload={...credential,operation:'list',query:url.search.slice(1)};
      else if(request.method==='GET'&&url.pathname.startsWith(API+'/links/')&&!url.search)
        payload={...credential,operation:'get',id:url.pathname.slice((API+'/links/').length)};
      else if(request.method==='POST'&&url.pathname===API+'/links'&&!url.search) {
        if(env.NATIVE_CREATE_ENABLED!=='true'||!ctx.auth.scope.includes(nativeCreate))return deny(403);
        if(h.get('content-type')?.split(';')[0]?.trim().toLowerCase()!=='application/json'||h.has('content-encoding'))return deny(415);
        const body=await boundedBody(request,16_384);
        if(body===null)return deny(413);
        try{payload={...credential,operation:'create',body:JSON.parse(body),idempotencyKey:h.get('idempotency-key')};}
        catch{return deny(400);}
      } else return deny(404);
      const command=nativeInvocation.safeParse(payload);
      if(!command.success)return deny(400);
      const response=await env.NATIVE_ADMIN.invoke(command.data);
      if(!current(ctx.auth.expiresAt))return deny(401);
      const output=new Headers(headers);
      for(const name of ['content-type','cache-control','etag','location','www-authenticate']) {
        const value=response.headers.get(name); if(value!==null)output.set(name,value);
      }
      return new Response(response.body,{status:response.status,headers:output});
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
      if(url.pathname==='/authorize') {
        const result=await authorize(request,env,ctx,config,auth);
        if(result.status>=400) return new Response('接続を完了できませんでした。アプリからもう一度接続してください。',{
          status:result.status,headers:{...headers,'Content-Type':'text/plain; charset=utf-8'},
        });
        return result;
      }
      if(env.NATIVE_ENABLED==='true'&&env.NATIVE_ADMIN&&
          (url.pathname.startsWith(API+'/')||url.pathname===API||
           url.pathname==='/.well-known/oauth-protected-resource'+API)) {
        return secureNativeResource(config,auth).fetch(request,env,ctx);
      }
      const manages=managementResource(env)!==null&&(url.pathname===managementPath||url.pathname==='/.well-known/oauth-protected-resource'+managementPath);
      if(env.MCP_ENABLED==='true'&&(manages||url.pathname==='/mcp'||url.pathname==='/.well-known/oauth-protected-resource/mcp'||
        url.pathname==='/.well-known/oauth-protected-resource')) {
        const path=manages?managementPath:'/mcp',resource=config.origin+path;
        if(url.pathname===path&&(request.headers.has('cookie')||request.headers.has('cf-access-client-id')||
            request.headers.has('cf-access-client-secret')||url.search)) return deny(403);
        const resourceServer=secureResource(config,auth,resource);
        if(chatgptEnabled(env)){
          // Only static schema discovery is available without an OAuth grant.
          // Never route unauthenticated tools/call or resource reads through it.
          if(url.pathname===path&&!request.headers.has('authorization')&&!request.headers.has('cf-access-jwt-assertion')){
            const discovery=await servePublicDiscovery(request,env,resource);
            if(discovery)return discovery;
          }
          if(request.method==='GET'&&!url.search&&url.pathname.startsWith('/.well-known/oauth-protected-resource')){
            // The library serves RFC 9728's resource-specific path; also
            // answer the conventional root discovery URI with exactly the
            // same canonical metadata for ChatGPT's initial scan.
            const metadataRequest=url.pathname==='/.well-known/oauth-protected-resource'?
              new Request(config.origin+'/.well-known/oauth-protected-resource/mcp',request):request;
            const result=await resourceServer.fetch(metadataRequest,env,ctx);
            if(result.status===200){
              const metadata=await result.json<Record<string,unknown>>();
              // The PRM is advisory; advertise the least privilege needed
              // for this connection, not native or management-write scopes.
              // The resource server and Admin independently retain required
              // read scope, resource/audience and per-operation checks.
              return Response.json({...metadata,scopes_supported:manages?resourceScopes(config,env,resource):chatgptScopes},{headers:{...headers}});
            }
            return result;
          }
        }
        return resourceServer.fetch(request,env,ctx);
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
    if(!config||this.env.MCP_ENABLED!=='true'||!key.success) return null;
    const auth=authorizationServer(config,this.env);
    const base=config.origin+'/mcp';
    const proof=grantProof(config,base,await auth.validateToken<unknown>(base,key.data,this.env));
    if(proof)return proof;
    const managed=managementResource(this.env);
    return managed?grantProof(config,managed,await auth.validateToken<unknown>(managed,key.data,this.env)):null;
  }
  async validateNative(token:unknown):Promise<ProviderProof|null> {
    const config=configFor(this.env),key=providerToken.safeParse(token);
    if(!config||this.env.NATIVE_ENABLED!=='true'||!this.env.NATIVE_ADMIN||!key.success)return null;
    const resource=config.origin+API,auth=authorizationServer(config,this.env);
    return grantProof(config,resource,await auth.validateToken<unknown>(resource,key.data,this.env));
  }
}
