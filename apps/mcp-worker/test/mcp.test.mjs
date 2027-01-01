import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeQR} from './decode-qr.mjs';
import {Client,StreamableHTTPClientTransport} from '@modelcontextprotocol/client';
import {config,alternate,assertion,getKey,secretFree,setup,signed} from '../../admin-worker/test/fixture.mjs';
import {invokeMcp} from '../../admin-worker/dist/mcp.js';
import {serve} from '../dist/index.js';
import {mcpAccess} from '@shoug-link/access/mcp';

const aud='c'.repeat(64);
const origin='https://tools.test',url=origin+'/mcp';
const token=await signed({audience:aud});
const edge={access:{aud}};
const settings={
  ACCESS_ISSUER:config.issuer,ACCESS_OWNER_SUBJECT:config.ownerSubject,ADMIN_ORIGIN:config.origin,
  ACCESS_AUDIENCE:config.audience,WEB_ACCESS_AUDIENCE:'b'.repeat(64),
  MCP_ENABLED:'true',MCP_ORIGIN:origin,MCP_ACCESS_AUDIENCE:aud,
};
const writes={MCP_CREATE_ENABLED:'true'};
const item={...secretFree,slug:'demo',title:'Synthetic link',idempotencyKey:'demo-0001'};
const auth={authorization:'Bearer oauth:synthetic.opaque','cf-access-jwt-assertion':token};
const keys=['assertion','args','tool'];

test('the disabled legacy API needs no invented audience only in explicit Provider mode',()=>{
  const {ACCESS_AUDIENCE:api,...withoutApi}=settings;
  assert.equal(mcpAccess(withoutApi),null);
  assert.equal(mcpAccess({...withoutApi,ADMIN_API_ENABLED:'false'}),null);
  assert.equal(mcpAccess({...withoutApi,MCP_AUTH_MODE:'oauth-provider'}),null);
  assert.equal(mcpAccess({...withoutApi,MCP_AUTH_MODE:'oauth-provider',ADMIN_API_ENABLED:'true'}),null);
  const provider={...withoutApi,MCP_AUTH_MODE:'oauth-provider',ADMIN_API_ENABLED:'false'};
  assert.equal(mcpAccess(provider)?.audience,aud);
  assert.equal(mcpAccess({...provider,WEB_ACCESS_AUDIENCE:aud}),null);
  assert.equal(mcpAccess({...provider,WEB_ACCESS_AUDIENCE:undefined}),null);
  assert.equal(mcpAccess({...provider,ACCESS_AUDIENCE:aud}),null);
  assert.equal(mcpAccess({...provider,ACCESS_AUDIENCE:''}),null);
  assert.equal(mcpAccess({...provider,ACCESS_AUDIENCE:api})?.audience,aud);
});

const makeRequest=({headers={},path=url,body,method='POST'}={})=>new Request(path,{
  method,headers:{...auth,accept:'application/json, text/event-stream','content-type':'application/json',...headers},
  ...(method==='POST'?{body:body??JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}:{}),
});

function app(t,flags={},options={}) {
  const f=setup(t,options);
  const admin={...settings,...flags,CORE_DB:f.binding};
  const requests=[];
  const rpc=input=>invokeMcp(admin,input,getKey);
  const env={...settings,...flags,MCP_ADMIN:{invoke(input){requests.push(input);return rpc(input);}}};
  return {...f,env,admin,requests,rpc};
}

async function connect(t,env,options={}) {
  const transport=new StreamableHTTPClientTransport(new URL(url),{
    fetch:async(address,init)=>{
      const request=new Request(address,init);
      for(const [name,value] of Object.entries(auth))request.headers.set(name,value);
      const response=await serve(request,env,edge,getKey);
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.equal(response.headers.has('mcp-session-id'),false);
      return response;
    },
  });
  const client=new Client({name:'synthetic-client',version:'1.0.0'},options);
  t.after(()=>client.close());
  await client.connect(transport);
  return {client,call:(name,args={})=>client.callTool({name,arguments:args})};
}

