// Official Provider, SDK, KV and independent Admin RPC in an isolated
// workerd. The only substituted boundary is Access itself (signed fixture JWT).
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash,randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {decodeQR} from './decode-qr.mjs';
const entry=process.argv[2],directory=process.argv[3];
assert.ok(entry?.startsWith('/')&&directory?.startsWith('/'));
const {Miniflare,Response}=await import(pathToFileURL(entry));
const root=pathToFileURL(resolve(directory)+'/');
const stage=process.argv.includes('--chatgpt-stage'),prod=process.argv.includes('--chatgpt-prod'),chatgpt=stage||prod;
const aud='c'.repeat(64),issuer='https://synthetic.cloudflareaccess.com',origin=stage?'https://mcp-dev.link.shoug.org':prod?'https://mcp.link.shoug.org':'https://tools.test',resource=origin+'/mcp',nativeResource=origin+'/api/v1',managementResource=origin+'/mcp/manage';
const bindings={MCP_AUTH_MODE:'oauth-provider',MCP_ENABLED:'true',MCP_CREATE_ENABLED:'true',MCP_RULES_ENABLED:'false',NATIVE_ENABLED:'true',NATIVE_CREATE_ENABLED:'true',
 MCP_APPROVALS_ENABLED:'true',MCP_METADATA_ENABLED:'true',MCP_ANALYTICS_ENABLED:'true',ANALYTICS_API_ENABLED:'true',MCP_CHATGPT_ENABLED:'true',MCP_CHATGPT_MANAGEMENT_ENABLED:stage?'true':'false',
 MCP_ORIGIN:origin,MCP_ACCESS_AUDIENCE:aud,ADMIN_ORIGIN:prod?'https://link.shoug.org':'https://link-dev.shoug.org',ACCESS_ISSUER:issuer,
 ACCESS_AUDIENCE:'a'.repeat(64),WEB_ACCESS_AUDIENCE:'b'.repeat(64),ACCESS_OWNER_SUBJECT:'synthetic-owner',ADMIN_API_ENABLED:'false'};
