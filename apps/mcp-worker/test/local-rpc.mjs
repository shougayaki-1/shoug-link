// Optional offline proof: use --bundles=<isolated scratch directory> with
// previously built ESM bundles and installed Miniflare. No deployment settings.
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {Client, StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {decodeQR} from './decode-qr.mjs';

const entry=process.argv[2];
if (!entry?.startsWith('/')) throw Error('Expected absolute local Miniflare entry');
const {Miniflare,Response}=await import(pathToFileURL(entry));
const arg=process.argv.slice(3).find(x=>x.startsWith('--bundles='))?.slice('--bundles='.length);
const root=pathToFileURL(resolve(arg??fileURLToPath(new URL('../',import.meta.url)))+'/');
const withWeb=process.argv.includes('--with-web');
const aud='c'.repeat(64),issuer='https://synthetic.cloudflareaccess.com';
const bindings={
  MCP_ENABLED:'true',MCP_CREATE_ENABLED:'true',MCP_ORIGIN:'https://tools.test',MCP_ACCESS_AUDIENCE:aud,
  ADMIN_ORIGIN:'https://admin.test',ACCESS_ISSUER:issuer,ACCESS_AUDIENCE:'a'.repeat(64),
  WEB_ACCESS_AUDIENCE:'b'.repeat(64),ACCESS_OWNER_SUBJECT:'synthetic-owner',
};
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const key={...publicKey.export({format:'jwk'}),kid:'synthetic-key',use:'sig',alg:'RS256'};
function assertion(audience) {
  const payload={iss:issuer,sub:bindings.ACCESS_OWNER_SUBJECT,exp:Math.floor(Date.now()/1000)+300,type:'app',aud:audience};
  const input=[{kid:key.kid,alg:key.alg},payload].map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
  return input+'.'+sign('RSA-SHA256',Buffer.from(input),privateKey).toString('base64url');
}

const lookedUp=new Set();
function isolated(name) {
  return {
    name,bindings,compatibilityDate:'2026-02-05',
    outboundService:async request=>{
      assert.equal(request.url,issuer+'/cdn-cgi/access/certs');
      lookedUp.add(name);
      return Response.json({keys:[key]});
    },
  };
}
const redirect=await readFile(new URL('redirect.js',root),'utf8');
const d1Databases={CORE_DB:'00000000-0000-4000-8000-000000000001'};
const mcp=await readFile(new URL('mcp.js',root),'utf8');
const admin=await readFile(new URL(withWeb?'direct.js':'admin.js',root),'utf8');
// A local service binding does not receive the edge-only Access context.
// Model just the Web audience for the synthetic Admin host. Both handlers
// must still verify real signatures independently against the fixture JWKS.
const adminModules=withWeb ? {
  bindings:{...bindings,WEB_API_ENABLED:'true',WEB_CSRF_SECRET:'d'.repeat(64)},
  modules:[
    {type:'ESModule',path:'web-edge.js',contents:`import web from './direct.js';
      export { McpAdmin } from './direct.js';
      export default {fetch(request,env) {
        if(new URL(request.url).origin!==env.ADMIN_ORIGIN) throw Error('unexpected test URL');
        return web.fetch(request,env,{access:{aud:env.WEB_ACCESS_AUDIENCE}});
      }};`},
    {type:'ESModule',path:'direct.js',contents:admin},
  ],
} : {modules:true,script:admin};
const mf=new Miniflare({
  host:'127.0.0.1',port:0,cf:false,d1Persist:false,
  workers:[
    {
      ...isolated('tools'),serviceBindings:{MCP_ADMIN:{name:'admin',entrypoint:'McpAdmin'}},
      modules:[
        // Model the platform-only edge context, never supply an identity or JWKS key.
        {type:'ESModule',path:'edge.js',contents:`import runtime from './mcp.js';
          export default {fetch(request,env) {
            // Miniflare forwards a loopback Host. Model the exact synthetic edge host.
            if(request.url!=='https://tools.test/mcp') throw Error('unexpected test URL');
            request=new Request(request);
            request.headers.set('host','tools.test');
            if ('CORE_DB' in env) throw Error('unexpected binding');
            return runtime.fetch(request,env,{access:{aud:env.MCP_ACCESS_AUDIENCE}});
          }}`},
        {type:'ESModule',path:'mcp.js',contents:mcp},
      ],
    },
    {
      ...isolated('admin'),...adminModules,
      d1Databases,
    },
    {
      name:'redirect',compatibilityDate:'2026-02-05',d1Databases,
      outboundService:async()=>{throw Error('Outbound destination requests must not occur');},
      modules:[
        {type:'ESModule',path:'redirect-edge.js',contents:`import redirect from './redirect.js';
          export default {fetch(request,env,ctx) {
            if (new URL(request.url).origin!=='https://short.test') throw Error('unexpected test URL');
            request=new Request(request); request.headers.set('host','short.test');
            return redirect.fetch(request,env,ctx);
          }};`},
        {type:'ESModule',path:'redirect.js',contents:redirect},
      ],
    },
  ],
});
try {
  const db=await mf.getD1Database('CORE_DB','admin');
  const statement=(sql,...args)=>db.prepare(sql).bind(...args);
  const migrations=new URL('migrations/',root);
  for(const file of (await readdir(migrations)).sort()) {
    const sql=(await readFile(new URL(file,migrations),'utf8')).replace(/^--.*$/gm,'').trim();
    await db.batch(sql.split(/\n(?=CREATE |ALTER TABLE )/).map(q=>statement(q)));
  }
  await db.batch([
    statement("INSERT INTO domains VALUES ('d1','short.test','active',1,123,123,123)"),
    statement("INSERT INTO principals VALUES ('p','owner',?,?,'Fixture',1,123,NULL)",issuer,bindings.ACCESS_OWNER_SUBJECT),
    statement("INSERT INTO principal_permissions VALUES ('p','links:read',123),('p','links:create',123)"),
  ]);
  const worker=await mf.getWorker('tools');
  const web=await mf.getWorker('admin');
  const document=(audience,path='/')=>{
    const jwt=assertion(audience);
    return web.fetch(bindings.ADMIN_ORIGIN+path,{headers:{'cf-access-jwt-assertion':jwt,cookie:'CF_Authorization='+jwt}});
  };
  if (withWeb) {
    assert.equal((await document(aud)).status,401);
    assert.equal((await document(bindings.ACCESS_AUDIENCE)).status,401);
    assert.equal((await document(bindings.WEB_ACCESS_AUDIENCE,'/mcp')).status,404);
    const page=await document(bindings.WEB_ACCESS_AUDIENCE);
    assert.equal(page.status,200);
    assert.match(page.headers.get('cache-control'),/no-store/);
    assert.match(await page.text(),/src="\/assets\/index-[\w-]+\.js"/);
  }
  const call=(name,args,audience=aud)=>worker.fetch(bindings.MCP_ORIGIN+'/mcp',{
    method:'POST',headers:{host:'tools.test','content-type':'application/json',accept:'application/json, text/event-stream',
      authorization:'Bearer oauth:synthetic.token','cf-access-jwt-assertion':assertion(audience)},
    body:JSON.stringify({jsonrpc:'2.0',method:'tools/call',id:1,params:{name,arguments:args}}),
  });
  const client=new Client({name:'shoug-link-owner-acceptance',version:'1.0.0'});
  const url=bindings.MCP_ORIGIN+'/mcp';
  // Only the synthetic edge and identity are substituted; MCP initialization,
  // tools/call, Worker routing, private RPC and product data handling stay real.
  const transport=new StreamableHTTPClientTransport(new URL(url),{fetch:async(address,init)=>{
    const request=new Request(address,init);
    assert.equal(request.url,url);
    request.headers.set('authorization','Bearer oauth:synthetic.token');
    request.headers.set('cf-access-jwt-assertion',assertion(aud));
    return worker.fetch(url,{method:request.method,headers:Object.fromEntries(request.headers),
      ...(request.body?{body:await request.arrayBuffer()}:{})});
  }});
  try {
    await client.connect(transport);
    const listed=await client.listTools();
    assert.ok(listed.tools.some(t=>t.name==='create_short_link' && t.title==='短縮リンクを発行'));
    const invoke=(name,args)=>client.callTool({name,arguments:args});
    const input={destinationUrl:'https://destination.test/?private=value',slug:'sample',title:'年始の案内',idempotencyKey:'example-1'};
    assert.equal((await call('create_short_link',input,bindings.ACCESS_AUDIENCE)).status,401);
    const first=await invoke('create_short_link',input);
    assert.equal(first.structuredContent?.link?.shortUrl,'https://short.test/sample');
    assert.deepEqual(await invoke('create_short_link',input),first);
    const found=await invoke('search_links',{query:'年始'});
    assert.equal(found.structuredContent.items.length,1);
    assert.equal(found.structuredContent.items[0].id,first.structuredContent.link.id);
    const args={id:found.structuredContent.items[0].id};
    const read=await invoke('get_link',args);
    assert.equal(read.structuredContent.shortUrl,first.structuredContent.link.shortUrl);
    const qr=await invoke('generate_qr_code',args);
    const scanned=decodeQR(qr.content.find(part=>part.type==='image'));
    assert.equal(scanned,read.structuredContent.shortUrl);
    const publicWorker=await mf.getWorker('redirect');
    const hop=await publicWorker.fetch(scanned,{redirect:'manual'});
    assert.equal(hop.status,302);
    assert.equal(hop.headers.get('location'),input.destinationUrl); // Never visit it.
    assert.doesNotMatch(JSON.stringify([first,read,qr]),/destination.test|private=value/);
    await statement("DELETE FROM principal_permissions WHERE permission='links:read'").run();
    assert.equal((await invoke('get_link',args)).isError,true);
    if (withWeb) assert.equal((await document(bindings.WEB_ACCESS_AUDIENCE)).status,403);
    assert.deepEqual(lookedUp,new Set(['tools','admin']));
    assert.deepEqual(await statement(`SELECT (SELECT count(*) FROM links) links,(SELECT count(*) FROM link_versions) versions,
      (SELECT count(*) FROM outbox_events) events,(SELECT count(*) FROM mcp_operation_logs) operations`).first(),
    {links:1,versions:1,events:1,operations:6});
    console.log('Local workerd: SDK → issue/replay → search → details → scan QR → public 302, then revoke; no external visits');
    if (withWeb) console.log('Embedded Web and named RPC coexist with distinct audiences and live permissions');
  } finally {await client.close();}
} finally {await mf.dispose();}