test('official Streamable HTTP client negotiates a stateless, read-only by default tool surface',async t=>{
  const f=app(t);
  const {client,call}=await connect(t,f.env);
  const {tools}=await client.listTools();
  assert.deepEqual(tools.map(tool=>tool.name).sort(),['generate_qr_code','get_link','get_link_history','list_folders',
    'list_recent_links','list_tags','search_links']);
  assert.ok(tools.every(tool=>tool.annotations.readOnlyHint && !tool.annotations.destructiveHint));
  assert.equal(tools.find(tool=>tool.name==='generate_qr_code').title,'QRコードを表示');
  assert.deepEqual(Object.keys(tools.find(tool=>tool.name==='generate_qr_code').outputSchema.properties).sort(),
    ['id','shortUrl','slug']);
  const result=await call('list_recent_links');
  assert.deepEqual(result.structuredContent,{items:[],more:false});
  assert.equal(f.requests.length,1);
  assert.deepEqual(Object.keys(f.requests[0]).sort(),keys.sort());
  assert.equal(f.requests[0].assertion,token);
  assert.equal(JSON.stringify(f.requests).includes(auth.authorization),false);
});

test('dedicated Access configuration, exact URL, edge AUD, owner and JWT are all mandatory',async t=>{
  const {env,requests,rpc,get}=app(t);
  for(const mutation of [
    {MCP_ENABLED:undefined},{MCP_ENABLED:'TRUE'},{ADMIN_ORIGIN:origin},{MCP_ORIGIN:'https://dev.workers.dev'},
    {MCP_ORIGIN:'https://dev.pages.dev'},{MCP_ORIGIN:origin+'/'},{MCP_ORIGIN:'http://tools.test'},
    {WEB_ACCESS_AUDIENCE:aud},{ACCESS_AUDIENCE:aud},{MCP_ADMIN:undefined},{WEB_ACCESS_AUDIENCE:undefined},
    {ACCESS_OWNER_SUBJECT:undefined},{ACCESS_ISSUER:'https://not-cloudflare.test'},
  ]) assert.equal((await serve(makeRequest(),{...env,...mutation},edge,getKey)).status,503);
  for(const context of [undefined,{}, {access:{aud:config.audience}}]) {
    assert.equal((await serve(makeRequest(),env,context,getKey)).status,401);
  }
  for(const path of [origin+'/mcp?tool=bad',origin+'/mcp/',config.origin+'/mcp','http://tools.test/mcp']) {
    assert.equal((await serve(makeRequest({path}),env,edge,getKey)).status,404);
  }
  for(const options of [{audience:config.audience},{audience:[aud,config.audience]},{subject:'not-owner'},
      {type:'service'},{key:alternate.privateKey},{expires:'-1s'},{issuer:'https://another.cloudflareaccess.com'}]) {
    const bad=await signed({audience:aud,...options});
    const response=await serve(makeRequest({headers:{'cf-access-jwt-assertion':bad}}),env,edge,getKey);
    assert.equal(response.status,401);
    assert.equal(response.headers.get('www-authenticate'),'Bearer');
    assert.equal(await response.text(),'');
    assert.deepEqual(await rpc({assertion:bad,tool:'list_tags',args:{}}),{ok:false,reason:'denied'});
  }
  assert.equal((await get('/links',token)).status,401);
  assert.equal((await get('/links',assertion)).status,200);
  assert.equal(requests.length,0);
});

test('cross-origin, cookies, ambiguous body, oversized input, unsafe notifications and batches never reach RPC',async t=>{
  const {env,requests}=app(t,writes);
  for (const [headers,status] of [
    [{origin:'https://another.test'},403],[{host:'another.test'},404],[{cookie:'synthetic=1'},403],
    [{'cf-access-client-id':'synthetic'},403],[{'cf-access-client-secret':'synthetic'},403],
    [{'sec-fetch-site':'cross-site'},403],[{authorization:''},401],[{'cf-access-jwt-assertion':''},401],
    [{'content-type':'text/plain'},415],[{'content-encoding':'gzip'},415],
  ]) assert.equal((await serve(makeRequest({headers}),env,edge,getKey)).status,status);
  const notification={jsonrpc:'2.0',method:'tools/call',params:{name:'create_short_link',arguments:item}};
  for(const [body,status] of [
    [JSON.stringify(notification),400],[JSON.stringify({...notification,id:null}),400],
    [JSON.stringify([{...notification,id:1}]),400],['null',400],['{',400],
    [new Uint8Array([255]),400],['あ'.repeat(5462),413],
  ]) assert.equal((await serve(makeRequest({body}),env,edge,getKey)).status,status);
  for (const method of ['GET','DELETE','OPTIONS']) assert.equal((await serve(makeRequest({method}),env,edge,getKey)).status,405);
  assert.equal(requests.length,0);
});