// Production's legacy API is OFF. The dedicated Provider does not need its
// placeholder audience; the existing Admin retains its own audience metadata.
const {ACCESS_AUDIENCE:unusedApiAudience,...providerBindings}=bindings;
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const key={...publicKey.export({format:'jwk'}),kid:'fixture',alg:'RS256',use:'sig'};
function jwt({audience=aud,subject=bindings.ACCESS_OWNER_SUBJECT}={}) {
 const payload={iss:issuer,sub:subject,aud:audience,type:'app',exp:Math.floor(Date.now()/1000)+300};
 const input=[{kid:key.kid,alg:key.alg},payload].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
 return input+'.'+sign('RSA-SHA256',Buffer.from(input),privateKey).toString('base64url');
}
const code=async f=>readFile(new URL(f,root),'utf8');
const withWeb=process.argv.includes('--with-web');
const adminModules=withWeb?{
 bindings:{...bindings,WEB_API_ENABLED:'true',WEB_CSRF_SECRET:'d'.repeat(64)},
 modules:[{type:'ESModule',path:'edge.js',contents:`import runtime from './direct.js';
   export {McpAdmin,NativeAdmin} from './direct.js';
   export default {fetch(request,env){
      if(new URL(request.url).origin!==env.ADMIN_ORIGIN)throw Error('unexpected Admin URL');
      request=new Request(request);request.headers.set('host',new URL(env.ADMIN_ORIGIN).host);
      return runtime.fetch(request,env,{access:{aud:env.WEB_ACCESS_AUDIENCE}});
   }};`},{type:'ESModule',path:'direct.js',contents:await code('direct.js')}],
}:{bindings,modules:true,script:await code('admin.js')};
const d1Databases={CORE_DB:'00000000-0000-4000-8000-000000000001'};
const outbound=async request=>{
 // The Access public key is a local fixture. No outside connections.
 assert.equal(request.url,issuer+'/cdn-cgi/access/certs');
 return Response.json({keys:[key]});
};
const mf=new Miniflare({host:'127.0.0.1',port:0,cf:false,d1Persist:false,kvPersist:false,workers:[
 {name:'tools',bindings:providerBindings,compatibilityDate:'2026-02-05',kvNamespaces:{OAUTH_KV:'local-oauth-fixture'},
  serviceBindings:{MCP_ADMIN:{name:'admin',entrypoint:'McpAdmin'},NATIVE_ADMIN:{name:'admin',entrypoint:'NativeAdmin'}},outboundService:outbound,
  modules:[
   {type:'ESModule',path:'edge.js',contents:`import runtime from './mcp.js';
      export {McpGrantValidator} from './mcp.js';
      export default {fetch(request,env,ctx){
        if(new URL(request.url).origin!==env.MCP_ORIGIN)throw Error('unexpected synthetic host');
        request=new Request(request); request.headers.set('host',new URL(env.MCP_ORIGIN).host);
        const mode=request.headers.get('x-synthetic-edge');request.headers.delete('x-synthetic-edge');
        const testCtx={waitUntil:promise=>ctx.waitUntil(promise),passThroughOnException:()=>ctx.passThroughOnException(),
          props:ctx.props,exports:ctx.exports,...(mode==='browser'?{access:{aud:env.MCP_ACCESS_AUDIENCE}}:{})};
        return runtime.fetch(request,env,testCtx);
      }};`},
   {type:'ESModule',path:'mcp.js',contents:await code('mcp.js')},
  ]},
 {name:'admin',compatibilityDate:'2026-02-05',d1Databases:{...d1Databases,ANALYTICS_DB:'00000000-0000-4000-8000-000000000002'},
  serviceBindings:{MCP_GRANTS:{name:'tools',entrypoint:'McpGrantValidator'}},outboundService:outbound,...adminModules},
 {name:'redirect',compatibilityDate:'2026-02-05',d1Databases,
  outboundService:async()=>{throw Error('External destinations must never be visited');},modules:[
   {type:'ESModule',path:'edge.js',contents:`import runtime from './redirect.js';
      export default {fetch(r,e,c){r=new Request(r);r.headers.set('host','short.test');return runtime.fetch(r,e,c);}};`},
   {type:'ESModule',path:'redirect.js',contents:await code('redirect.js')},
  ]},
]});
try {
 const db=await mf.getD1Database('CORE_DB','admin'),q=(sql,...args)=>db.prepare(sql).bind(...args);
 const migrations=new URL('migrations/',root);
 for(const file of (await readdir(migrations)).sort()){
  const sql=(await readFile(new URL(file,migrations),'utf8')).replace(/^--.*$/gm,'').trim();
  await db.batch(sql.split(/\n(?=CREATE |ALTER TABLE )/).map(s=>q(s)));
 }
 const analytics=await mf.getD1Database('ANALYTICS_DB','admin');
 for(const file of (await readdir(new URL('analytics-migrations/',root))).sort()){
  const sql=(await readFile(new URL('analytics-migrations/'+file,root),'utf8')).replace(/^--.*$/gm,'').trim();
  await analytics.batch(sql.split(/\n(?=CREATE |ALTER TABLE )/).filter(s=>s.trim()).map(s=>analytics.prepare(s)));
 }
 const folderId='00000000-0000-7000-8000-000000000001',tagId='00000000-0000-7000-8000-000000000002';
 await db.batch([
  q("INSERT INTO domains VALUES ('d1','short.test','active',1,123,123,123)"),
  q("INSERT INTO principals VALUES ('owner','owner',?,?,'Fixture',1,123,NULL)",issuer,bindings.ACCESS_OWNER_SUBJECT),
  q("INSERT INTO principal_permissions VALUES ('owner','links:read',123),('owner','links:create',123),('owner','links:update',123),('owner','links:delete',123),('owner','links:restore',123),('owner','analytics:read',123)"),
  q("INSERT INTO folders VALUES (?,NULL,'Synthetic folder','synthetic folder',0,123,123)",folderId),
  q("INSERT INTO tags VALUES (?,'Synthetic tag','synthetic tag',NULL,123)",tagId),
 ]);
 const w=await mf.getWorker('tools'),r=await mf.getWorker('redirect');
 if(withWeb){
  const web=await mf.getWorker('admin'),proof=jwt({audience:bindings.WEB_ACCESS_AUDIENCE});
  const page=await web.fetch(bindings.ADMIN_ORIGIN+'/',{headers:{cookie:'CF_Authorization='+proof,'cf-access-jwt-assertion':proof}});
  assert.equal(page.status,200);
  assert.match(await page.text(),/src="\/assets\/index-[\w-]+\.js"/);
  assert.equal((await web.fetch(bindings.ADMIN_ORIGIN+'/api/v1/session')).status,503);
 }
 const send=(path,init={})=>w.fetch(origin+path,{redirect:'manual',...init});
 const post=(path,body,headers={})=>send(path,{method:'POST',body:typeof body==='string'?body:JSON.stringify(body),
  headers:{'Content-Type':typeof body==='string'?'application/x-www-form-urlencoded':'application/json',...headers}});
 const mcpResult=async res=>res.headers.get('content-type')?.includes('text/event-stream')?JSON.parse((await res.text()).split('\n').find(l=>l.startsWith('data: ')).slice(6)):res.json();
 const anonymous=await post('/mcp',{jsonrpc:'2.0',id:1,method:'tools/list'},{accept:'application/json, text/event-stream'});
 assert.equal(anonymous.status,chatgpt?200:401);
 if(chatgpt){
  const listed=(await mcpResult(anonymous)).result.tools;
  assert.equal(listed.length,11);
  assert.ok(listed.every(t=>t.annotations.readOnlyHint&&t._meta.securitySchemes.every(s=>s.type==='oauth2')));
  const dashboard=listed.find(t=>t.name==='show_analytics_dashboard');
  assert.deepEqual(dashboard._meta.securitySchemes,[{type:'oauth2',scopes:['mcp:read','mcp:analytics']}]);
  assert.equal(dashboard._meta.ui.resourceUri,'ui://shoug-link/analytics-dashboard.html');
  assert.ok(!listed.some(t=>['create_short_link','update_link_metadata','propose_link_change'].includes(t.name)));
  const init=await post('/mcp',{jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test-discovery',version:'1'}}},{accept:'application/json, text/event-stream'});
  assert.equal(init.status,200);
  assert.equal((await mcpResult(init)).result.serverInfo.name,'shoug-link');
  for(const [method,params] of [
   ['tools/call',{name:'list_recent_links',arguments:{}}],
   ['tools/call',{name:'show_analytics_dashboard',arguments:{from:'2026-12-01',through:'2026-12-30'}}],
   ['resources/list',{}],
   ['resources/read',{uri:'ui://shoug-link/analytics-dashboard.html'}]
  ]){
   const denied=await post('/mcp',{jsonrpc:'2.0',id:1,method,params});
   assert.equal(denied.status,401);assert.match(denied.headers.get('www-authenticate'),/resource_metadata=/);
  }
  const badAuth=await post('/mcp',{jsonrpc:'2.0',id:1,method:'tools/list'},{authorization:'Bearer invalid'});
  assert.equal(badAuth.status,401,'invalid credential must not fallback to schema');
 }
 const m=await (await send('/.well-known/oauth-protected-resource/mcp')).json();
 assert.equal(m.resource,resource);
 if(chatgpt){
  assert.deepEqual(m.scopes_supported,['mcp:read','mcp:analytics','offline_access']);
  const conventional=await (await send('/.well-known/oauth-protected-resource')).json();
  assert.equal(conventional.resource,resource);
  assert.deepEqual(conventional.authorization_servers,[origin]);
  assert.deepEqual(conventional.scopes_supported,m.scopes_supported);
 }
 const manageDiscover=await post('/mcp/manage',{jsonrpc:'2.0',id:1,method:'tools/list'},{accept:'application/json, text/event-stream'});
 assert.equal(manageDiscover.status,stage?200:404);
 if(stage){
   const tools=(await mcpResult(manageDiscover)).result.tools;
   assert.equal(tools.length,20);
   assert.ok(tools.some(t=>t.name==='update_link_metadata'&&t._meta.securitySchemes[0].scopes.includes('mcp:metadata')));
   assert.ok(tools.some(t=>t.name==='propose_link_change'&&t._meta.securitySchemes[0].scopes.includes('mcp:propose')));
   for(const [method,params] of [['tools/call',{name:'search_links',arguments:{query:'synthetic'}}],['resources/list',{}],['resources/read',{uri:'ui://shoug-link/analytics-dashboard.html'}],['resources/read',{uri:'ui://shoug-link/approval-card.html'}]]){
     const denied=await post('/mcp/manage',{jsonrpc:'2.0',id:1,method,params});assert.equal(denied.status,401);
   }
   const prm=await (await send('/.well-known/oauth-protected-resource/mcp/manage')).json();
   assert.equal(prm.resource,managementResource);
   assert.deepEqual(prm.scopes_supported.sort(),['mcp:analytics','mcp:create','mcp:metadata','mcp:propose','mcp:read','offline_access']);
 }
 const metadata=await (await send('/.well-known/oauth-authorization-server')).json();
 assert.equal(metadata.issuer,origin);
 assert.ok(metadata.code_challenge_methods_supported.includes('S256'));
 assert.equal(metadata.authorization_response_iss_parameter_supported,true);
 assert.ok(metadata.token_endpoint_auth_methods_supported.includes('none'));
 assert.equal(metadata.client_id_metadata_document_supported??false,false);
 const browser={ 'x-synthetic-edge':'browser','cf-access-jwt-assertion':jwt() };
 assert.equal((await post('/mcp',{jsonrpc:'2.0',id:1,method:'tools/list'},{...browser,cookie:'CF_Authorization=fixture'})).status,403);
 const loopback='http://127.0.0.1:41382/callback',nativeCallback='org.shoug.link.staging:/oauth/callback',chatgptCallback='https://chatgpt.com/connector_platform_oauth_redirect';
 const registrationFor=uris=>post('/oauth/register',{client_name:'Synthetic ChatGPT',redirect_uris:uris,grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'});
 if(!chatgpt)assert.equal((await registrationFor([chatgptCallback])).status,400);
 if(chatgpt){
   for(const uris of [['https://example.test/callback'],[chatgptCallback+'/'],[chatgptCallback,loopback]])assert.equal((await registrationFor(uris)).status,400);
 }
 const form=(obj)=>new URLSearchParams(obj).toString();
 // Only the isolated synthetic KV is inspected to check the official
 // Provider's fixed grant expiry; no production KV or tokens are read/logged.
 const kv=await mf.getKVNamespace('OAUTH_KV','tools');
 const grantKeys=async()=>new Set((await kv.list({prefix:'grant:'})).keys.map(k=>k.name));
 const grantRecord=async key=>JSON.parse(await kv.get(key));
 async function grant(scope,consentStatus=200,native=false,forChatgpt=false,decision='approve',manage=false) {
  const previous=await grantKeys();
  const redirect=forChatgpt?chatgptCallback:native?nativeCallback:loopback,target=manage?managementResource:native?nativeResource:resource;
  const registration=await post('/oauth/register',{client_name:'Synthetic Codex',redirect_uris:[redirect],
    grant_types:['authorization_code','refresh_token'],response_types:['code'],token_endpoint_auth_method:'none'});
  assert.equal(registration.status,201,'registration status');
  const c=await registration.json(),verifier=randomBytes(32).toString('base64url');
  const challenge=createHash('sha256').update(verifier).digest('base64url'),state=randomBytes(16).toString('base64url');
  const url='/authorize?'+form({response_type:'code',client_id:c.client_id,redirect_uri:redirect,
    resource:target,scope,state,code_challenge:challenge,code_challenge_method:'S256'});
  // Only the authenticated Access owner can reach consent.
  assert.equal((await send(url)).status,401);
  assert.equal((await send(url,{headers:{...browser,'cf-access-jwt-assertion':jwt({subject:'fixture-other'})}})).status,401);
  const page=await send(url,{headers:browser});
  assert.equal(page.status,consentStatus,'consent status');
  if(consentStatus!==200)return;
  assert.equal(page.headers.get('referrer-policy'),'strict-origin');
  const allowedCallback=redirect===nativeCallback?'org.shoug.link.staging:':new URL(redirect).origin;
  assert.ok(page.headers.get('content-security-policy').includes("form-action 'self' "+allowedCallback+';'));
  const html=await page.text(),cookies=page.headers.getSetCookie().map(s=>s.split(';',1)[0]).join('; ');
  const handle=/<input type="hidden" name="handle" value="([^"]+)"/.exec(html)?.[1];
  assert.ok(handle&&cookies);
  const approve=await post('/authorize',form({handle,decision}),{...browser,cookie:cookies,origin});
  assert.equal(approve.status,303,'approve status');
  assert.equal(approve.headers.get('content-type'),'text/html; charset=utf-8');
  const callback=new URL(approve.headers.get('location'));
  assert.equal(callback.href.split('?')[0],redirect);
  assert.equal(callback.searchParams.get('state'),state);
  assert.equal(callback.hash,'');
  if(forChatgpt)assert.equal(callback.searchParams.get('iss'),origin,'RFC 9207 exact issuer in success or denial');
  else assert.ok(callback.searchParams.get('iss')===null||callback.searchParams.get('iss')===origin);
  if(decision==='deny'){assert.equal(callback.searchParams.get('error'),'access_denied');assert.equal(callback.searchParams.get('code'),null);assert.deepEqual(await grantKeys(),previous);return;}
  const code=callback.searchParams.get('code');assert.ok(code);
  const trade={grant_type:'authorization_code',code,client_id:c.client_id,redirect_uri:redirect,
    resource:target,code_verifier:verifier};
  const response=await post('/oauth/token',form(trade));
  assert.equal(response.status,200,'code exchange status');
  const tokens=await response.json();assert.equal(typeof tokens.access_token,'string');
  assert.equal(tokens.token_type.toLowerCase(),'bearer');
  assert.equal(tokens.expires_in,900);
  assert.deepEqual(tokens.scope.split(/\s+/).sort(),scope.split(/\s+/).sort());
  if(tokens.resource!==undefined)assert.equal(tokens.resource,target);
  const added=[...await grantKeys()].filter(key=>!previous.has(key));assert.equal(added.length,1);
  const record=await grantRecord(added[0]),offline=scope.split(/\s+/).includes('offline_access');
  assert.equal(typeof tokens.refresh_token,offline?'string':'undefined');
  const remaining=record.expiresAt-Math.floor(Date.now()/1000),ttl=offline?7*24*60*60:900;
  assert.ok(remaining<=ttl&&remaining>=ttl-10,'fixed grant expiry');
  return {clientId:c.client_id,...tokens,grantKey:added[0],expiresAt:record.expiresAt};
 }
 async function connect(token,target=resource) {
  const client=new Client({name:'synthetic-owner-sdk',version:'1.0.0'});
  const t=new StreamableHTTPClientTransport(new URL(target),{fetch:async(address,init)=>{
   const request=new Request(address,init);assert.equal(request.url,target);
   request.headers.set('authorization','Bearer '+token);
   return w.fetch(target,{method:request.method,headers:Object.fromEntries(request.headers),...(request.body?{body:await request.arrayBuffer()}:{})});
  }});
  await client.connect(t);
  return {client,call:(name,args)=>client.callTool({name,arguments:args})};
 }
 if(chatgpt){
   await grant('mcp:read mcp:create',400,false,true);
   await grant('mcp:read mcp:metadata',400,false,true);
   await grant('mcp:read mcp:propose',400,false,true);
   await grant('native:read',400,true,true);
   await grant('mcp:read mcp:analytics',200,false,true,'deny');
 }
 const read=await grant('mcp:read offline_access'),ro=await connect(read.access_token);
 try{
  const listing=await ro.client.listTools();
  assert.equal(listing.tools.length,7);
  assert.ok(!listing.tools.some(t=>t.name==='create_short_link'));
  const recent=await ro.call('list_recent_links',{});
  assert.deepEqual(recent.structuredContent,{items:[],more:false});
 }finally{await ro.client.close()}
 // Standard refresh must preserve exact resource and granted scope.
 assert.equal(typeof read.refresh_token,'string');
 const renewed=await post('/oauth/token',form({grant_type:'refresh_token',refresh_token:read.refresh_token,client_id:read.clientId,resource}));
 assert.equal(renewed.status,200);
 const refreshed=await renewed.json();
 assert.notEqual(refreshed.refresh_token,read.refresh_token);
 assert.equal((await grantRecord(read.grantKey)).expiresAt,read.expiresAt);
 await grant('mcp:read');
 const rr=await connect(refreshed.access_token);
 try{assert.equal((await rr.client.listTools()).tools.length,7);}finally{await rr.client.close()}
 const expiredRead=await grantRecord(read.grantKey);
 await kv.put(read.grantKey,JSON.stringify({...expiredRead,expiresAt:Math.floor(Date.now()/1000)-1}));
 const mcpExpiry=await post('/oauth/token',form({grant_type:'refresh_token',refresh_token:refreshed.refresh_token,client_id:read.clientId,resource}));
 assert.equal(mcpExpiry.status,400);assert.equal((await mcpExpiry.json()).error,'invalid_grant');
 const write=await grant('mcp:read mcp:create offline_access'),rw=await connect(write.access_token);
 try{
  const tools=await rw.client.listTools();assert.equal(tools.tools.length,9);
  const input={destinationUrl:'https://destination.test/fixture',slug:'synthetic-stage',title:'新年の合成案内',idempotencyKey:'fixture-proof-1'};
  const first=await rw.call('create_short_link',input);
  assert.equal(first.structuredContent?.link?.shortUrl,'https://short.test/synthetic-stage');
  assert.deepEqual(await rw.call('create_short_link',input),first);
  const result=await rw.call('search_links',{query:'合成'});
  assert.equal(result.structuredContent.items.length,1);
  const id=result.structuredContent.items[0].id;
  const detail=await rw.call('get_link',{id});
  assert.equal((await rw.call('search_links',{query:detail.structuredContent.shortUrl})).structuredContent.items[0].id,id);
  const folders=await rw.call('list_folders',{parentId:null,query:'Synthetic folder'});
  assert.deepEqual(folders.structuredContent.items,[{id:folderId,name:'Synthetic folder',parentId:null}]);
  const qr=await rw.call('generate_qr_code',{id});
  assert.equal(decodeQR(qr.content.find(x=>x.type==='image')),detail.structuredContent.shortUrl);
  const hop=await r.fetch(detail.structuredContent.shortUrl,{redirect:'manual'});
  assert.equal(hop.status,302);assert.equal(hop.headers.get('location'),input.destinationUrl);
  // New scopes are explicitly consented, never inherited by the existing
  // nine-tool grant. This is a complete owner-Web approval flow on fake data.
  if(withWeb){
   const full=await grant('mcp:read mcp:create mcp:propose mcp:analytics offline_access'),managed=await connect(full.access_token);
   const web=await mf.getWorker('admin'),proof=jwt({audience:bindings.WEB_ACCESS_AUDIENCE});
   const webHeaders={cookie:'CF_Authorization='+proof,'cf-access-jwt-assertion':proof,'X-Shoug-Web':'1','sec-fetch-site':'same-origin'};
   const webGet=path=>web.fetch(bindings.ADMIN_ORIGIN+path,{headers:webHeaders});
   const csrfResponse=await webGet('/internal/api/csrf');assert.equal(csrfResponse.status,200);
   const csrf=(await csrfResponse.json()).token;
   const webPost=(id,decision,authenticated=true)=>web.fetch(bindings.ADMIN_ORIGIN+'/internal/api/approvals/'+id+'/'+decision,
     {method:'POST',headers:{...webHeaders,origin:bindings.ADMIN_ORIGIN,...(authenticated?{'X-CSRF-Token':csrf}:{})}});
   const propose=async(key,revision,change)=>{const result=await managed.call('propose_link_change',{id,revision,idempotencyKey:key,change});assert.equal(!!result.isError,false);return result.structuredContent;};
   const status=async actionId=>(await managed.call('get_pending_action',{actionId})).structuredContent;
   const current=async()=>(await managed.call('get_link_settings',{id})).structuredContent;
   try{
    const available=(await managed.client.listTools()).tools;
    assert.equal(available.length,19);
    const chartTool=available.find(t=>t.name==='show_analytics_dashboard');
    assert.equal(chartTool?._meta?.ui?.resourceUri,'ui://shoug-link/analytics-dashboard.html');
    assert.equal(chartTool?.annotations?.readOnlyHint,true);
    const resources=await managed.client.listResources();
    assert.deepEqual(resources.resources.map(r=>r.uri).sort(),['ui://shoug-link/analytics-dashboard.html','ui://shoug-link/approval-card.html']);
    const view=await managed.client.readResource({uri:'ui://shoug-link/analytics-dashboard.html'});
    assert.equal(view.contents[0].mimeType,'text/html;profile=mcp-app');
    assert.ok(view.contents[0].text.includes('Shoug Link アクセス分析'));
    assert.deepEqual(view.contents[0]._meta.ui.csp.connectDomains,[]);
    assert.ok(!JSON.stringify(view).includes(full.access_token));
    const card=await managed.client.readResource({uri:'ui://shoug-link/approval-card.html'});
    assert.equal(card.contents[0].mimeType,'text/html;profile=mcp-app');
    assert.ok(!JSON.stringify(card).includes(full.access_token));
    assert.deepEqual(card.contents[0]._meta.ui.csp.connectDomains,[]);
    assert.equal(available.find(x=>x.name==='propose_link_change')._meta.ui.resourceUri,'ui://shoug-link/approval-card.html');
    assert.equal(available.find(x=>x.name==='show_pending_approval').annotations.readOnlyHint,true);
    await assert.rejects(()=>rw.client.readResource({uri:'ui://shoug-link/approval-card.html'}));
    await assert.rejects(()=>managed.client.readResource({uri:'ui://unrelated/test.html'}));
    await assert.rejects(()=>rw.client.readResource({uri:'ui://shoug-link/analytics-dashboard.html'}));
    assert.equal((await rw.client.listTools()).tools.length,9);
    const edit={kind:'edit',patch:{title:'Updated synthetic link',destinationUrl:'https://destination.test/changed?fixture=private',folderId,tagIds:[tagId],startsAt:null,expiresAt:null,isFavorite:true}};
    const p=await propose('approval-edit-001',1,edit);assert.equal(p.status,'pending');assert.equal((await current()).revision,1);
    const previewResult=await managed.call('get_pending_action_preview',{actionId:p.actionId});
    assert.equal(!!previewResult.isError,false);
    assert.equal(previewResult.structuredContent.receipt.actionId,p.actionId);
    assert.equal(previewResult.structuredContent.receipt.status,'pending');
    assert.ok(!JSON.stringify(previewResult.structuredContent).includes('fixture=private'));
    assert.ok(!JSON.stringify(previewResult.structuredContent).includes(input.destinationUrl));
    assert.ok(!JSON.stringify(previewResult.structuredContent).includes(edit.patch.destinationUrl));
    const shown=await managed.call('show_pending_approval',{actionId:p.actionId});
    assert.deepEqual(shown.structuredContent,previewResult.structuredContent);
    assert.deepEqual(await propose('approval-edit-001',1,edit),p);
    const conflict=await managed.call('propose_link_change',{id,revision:1,idempotencyKey:'approval-edit-001',change:{kind:'status',status:'paused'}});assert.ok(conflict.isError);
    assert.equal((await webGet('/approvals/'+p.actionId)).status,200);
    const details=await webGet('/internal/api/approvals/'+p.actionId);assert.equal(details.status,200);
    const preview=await details.json();assert.equal(preview.before.destinationUrl,input.destinationUrl);assert.equal(preview.after.destinationUrl,edit.patch.destinationUrl);
    assert.equal(preview.after.folder.name,'Synthetic folder');assert.equal(preview.after.tags[0].name,'Synthetic tag');
    assert.equal((await webPost(p.actionId,'approve',false)).status,403);assert.equal((await current()).revision,1);
    assert.equal((await send('/internal/api/approvals/'+p.actionId,{headers:{authorization:'Bearer '+full.access_token}})).status,404);
    // Fault-inject a suppressed approval-consumption statement into only the
    // synthetic database. The transaction must roll back every link effect.
    await q("CREATE TRIGGER fixture_block_approval BEFORE UPDATE OF status ON pending_actions WHEN NEW.status='applied' BEGIN SELECT RAISE(IGNORE); END").run();
    const failedApproval=await webPost(p.actionId,'approve');assert.notEqual(failedApproval.status,200);
    assert.equal((await current()).revision,1);assert.equal((await status(p.actionId)).status,'pending');
    assert.equal((await q('SELECT count(*) AS c FROM link_versions WHERE link_id=?',id).first()).c,1);
    await q('DROP TRIGGER fixture_block_approval').run();
    const [a,b]=await Promise.all([webPost(p.actionId,'approve'),webPost(p.actionId,'approve')]);
    assert.equal(a.status,200);assert.equal(b.status,200);assert.equal((await a.json()).status,'applied');assert.equal((await b.json()).status,'applied');
    const firstEdit=await current();assert.equal(firstEdit.revision,2);assert.equal(firstEdit.title,edit.patch.title);assert.equal(firstEdit.folderId,folderId);assert.deepEqual(firstEdit.tagIds,[tagId]);
    assert.ok(!JSON.stringify(firstEdit).includes('fixture=private'));assert.equal(firstEdit.destinationHostname,'destination.test');
    assert.equal((await status(p.actionId)).appliedRevision,2);
    const terminal=(await managed.call('get_pending_action_preview',{actionId:p.actionId})).structuredContent;
    assert.equal(terminal.receipt.status,'applied');assert.equal(terminal.target,null);assert.deepEqual(terminal.changes,[]);
    assert.equal((await q('SELECT count(*) AS c FROM link_versions WHERE link_id=?',id).first()).c,2);
    assert.equal((await q('SELECT payload_json FROM pending_actions WHERE id=?',p.actionId).first()).payload_json,null);
    const changed=await r.fetch(detail.structuredContent.shortUrl,{redirect:'manual'});assert.equal(changed.status,302);assert.equal(changed.headers.get('location'),edit.patch.destinationUrl);

    const reject=await propose('approval-reject-001',2,{kind:'status',status:'paused'});
    assert.equal((await (await webPost(reject.actionId,'reject')).json()).status,'rejected');
    assert.equal((await (await webPost(reject.actionId,'approve')).json()).status,'rejected');assert.equal((await current()).revision,2);
    const stale=await propose('approval-stale-001',2,{kind:'edit',patch:{title:'Never applied'}});
    const pause=await propose('approval-pause-001',2,{kind:'status',status:'paused'});
    assert.equal((await (await webPost(pause.actionId,'approve')).json()).status,'applied');assert.equal((await current()).status,'paused');
    assert.equal((await (await webPost(stale.actionId,'approve')).json()).status,'stale');
    assert.equal((await current()).revision,3);assert.equal((await current()).title,edit.patch.title);
    const trash=await propose('approval-trash-001',3,{kind:'trash'});
    assert.equal((await (await webPost(trash.actionId,'approve')).json()).status,'applied');
    const trashed=(await managed.call('list_trash',{query:detail.structuredContent.shortUrl})).structuredContent.items.find(x=>x.id===id);
    assert.equal(trashed.status,'deleted');assert.equal(trashed.revision,4);assert.equal(trashed.priorStatus,'paused');
    assert.ok((await rw.call('get_link',{id})).isError);
    const restore=await propose('approval-restore-001',4,{kind:'restore'});
    assert.equal((await (await webPost(restore.actionId,'approve')).json()).status,'applied');assert.equal((await current()).status,'paused');
    const resume=await propose('approval-resume-001',5,{kind:'status',status:'active'});
    assert.equal((await (await webPost(resume.actionId,'approve')).json()).status,'applied');assert.equal((await current()).revision,6);
    assert.equal((await r.fetch(detail.structuredContent.shortUrl,{redirect:'manual'})).status,302);
    const expiredAction=await propose('approval-expire-001',6,{kind:'status',status:'paused'});
    await q('UPDATE pending_actions SET created_at=1,expires_at=2 WHERE id=?',expiredAction.actionId).run();
    assert.equal((await (await webPost(expiredAction.actionId,'approve')).json()).status,'expired');assert.equal((await current()).revision,6);
    const revokedAction=await propose('approval-revoke-001',6,{kind:'status',status:'paused'});
    await q("DELETE FROM principal_permissions WHERE permission='links:update'").run();
    assert.equal((await webPost(revokedAction.actionId,'approve')).status,403);assert.ok((await managed.call('get_pending_action_preview',{actionId:revokedAction.actionId})).isError);assert.equal((await current()).revision,6);
    await q("INSERT INTO principal_permissions VALUES ('owner','links:update',123)").run();
    assert.equal((await (await webPost(revokedAction.actionId,'reject')).json()).status,'rejected');
    // A later, separately consented metadata grant is the only direct
    // editing path. Reuse the same link to verify its public route is stable.
    const directGrant=await grant('mcp:read mcp:create mcp:propose mcp:metadata mcp:analytics offline_access');
    const direct=await connect(directGrant.access_token);
    try{
      const tools=(await direct.client.listTools()).tools;
      assert.equal(tools.length,20);
      const metadata=tools.find(x=>x.name==='update_link_metadata');
      assert.equal(metadata.annotations.readOnlyHint,false);
      assert.equal(metadata.annotations.idempotentHint,true);
      assert.equal(metadata.annotations.destructiveHint,false);
      assert.equal((await managed.client.listTools()).tools.length,19);
      assert.equal((await rw.client.listTools()).tools.length,9);
      const input={id,revision:6,idempotencyKey:'metadata-direct-001',patch:{title:'Direct metadata fixture',isFavorite:false,folderId:null,tagIds:[]}};
      // Test the same strict schema and scope at the actual RPC endpoint;
      // an older grant must not gain this new operation.
      const rawCall=async (access_token,arguments_)=>{
        const response=await post('/mcp',{jsonrpc:'2.0',id:31,method:'tools/call',params:{name:'update_link_metadata',arguments:arguments_}},
          {authorization:'Bearer '+access_token,accept:'application/json'});
        assert.equal(response.status,200);
        return response.json();
      };
      for(const token of [write.access_token,full.access_token]){
        const blocked=await rawCall(token,input);
        assert.ok(blocked.error||blocked.result?.isError);
      }
      for(const patch of [{destinationUrl:'https://destination.test/no'},{slug:'forbidden'},{startsAt:null},
        {expiresAt:null},{status:'paused'},{deleted:true},{description:'no'},{password:'no'},{}, {title:'mixed',destinationUrl:'https://destination.test/no'}]){
        const blocked=await rawCall(directGrant.access_token,{...input,patch});
        assert.ok(blocked.error||blocked.result?.isError);
      }
      assert.equal((await current()).revision,6);
      const [first,result]=await Promise.all([direct.call('update_link_metadata',input),direct.call('update_link_metadata',input)]);
      assert.equal(!!first.isError,false);assert.deepEqual(first.structuredContent,result.structuredContent);
      assert.equal(first.structuredContent.revision,7);
      assert.equal(first.structuredContent.shortUrl,detail.structuredContent.shortUrl);
      assert.deepEqual((await direct.call('update_link_metadata',input)).structuredContent,first.structuredContent);
      const edited=await current();
      assert.equal(edited.title,input.patch.title);assert.equal(edited.folderId,null);assert.deepEqual(edited.tagIds,[]);
      assert.equal(edited.isFavorite,false);assert.equal(edited.revision,7);assert.equal(edited.status,'active');
      assert.equal(edited.destinationHostname,'destination.test');assert.equal(edited.startsAt,null);assert.equal(edited.expiresAt,null);
      const rel=await r.fetch(detail.structuredContent.shortUrl,{redirect:'manual'});assert.equal(rel.status,302);
      // Previous exact destination, including query, remains unchanged.
      assert.equal(rel.headers.get('location'),edit.patch.destinationUrl);
      assert.equal((await q('SELECT count(*) AS c FROM link_versions WHERE link_id=?',id).first()).c,7);
      // Conflict under same key with a different body, and CAS conflict
      // under another key with stale revision; no additional mutation.
      assert.ok((await direct.call('update_link_metadata',{...input,patch:{title:'conflict'}})).isError);
      assert.ok((await direct.call('update_link_metadata',{...input,idempotencyKey:'metadata-stale-002'})).isError);
      const next={...input,revision:7,idempotencyKey:'metadata-denied-003',patch:{title:'denied'}};
      await q("DELETE FROM principal_permissions WHERE permission='links:update'").run();
      assert.ok((await direct.call('update_link_metadata',next)).isError);
      await grant('mcp:read mcp:metadata',403);
      await q("INSERT INTO principal_permissions VALUES ('owner','links:update',123)").run();
      assert.equal((await current()).revision,7);
      // High-impact operations still require a separately authenticated
      // Web approval even with the new full metadata grant.
      const p=await direct.call('propose_link_change',{id,revision:7,idempotencyKey:'approval-after-metadata',change:{kind:'status',status:'paused'}});
      assert.equal(p.structuredContent.status,'pending');
      assert.equal((await current()).status,'active');assert.equal((await current()).revision,7);
      assert.equal((await webPost(p.structuredContent.actionId,'approve',false)).status,403);
      assert.equal((await (await webPost(p.structuredContent.actionId,'reject')).json()).status,'rejected');
      assert.equal((await current()).status,'active');
    }finally{await direct.client.close();}
    console.log('Direct metadata: strict fields, explicit separate scope, old nine-tool grant and prior sixteen operations plus read-only dashboard, verified owner permissions, atomic CAS+idempotent replay, unchanged redirect and Web-only impacting approval PASS');
    if(stage){
      // Separate ChatGPT management audience: old grants cannot access or
      // silently inherit management, and the browser callback stays fixed.
      const mg=await grant('mcp:read mcp:create mcp:propose mcp:metadata mcp:analytics offline_access',200,false,true,'approve',true);
      const app=await connect(mg.access_token,managementResource);
      try{
        assert.equal((await app.client.listTools()).tools.length,20);
        const bare={jsonrpc:'2.0',id:3,method:'tools/list'};
        assert.equal((await post('/mcp/manage',bare,{authorization:'Bearer '+full.access_token})).status,401);
        assert.equal((await post('/mcp',bare,{authorization:'Bearer '+mg.access_token})).status,401);
        assert.equal((await send('/api/v1/session',{headers:{authorization:'Bearer '+mg.access_token}})).status,401);
        const currentSettings=(await app.call('get_link_settings',{id})).structuredContent;
        assert.equal(currentSettings.revision,7);
        const metadata=await app.call('update_link_metadata',{id,revision:7,idempotencyKey:'manage-resource-direct-001',patch:{title:'ChatGPT management synthetic'}});
        assert.equal(metadata.structuredContent.revision,8);
        const p=await app.call('propose_link_change',{id,revision:8,idempotencyKey:'manage-resource-pause-001',change:{kind:'status',status:'paused'}});
        assert.equal(p.structuredContent.status,'pending');const actionId=p.structuredContent.actionId;
        assert.equal((await q('SELECT resource FROM pending_actions WHERE id=?',actionId).first()).resource,managementResource);
        assert.equal((await app.call('get_pending_action',{actionId})).structuredContent.status,'pending');
        assert.ok((await managed.call('get_pending_action',{actionId})).isError);
        assert.ok((await managed.call('get_pending_action_preview',{actionId})).isError);
        const shown=await app.call('show_pending_approval',{actionId});assert.equal(shown.structuredContent.receipt.actionId,actionId);
        assert.equal((await current()).status,'active');
        assert.equal((await webPost(actionId,'approve',false)).status,403);
        assert.equal((await (await webPost(actionId,'approve')).json()).status,'applied');
        assert.equal((await app.call('get_pending_action',{actionId})).structuredContent.appliedRevision,9);
        assert.equal((await current()).status,'paused');
        const resume=await app.call('propose_link_change',{id,revision:9,idempotencyKey:'manage-resource-resume-001',change:{kind:'status',status:'active'}});
        assert.equal((await (await webPost(resume.structuredContent.actionId,'approve')).json()).status,'applied');
        assert.equal((await current()).status,'active');
        assert.equal((await r.fetch(detail.structuredContent.shortUrl,{redirect:'manual'})).headers.get('location'),edit.patch.destinationUrl);
      }finally{await app.client.close();}
      console.log('Separate ChatGPT management resource: static schemas only, exact audience and old-grant isolation, direct metadata, owner-Web approval and readback PASS');
    }
    // Real separate Analytics D1: only a synthetic aggregate is introduced.
    const date=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
    await analytics.batch([analytics.prepare("INSERT INTO analytics_rollup_runs VALUES ('fixture',1,2,'complete',1,2)"),
      analytics.prepare("INSERT INTO analytics_quality VALUES (?,'complete',0,2,'fixture')").bind(date),
      analytics.prepare('INSERT INTO analytics_daily VALUES (?,?,3,0,NULL)').bind(date,id)]);
    const period={from:date,through:date};
    const overview=(await managed.call('get_analytics_overview',period)).structuredContent;assert.equal(overview.daily[0].clicks,3);
    if(chatgpt){
      const cloud=await grant('mcp:read mcp:analytics offline_access',200,false,true),connected=await connect(cloud.access_token);
      try{
        const descriptors=(await connected.client.listTools()).tools;
        assert.equal(descriptors.length,11);
        assert.ok(descriptors.every(t=>t.annotations.readOnlyHint));
        const summary=await connected.call('show_analytics_dashboard',period);
        assert.deepEqual(summary.structuredContent,overview);
        const ui=await connected.client.readResource({uri:'ui://shoug-link/analytics-dashboard.html'});
        assert.equal(ui.contents[0].mimeType,'text/html;profile=mcp-app');
        await assert.rejects(()=>connected.call('create_short_link',input));
        const expanded=await post('/oauth/token',form({grant_type:'refresh_token',refresh_token:cloud.refresh_token,client_id:cloud.clientId,resource,scope:'mcp:read mcp:analytics mcp:create offline_access'}));
        // Official Provider intersects a requested refresh scope with the
        // existing grant. Even a successful refresh cannot add permission.
        assert.equal(expanded.status,200);const narrowed=await expanded.json();
        assert.deepEqual(narrowed.scope.split(/\s+/).sort(),['mcp:analytics','mcp:read','offline_access']);
        const narrowedClient=await connect(narrowed.access_token);
        try{assert.equal((await narrowedClient.client.listTools()).tools.length,11);await assert.rejects(()=>narrowedClient.call('create_short_link',input));}finally{await narrowedClient.client.close();}
        const renewedChatgpt=await post('/oauth/token',form({grant_type:'refresh_token',refresh_token:narrowed.refresh_token,client_id:cloud.clientId,resource}));
        assert.equal(renewedChatgpt.status,200);
        assert.equal((await grantRecord(cloud.grantKey)).expiresAt,cloud.expiresAt);
      }finally{await connected.client.close();}
      console.log('ChatGPT exact fixed DCR callback and RFC 9207 success/denial, analytics-only consent, static discovery, anonymous data denial, authenticated MCP Apps and refresh PASS');
    }
    const own=(await managed.call('get_link_analytics',{...period,id})).structuredContent;assert.equal(own.link.id,id);assert.equal(own.daily[0].clicks,3);
    const top=(await managed.call('get_top_links',{...period,limit:1})).structuredContent;assert.equal(top.links[0].id,id);assert.equal(top.links[0].clicks,3);
    const dashboard=await managed.call('show_analytics_dashboard',period);
    assert.deepEqual(dashboard.structuredContent,overview);
    assert.ok(dashboard.content[0].text.includes('3件'));
    const linkDashboard=await managed.call('show_analytics_dashboard',{...period,id});
    assert.deepEqual(linkDashboard.structuredContent,own);
    await q("DELETE FROM principal_permissions WHERE permission='analytics:read'").run();
    assert.ok((await managed.call('get_analytics_overview',period)).isError);
    assert.ok((await managed.call('show_analytics_dashboard',period)).isError);
    assert.equal((await rw.client.listTools()).tools.length,9);
   }finally{await managed.client.close();}
   console.log('Owner-only Web approval: edit/classification, reject, pause, stale, trash/restore, resume, expiry, revocation and atomic replay; separate analytics and old grants PASS');
  }
  // One provider, two independent grants, clients and resource audiences.
  const nativeMeta=await (await send('/.well-known/oauth-protected-resource/api/v1')).json();
  assert.equal(nativeMeta.resource,nativeResource);
  await grant('native:read mcp:metadata',400,true);
  await grant('native:read',200,true);
  const nativeRead=await grant('native:read offline_access',200,true);
  const na={authorization:'Bearer '+nativeRead.access_token};
  assert.equal((await send('/api/v1/session')).status,401);
  assert.equal((await send('/api/v1/session',{headers:{authorization:'Bearer '+read.access_token}})).status,401);
  assert.equal((await post('/mcp',{jsonrpc:'2.0',id:9,method:'tools/list'},na)).status,401);
  const session=await send('/api/v1/session',{headers:na});
  assert.equal(session.status,200);
  assert.deepEqual(await session.json(),{ok:true});
  assert.equal((await post('/api/v1/links',{destinationUrl:'https://destination.test/private'},{...na,'idempotency-key':'native-forbidden-1'})).status,403);
  const nativeRefresh=await post('/oauth/token',form({grant_type:'refresh_token',refresh_token:nativeRead.refresh_token,client_id:nativeRead.clientId,resource:nativeResource}));
  assert.equal(nativeRefresh.status,200);
  const rotatedNative=await nativeRefresh.json();assert.notEqual(rotatedNative.refresh_token,nativeRead.refresh_token);
  assert.equal((await grantRecord(nativeRead.grantKey)).expiresAt,nativeRead.expiresAt);
  // Simulate the expiry of that synthetic grant without waiting seven days.
  const expired=await grantRecord(nativeRead.grantKey);
  await kv.put(nativeRead.grantKey,JSON.stringify({...expired,expiresAt:Math.floor(Date.now()/1000)-1}));
  const expiry=await post('/oauth/token',form({grant_type:'refresh_token',refresh_token:rotatedNative.refresh_token,client_id:nativeRead.clientId,resource:nativeResource}));
  assert.equal(expiry.status,400);assert.equal((await expiry.json()).error,'invalid_grant');
  const nativeWrite=await grant('native:read native:create offline_access',200,true);
  const nwh={authorization:'Bearer '+nativeWrite.access_token,'idempotency-key':'native-fixture-1'};
  const payload={destinationUrl:'https://destination.test/native',slug:'native-fixture',title:'iOS 合成案内'};
  const created=await post('/api/v1/links',payload,nwh);
  assert.equal(created.status,201);
  const n=await created.json();
  assert.equal(n.shortUrl,'https://short.test/native-fixture');
  const replay=await post('/api/v1/links',payload,nwh);
  assert.equal(replay.status,201);assert.equal((await replay.json()).id,n.id);
  const listed=await send('/api/v1/links?q=iOS',{headers:nwh});
  assert.equal(listed.status,200);assert.equal((await listed.json()).items[0].id,n.id);
  const nd=await send('/api/v1/links/'+n.id,{headers:nwh});
  assert.equal(nd.status,200);assert.equal((await nd.json()).id,n.id);
  const nhop=await r.fetch(n.shortUrl,{redirect:'manual'});
  assert.equal(nhop.status,302);assert.equal(nhop.headers.get('location'),payload.destinationUrl);
  assert.equal((await send('/api/v1/links/'+n.id+'/versions',{headers:nwh})).status,400);
  const nRevoke=await post('/oauth/token',form({token:nativeWrite.refresh_token,token_type_hint:'refresh_token',client_id:nativeWrite.clientId}));
  assert.equal(nRevoke.status,200);
  assert.equal((await send('/api/v1/session',{headers:nwh})).status,401);
  const nr=await post('/oauth/token',form({grant_type:'refresh_token',refresh_token:nativeWrite.refresh_token,client_id:nativeWrite.clientId,resource:nativeResource}));
  assert.equal(nr.status,400);
  await q("DELETE FROM principal_permissions WHERE permission='links:read'").run();
  assert.equal((await rw.call('get_link',{id})).isError,true);
  await grant('mcp:read',403);
  assert.equal((await q('SELECT count(*) AS c FROM links').first()).c,2);
 }finally{await rw.client.close()}
 const revoke=await post('/oauth/token',form({token:write.refresh_token,token_type_hint:'refresh_token',client_id:write.clientId}));
 assert.equal(revoke.status,200);
 const rejected=await post('/mcp',{jsonrpc:'2.0',id:2,method:'tools/list'},{authorization:'Bearer '+write.access_token});
 assert.equal(rejected.status,401);
 const mr=await post('/oauth/token',form({grant_type:'refresh_token',refresh_token:write.refresh_token,client_id:write.clientId,resource}));
 assert.equal(mr.status,400);
 if(withWeb)console.log('Embedded Web and both independent named RPC entrypoints PASS');
 console.log('Official OAuth Provider E2E: Access-owner consent, DCR/PKCE, exact resource, Cookie-only rejection, read scope, create/replay/search/QR/redirect, DB permission revoke, fixed 7-day offline TTL and rotation/expiry/revoke, MCP/native resource separation, and disabled legacy external API PASS');
}finally{await mf.dispose();}
