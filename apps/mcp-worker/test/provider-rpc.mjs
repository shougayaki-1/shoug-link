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
const aud='c'.repeat(64),issuer='https://synthetic.cloudflareaccess.com',origin='https://tools.test',resource=origin+'/mcp',nativeResource=origin+'/api/v1';
const bindings={MCP_AUTH_MODE:'oauth-provider',MCP_ENABLED:'true',MCP_CREATE_ENABLED:'true',MCP_RULES_ENABLED:'false',NATIVE_ENABLED:'true',NATIVE_CREATE_ENABLED:'true',
 MCP_ORIGIN:origin,MCP_ACCESS_AUDIENCE:aud,ADMIN_ORIGIN:'https://admin.test',ACCESS_ISSUER:issuer,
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
      request=new Request(request);request.headers.set('host','admin.test');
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
        request=new Request(request); request.headers.set('host','tools.test');
        const mode=request.headers.get('x-synthetic-edge');request.headers.delete('x-synthetic-edge');
        const testCtx={waitUntil:promise=>ctx.waitUntil(promise),passThroughOnException:()=>ctx.passThroughOnException(),
          props:ctx.props,exports:ctx.exports,...(mode==='browser'?{access:{aud:env.MCP_ACCESS_AUDIENCE}}:{})};
        return runtime.fetch(request,env,testCtx);
      }};`},
   {type:'ESModule',path:'mcp.js',contents:await code('mcp.js')},
  ]},
 {name:'admin',compatibilityDate:'2026-02-05',d1Databases,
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
 await db.batch([
  q("INSERT INTO domains VALUES ('d1','short.test','active',1,123,123,123)"),
  q("INSERT INTO principals VALUES ('owner','owner',?,?,'Fixture',1,123,NULL)",issuer,bindings.ACCESS_OWNER_SUBJECT),
  q("INSERT INTO principal_permissions VALUES ('owner','links:read',123),('owner','links:create',123)"),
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
 const anonymous=await post('/mcp',{jsonrpc:'2.0',id:1,method:'tools/list'});
 assert.equal(anonymous.status,401);
 const m=await (await send('/.well-known/oauth-protected-resource/mcp')).json();
 assert.equal(m.resource,resource);
 const metadata=await (await send('/.well-known/oauth-authorization-server')).json();
 assert.equal(metadata.issuer,origin);
 assert.ok(metadata.code_challenge_methods_supported.includes('S256'));
 const browser={ 'x-synthetic-edge':'browser','cf-access-jwt-assertion':jwt() };
 assert.equal((await post('/mcp',{jsonrpc:'2.0',id:1,method:'tools/list'},{...browser,cookie:'CF_Authorization=fixture'})).status,403);
 const loopback='http://127.0.0.1:41382/callback',nativeCallback='org.shoug.link.staging:/oauth/callback';
 const form=(obj)=>new URLSearchParams(obj).toString();
 // Only the isolated synthetic KV is inspected to check the official
 // Provider's fixed grant expiry; no production KV or tokens are read/logged.
 const kv=await mf.getKVNamespace('OAUTH_KV','tools');
 const grantKeys=async()=>new Set((await kv.list({prefix:'grant:'})).keys.map(k=>k.name));
 const grantRecord=async key=>JSON.parse(await kv.get(key));
 async function grant(scope,consentStatus=200,native=false) {
  const previous=await grantKeys();
  const redirect=native?nativeCallback:loopback,target=native?nativeResource:resource;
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
  const allowedCallback=native?'org.shoug.link.staging:':new URL(redirect).origin;
  assert.ok(page.headers.get('content-security-policy').includes("form-action 'self' "+allowedCallback+';'));
  const html=await page.text(),cookies=page.headers.getSetCookie().map(s=>s.split(';',1)[0]).join('; ');
  const handle=/<input type="hidden" name="handle" value="([^"]+)"/.exec(html)?.[1];
  assert.ok(handle&&cookies);
  const approve=await post('/authorize',form({handle,decision:'approve'}),{...browser,cookie:cookies,origin});
  assert.equal(approve.status,303,'approve status');
  assert.equal(approve.headers.get('content-type'),'text/html; charset=utf-8');
  const callback=new URL(approve.headers.get('location'));
  assert.equal(callback.href.split('?')[0],redirect);
  assert.equal(callback.searchParams.get('state'),state);
  assert.equal(callback.hash,'');
  assert.ok(callback.searchParams.get('iss')===null||callback.searchParams.get('iss')===origin);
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
 async function connect(token) {
  const client=new Client({name:'synthetic-owner-sdk',version:'1.0.0'});
  const t=new StreamableHTTPClientTransport(new URL(resource),{fetch:async(address,init)=>{
   const request=new Request(address,init);assert.equal(request.url,resource);
   request.headers.set('authorization','Bearer '+token);
   return w.fetch(resource,{method:request.method,headers:Object.fromEntries(request.headers),...(request.body?{body:await request.arrayBuffer()}:{})});
  }});
  await client.connect(t);
  return {client,call:(name,args)=>client.callTool({name,arguments:args})};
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
  const qr=await rw.call('generate_qr_code',{id});
  assert.equal(decodeQR(qr.content.find(x=>x.type==='image')),detail.structuredContent.shortUrl);
  const hop=await r.fetch(detail.structuredContent.shortUrl,{redirect:'manual'});
  assert.equal(hop.status,302);assert.equal(hop.headers.get('location'),input.destinationUrl);
  // One provider, two independent grants, clients and resource audiences.
  const nativeMeta=await (await send('/.well-known/oauth-protected-resource/api/v1')).json();
  assert.equal(nativeMeta.resource,nativeResource);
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