test('writes require both gates and real grants, cannot pass owner hints or bypass schema at the RPC',async t=>{
  const f=app(t,{}, {permissions:['links:read']});
  const command={assertion:token,tool:'create_short_link',args:item};
  const invalid={ok:false,reason:'invalid'};
  for(const field of ['approved','principal','actorId','url','sql','scope','headers']) {
    assert.deepEqual(await f.rpc({...command,[field]:true}),invalid);
    assert.deepEqual(await f.rpc({...command,args:{...item,[field]:true}}),invalid);
  }
  for(const tool of ['delete_link','update_link','restore','reset_limit','full_export','__proto__','constructor']) {
    assert.deepEqual(await f.rpc({...command,tool,args:{}}),invalid);
  }
  assert.deepEqual(await f.rpc({...command,tool:'create_short_links',args:{items:[item,item]}}),invalid);
  assert.deepEqual(await f.rpc({...command,tool:'create_short_links',args:{items:Array(11).fill(item)}}),invalid);
  assert.deepEqual(await f.rpc(command),{ok:false,reason:'denied'});
  Object.assign(f.env,writes);
  const {call}=await connect(t,f.env);
  assert.equal((await call(command.tool,item)).isError,true);
  Object.assign(f.admin,writes);
  assert.equal((await call(command.tool,item)).isError,true);
  assert.equal(f.db.prepare('SELECT count(*) n FROM links').get().n,0);
  assert.equal(f.db.prepare("SELECT count(*) n FROM mcp_operation_logs WHERE result='denied'").get().n,3);
});

test('parallel retries, isolated public keys and partial bulk retries create each reservation exactly once',async t=>{
  const f=app(t,writes,{permissions:['links:create']});
  const {client,call}=await connect(t,f.env);
  const tools=(await client.listTools()).tools.filter(tool=>!tool.annotations.readOnlyHint);
  assert.deepEqual(tools.map(tool=>tool.name).sort(),['create_short_link','create_short_links']);
  assert.ok(tools.every(tool=>tool.annotations.idempotentHint && tool.annotations.openWorldHint));
  const results=await Promise.all(Array.from({length:5},()=>call('create_short_link',item)));
  const created=results[0].structuredContent;
  assert.equal(created?.link?.shortUrl,'https://short.test/demo');
  for (const result of results)assert.deepEqual(result.structuredContent,created);
  const conflict=await call('create_short_link',{...item,title:'Changed input'});
  assert.equal(conflict.isError,true);
  assert.deepEqual(JSON.parse(conflict.content[0].text),{error:'conflict'});
  const other={...item,slug:'second',idempotencyKey:'demo-0002'};
  const batch=await call('create_short_links',{items:[item,{...item,idempotencyKey:'demo-0003'},other]});
  assert.deepEqual(batch.structuredContent.items[0],created);
  assert.deepEqual(batch.structuredContent.items[1],{ok:false,reason:'conflict'});
  assert.deepEqual(batch.structuredContent.items[2],(await call('create_short_link',other)).structuredContent);
  assert.equal((await call('list_recent_links')).isError,true);
  assert.equal((await f.post(secretFree,{'Idempotency-Key':'mcp-v1/'+item.idempotencyKey})).status,400);
  for (const table of ['links','link_versions','public_urls','outbox_events','idempotency_keys']) {
    assert.equal(f.db.prepare('SELECT count(*) n FROM '+table).get().n,2,table);
  }
  const audit=f.db.prepare('SELECT * FROM mcp_operation_logs').all();
  assert.equal(audit.length,9);
  assert.equal(new Set(audit.map(row=>row.request_id)).size,audit.length);
  assert.equal(audit.filter(row=>row.result==='partial').length,1);
  for(const raw of [token,'synthetic-private-value','example.test',item.slug,item.title]) assert.ok(!JSON.stringify(audit).includes(raw));
});

test('live grants gate both execution and release, even after a read or a denied replay',async t=>{
  const f=app(t,writes,{afterList:()=>f.db.exec("DELETE FROM principal_permissions WHERE permission='links:read'")});
  const command={assertion:token,tool:'create_short_link',args:item};
  assert.equal((await f.rpc(command)).ok,true);
  assert.deepEqual(await f.rpc({...command,tool:'list_recent_links',args:{}}),{ok:false,reason:'denied'});
  f.db.exec('DELETE FROM principal_permissions');
  assert.deepEqual(await f.rpc(command),{ok:false,reason:'denied'});
  f.db.exec('UPDATE principals SET enabled=0');
  assert.deepEqual(await f.rpc(command),{ok:false,reason:'denied'});
  assert.equal(f.db.prepare('SELECT count(*) n FROM links').get().n,1);
});

test('2026 discovery supports bounded redacted history, lists, simulation and a decodable public QR without visits',async t=>{
  const f=app(t,{...writes,MCP_RULES_ENABLED:'true',REDIRECT_RULES_ENABLED:'true'});
  const {client,call}=await connect(t,f.env,{versionNegotiation:{mode:{pin:'2026-07-28'}}});
  assert.equal((await client.listTools()).tools.length,10);
  const {id}= (await call('create_short_link',item)).structuredContent.link;
  await call('create_short_link',{...item,slug:'more',idempotencyKey:'demo-0002'});
  const category='00000000-0000-7000-8000-000000000003';
  f.db.prepare("INSERT INTO folders VALUES (?,NULL,'Work','work',0,123,123)").run(category);
  f.db.prepare("INSERT INTO tags VALUES (?,'Work','work',NULL,123)").run(category);
  f.db.prepare("UPDATE links SET description='not-for-mcp' WHERE id=?").run(id);
  const conditions={version:1,operator:'AND',conditions:[{field:'device.os',operator:'equals',value:'ios'}]};
  f.db.prepare("INSERT INTO redirect_rules VALUES (?,?,'Alternate',0,1,?,'https://ios.test/private-path?code=private-value',123,123)")
    .run(category,id,JSON.stringify(conditions));
  const effects=()=>['link_versions','audit_logs','outbox_events','idempotency_keys']
    .map(name=>f.db.prepare('SELECT count(*) n FROM '+name).get().n);
  const before=effects();
  async function read(name,input) {
    const result=await call(name,input);
    assert.ok(!result.isError,name);
    assert.doesNotMatch(JSON.stringify(result),/private-value|private-path|not-for-mcp|secretFree|destinationUrl|accessToken/);
    assert.deepEqual(JSON.parse(result.content[0].text),result.structuredContent);
    return result.structuredContent;
  }
  assert.equal((await read('list_recent_links',{limit:1})).more,true);
  assert.equal((await read('get_link',{id})).shortUrl,'https://short.test/demo');
  assert.equal((await read('search_links',{query:'dEmO'})).items[0].id,id);
  assert.equal((await read('search_links',{query:'synthetic-private-value'})).items.length,0);
  assert.equal((await read('get_link_history',{id})).items[0].changeType,'create');
  for(const name of ['list_folders','list_tags']) {
    assert.deepEqual((await read(name)).items,[{id:category,name:'Work'}]);
  }
  const context={instant:'2026-01-01T00:00:00.000Z',bucket:5};
  assert.deepEqual(await read('evaluate_redirect_rules',{id,context}),{index:null,hostname:'example.test',revision:1});
  assert.deepEqual(await read('evaluate_redirect_rules',{id,context:{...context,os:'ios'}}),
    {index:0,hostname:'ios.test',revision:1});
  f.admin.REDIRECT_RULES_ENABLED='false';
  assert.equal((await call('evaluate_redirect_rules',{id,context})).isError,true);
  const qr=await call('generate_qr_code',{id});
  assert.equal(decodeQR(qr.content[1]),'https://short.test/demo');
  assert.deepEqual(effects(),before);
  f.db.prepare('UPDATE public_urls SET enabled=0 WHERE link_id=?').run(id);
  for(const tool of ['get_link','generate_qr_code','get_link_history']) {
    assert.equal((await call(tool,{id})).isError,true);
  }
});

test('RPC failures and malformed replies cannot echo credentials, arbitrary fields or private URLs',async t=>{
  const f=app(t);
  const {call}=await connect(t,f.env);
  const id='00000000-0000-7000-8000-000000000003';
  for (const reply of [
    {ok:true,data:{id,slug:'demo',shortUrl:'https://short.test/demo?secret'}},
    {ok:true,data:{id,slug:'demo',shortUrl:'https://short.test/demo',password:'secret'}},
    {ok:false,reason:'secret'},null,
  ]) {
    f.env.MCP_ADMIN.invoke=()=>{if (reply===null) throw Error('secret');return reply;};
    const result=await call('generate_qr_code',{id});
    assert.equal(result.isError,true);
    assert.deepEqual(result.content,[{type:'text',text:'{"error":"unavailable"}'}]);
  }
});

test('invalid input names are not reflected, and the SDK never receives unknown or disabled tools',async t=>{
  const {env,requests}=app(t);
  for(const [name,args] of [['create_short_link',item],['list_tags',{secretLabel:true}],['secretLabel',{}],
    ['get_link',{id:'invalid'}],['list_recent_links',null]]) {
    const body=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}});
    const response=await serve(makeRequest({body}),env,edge,getKey);
    assert.deepEqual(await response.json(),{jsonrpc:'2.0',id:1,error:{code:-32602,message:'Invalid tool or arguments'}});
    assert.equal(response.headers.get('cache-control'),'no-store');
  }
  assert.equal(requests.length,0);
});

test('a valid reply for a different ID, custom slug or incomplete batch is never published',async t=>{
  const {env}=app(t,writes);
  const {call}=await connect(t,env);
  const id='00000000-0000-7000-8000-000000000003';
  const other='00000000-0000-7000-8000-000000000004';
  const link={id,shortUrl:'https://short.test/different',slug:'different'};
  const created={ok:true,link};
  const rows={items:[item,{...item,slug:'different',idempotencyKey:'demo-0002'}]};
  for(const [tool,args,data] of [
    ['generate_qr_code',{id:other},link],
    ['get_link',{id:other},{...link,status:'active',title:'Other',createdAt:new Date().toISOString(),revision:1,isFavorite:false}],
    ['create_short_link',item,created],['create_short_links',rows,{items:[created]}],
    ['create_short_links',rows,{items:[created,created]}],
  ]) {
    env.MCP_ADMIN.invoke=()=>({ok:true,data});
    const result=await call(tool,args);
    assert.equal(result.isError,true,tool);
    assert.deepEqual(result.content,[{type:'text',text:'{"error":"unavailable"}'}]);
  }
});

test('provider mode independently checks canonical resource, owner, expiry and scope; legacy and provider credentials cannot mix',async t=>{
  const f=app(t,writes,{permissions:['links:read','links:create']});
  const admin={...f.admin,MCP_AUTH_MODE:'oauth-provider'};
  const good={issuer:config.issuer,subject:config.ownerSubject,resource:url,
    expiresAtSeconds:Math.floor(Date.now()/1000)+120,scopes:['mcp:read']};
  const opaque='synthetic:opaque:resource-proof';
  const call=(input)=>invokeMcp(admin,input,getKey);
  const read={oauthToken:opaque,tool:'list_recent_links',args:{}};
  assert.deepEqual(await call(read),{ok:false,reason:'denied'});
  admin.MCP_GRANTS={validate:async value=>{assert.equal(value,opaque);return good}};
  assert.deepEqual(await call({assertion:token,tool:'list_recent_links',args:{}}),{ok:false,reason:'invalid'});
  assert.deepEqual(await f.rpc(read),{ok:false,reason:'invalid'});
  for(const proof of [
    {...good,resource:config.origin+'/mcp'},
    {...good,subject:'other-owner'},
    {...good,issuer:'https://other.cloudflareaccess.com'},
    {...good,expiresAtSeconds:Math.floor(Date.now()/1000)-1},
    {...good,scopes:['mcp:create']},
  ]){
    admin.MCP_GRANTS={validate:async()=>proof};
    assert.deepEqual(await call(read),{ok:false,reason:'denied'});
  }
  admin.MCP_GRANTS={validate:async()=>good};
  assert.deepEqual(await call({oauthToken:opaque,tool:'create_short_link',args:item}),{ok:false,reason:'denied'});
  let checks=0;
  admin.MCP_GRANTS={validate:async()=>{checks++;return checks===1?good:null;}};
  assert.deepEqual(await call(read),{ok:false,reason:'denied'});
  assert.equal(checks,2);
});

test('the independent Admin RPC authorizes only a metadata-scoped closed edit, never a legacy or other grant',async t=>{
  const f=app(t,{...writes,MCP_METADATA_ENABLED:'true'},{permissions:['links:read','links:create','links:update']});
  const admin={...f.admin,MCP_AUTH_MODE:'oauth-provider'};
  const owner={issuer:config.issuer,subject:config.ownerSubject,resource:url,
    expiresAtSeconds:Math.floor(Date.now()/1000)+120,scopes:['mcp:read','mcp:create','mcp:propose','mcp:analytics','offline_access']};
  admin.MCP_GRANTS={validate:async()=>owner};
  const call=(tool,args,env=admin)=>invokeMcp(env,{oauthToken:'synthetic:metadata-grant',tool,args},getKey);
  const made=await call('create_short_link',item);assert.ok(made.ok);
  const id=made.data.link.id;
  const edit={id,revision:1,idempotencyKey:'metadata-rpc-0001',patch:{title:'Direct metadata',isFavorite:true}};
  assert.deepEqual(await call('update_link_metadata',edit),{ok:false,reason:'denied'});
  assert.deepEqual(await f.rpc({assertion:token,tool:'update_link_metadata',args:edit}),{ok:false,reason:'denied'});
  owner.scopes.push('mcp:metadata');
  assert.deepEqual(await call('update_link_metadata',edit,{...admin,MCP_METADATA_ENABLED:'false'}),{ok:false,reason:'denied'});
  for(const patch of [{title:'Mixed',destinationUrl:'https://destination.test/'},{status:'paused'},{slug:'other'},{expiresAt:null}]){
    assert.deepEqual(await call('update_link_metadata',{...edit,patch}),{ok:false,reason:'invalid'});
  }
  assert.equal(f.db.prepare('SELECT revision FROM links WHERE id=?').get(id).revision,1);
  const before=f.db.prepare('SELECT * FROM links WHERE id=?').get(id);
  const result=await call('update_link_metadata',edit);assert.ok(result.ok);
  assert.equal(result.data.revision,2);
  assert.deepEqual(await call('update_link_metadata',edit),result);
  const after=f.db.prepare('SELECT * FROM links WHERE id=?').get(id);
  assert.equal(after.title,'Direct metadata');assert.equal(after.is_favorite,1);
  for(const field of ['destination_url','status','starts_at','expires_at','redirect_status','query_policy','deleted_at'])assert.equal(after[field],before[field],field);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM link_versions WHERE link_id=?').get(id).n,2);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM audit_logs WHERE resource_id=?').get(id).n,2);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM outbox_events WHERE resource_id=?').get(id).n,2);
  f.db.prepare("DELETE FROM principal_permissions WHERE permission='links:update'").run();
  assert.deepEqual(await call('update_link_metadata',{...edit,revision:2,idempotencyKey:'metadata-rpc-0002'}),{ok:false,reason:'denied'});
  assert.equal(f.db.prepare('SELECT revision FROM links WHERE id=?').get(id).revision,2);
});
