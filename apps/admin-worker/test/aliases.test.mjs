import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAdminClient} from '@shoug-link/admin-sdk';
import {createInternalAdminApi,openapi} from '../dist/index.js';
import redirect from '../../redirect-worker/dist/index.js';
import {setup,config,getKey,assertion,signed,hostname,primary,secondary,secretFree} from './fixture.mjs';

const permissions=['links:create','links:read','links:update','links:delete','links:restore'];
const unknown='00000000-0000-7000-8000-000000000003';
const input={domainId:secondary,slug:'Docs'};
const write=(row,key)=>({ifMatch:row.etag,idempotencyKey:key});
const fails=(status,code)=>error=>error.failure.problem.status===status && error.failure.problem.code===code;

function fixture(t,options={}) {
  const env=setup(t,{permissions,...options});
  const {db,app,binding}=env;
  const api=createAdminClient({origin:config.origin,accessToken:async()=>'synthetic',transport(request) {
    request.headers.set('cf-access-jwt-assertion',assertion);
    return app.request(request);
  }});
  const state=()=>['links','public_urls','link_versions','audit_logs','outbox_events','idempotency_keys']
    .map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
  const serve=async (url,status,target=null,method='GET')=>{
    const response=await redirect.fetch(new Request(url,{method}),{CORE_DB:binding});
    assert.equal(response.status,status);
    assert.equal(response.headers.get('location'),target);
    assert.equal(response.headers.get('cache-control'),'no-store');
  };
  const request=(method,path,body,more={})=>app.request(hostname+path,{method,body:JSON.stringify(body),headers:{
    authorization:'Bearer synthetic','cf-access-jwt-assertion':assertion,'Content-Type':'application/json',
    'Idempotency-Key':'alias',...more}});
  return {...env,api,state,serve,request};
}

test('verified domains and live aliases are paged independently under current read authority',async t=>{
  const {api,db,get}=fixture(t);
  db.prepare("INSERT INTO domains VALUES (?,'pending.test','pending',0,NULL,1,1)").run(unknown);
  const first=await api.listDomains({limit:1});
  assert.deepEqual(first.items,[{id:primary,hostname:'short.test',isDefault:true}]);
  const next=await api.listDomains({cursor:first.nextCursor});
  assert.deepEqual(next,{items:[{id:secondary,hostname:'other-short.test',isDefault:false}],nextCursor:null});
  const link=await api.createLink(secretFree,'create');
  const empty=await api.listLinkAliases(link.id);
  assert.deepEqual(empty,{linkId:link.id,revision:1,etag:link.etag,items:[],nextCursor:null});
  const a=await api.createLinkAlias(link.id,input,write(link,'one'));
  const b=await api.createLinkAlias(link.id,{...input,slug:'other'},write(a,'two'));
  const page=await api.listLinkAliases(link.id,{limit:1});
  const rest=await api.listLinkAliases(link.id,{cursor:page.nextCursor});
  assert.deepEqual([...page.items,...rest.items],[a.alias,b.alias].sort((x,y)=>x.id.localeCompare(y.id)));
  assert.equal(page.etag,b.etag);
  assert.equal(rest.nextCursor,null);
  for(const path of ['/domains?limit=20&limit=10','/domains?cursor='+page.nextCursor,
      '/links/'+link.id+'/aliases?unknown=1','/links/'+unknown+'/aliases?cursor='+page.nextCursor]) {
    assert.equal((await get(path)).status,400);
  }
  assert.equal((await get('/links/'+unknown+'/aliases')).status,404);
  db.exec("UPDATE domains SET status='disabled' WHERE is_default=0");
  assert.deepEqual((await api.listDomains()).items,first.items);
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  for(const path of ['/domains','/links/'+unknown+'/aliases','/links/'+link.id+'/aliases']) {
    assert.equal((await get(path)).status,403);
  }
});

test('same slug on different verified domains shares link state, edits and expiry and preserves all reservations',async t=>{
  const {api,serve,db,state}=fixture(t);
  const initial=await api.createLink({...secretFree,slug:'docs'},'initial');
  const {id,shortUrl}=initial;
  const alias=await api.createLinkAlias(id,input,write(initial,'alias'));
  const url=alias.alias.shortUrl;
  assert.equal(url,'https://other-short.test/docs');
  assert.equal(alias.linkId,id);
  assert.equal(alias.alias.enabled,true);
  assert.equal(alias.revision,2);
  assert.equal((await api.getLink(id)).shortUrl,shortUrl);
  for (const path of [shortUrl,url]) {
    await serve(path+'?discard=1',302,secretFree.destinationUrl);
    await serve(path.toUpperCase(),302,secretFree.destinationUrl,'HEAD');
  }
  const destinationUrl='https://updated.test/updated';
  const edit=await api.updateLink(id,{destinationUrl},write(alias,'edit'));
  for (const path of [shortUrl,url]) await serve(path,302,destinationUrl);
  const expired=await api.updateLink(id,{expiresAt:'2020-01-01T00:00:00.000Z'},write(edit,'expire'));
  for (const path of [shortUrl,url]) await serve(path,410);
  const paused=await api.updateLink(id,{status:'paused',expiresAt:null},write(expired,'pause'));
  for (const path of [shortUrl,url]) await serve(path,410);
  const active=await api.updateLink(id,{status:'active'},write(paused,'resume'));
  const disabled=await api.updateLinkAlias(id,alias.alias.id,{enabled:false},write(active,'disable'));
  await serve(shortUrl,302,destinationUrl);
  await serve(url,410);
  const deleted=await api.deleteLink(id,write(disabled,'delete'));
  for (const path of [shortUrl,url]) await serve(path,410);
  await assert.rejects(api.updateLinkAlias(id,alias.alias.id,{enabled:true},write(deleted,'undelete')),fails(409,'link_deleted'));
  const restored=await api.restoreLink(id,write(deleted,'restore'));
  await serve(url,410);
  const enabled=await api.updateLinkAlias(id,alias.alias.id,{enabled:true},write(restored,'enable'));
  await serve(url,302,destinationUrl);
  const gone=await api.deleteLinkAlias(id,alias.alias.id,write(enabled,'retire'));
  assert.equal(gone.alias.enabled,false);
  assert.ok(gone.alias.deletedAt);
  await serve(shortUrl,302,destinationUrl);
  await serve(url,410);
  assert.deepEqual((await api.listLinkAliases(id)).items,[]);
  const before=state();
  await assert.rejects(api.updateLinkAlias(id,alias.alias.id,{enabled:true},write(gone,'revive')),fails(404,'not_found'));
  await assert.rejects(api.createLinkAlias(id,input,write(gone,'recycle')),fails(409,'slug_taken'));
  await assert.rejects(api.createLink({...secretFree,...input},'reuse'),fails(409,'slug_taken'));
  assert.deepEqual(await api.createLinkAlias(id,{...input,slug:'docs'},write(initial,'alias')),alias);
  assert.deepEqual(await api.deleteLinkAlias(id,alias.alias.id,write(enabled,'retire')),gone);
  assert.deepEqual(state(),before);
  assert.deepEqual(state().map(rows=>rows.length),[1,2,11,11,11,11]);
  const history=db.prepare('SELECT snapshot_json,change_summary FROM link_versions ORDER BY version').all();
  assert.equal(history[1].change_summary,'link.alias.create');
  assert.deepEqual(JSON.parse(history[1].snapshot_json).aliases,[{id:alias.alias.id,domainId:secondary,slug:'docs',enabled:1}]);
  assert.equal(JSON.parse(history[6].snapshot_json).aliases[0].enabled,0);
  assert.deepEqual(JSON.parse(history.at(-1).snapshot_json).aliases,[]);
  const prior=await api.restoreLinkVersion(id,2,write(gone,'restore-prior'));
  assert.equal(prior.shortUrl,shortUrl);
  await serve(url,410);
  for(const row of db.prepare('SELECT response_json FROM idempotency_keys').all()) {
    assert.ok(!row.response_json.includes('synthetic-private-value'));
  }
});

test('write guards reject primary or foreign IDs, malformed input, stale versions and key reuse without effects',async t=>{
  const {api,request,state,db}=fixture(t);
  const first=await api.createLink({...secretFree,slug:'docs'},'first');
  const second=await api.createLink(secretFree,'second');
  const saved=await api.createLinkAlias(first.id,input,write(first,'alias'));
  const primaryId=db.prepare('SELECT id FROM public_urls WHERE link_id=? AND is_primary=1').get(first.id).id;
  const path='/links/'+first.id+'/aliases';
  const target=path+'/'+saved.alias.id;
  const headers={'If-Match':saved.etag};
  const before=state();
  for (const [method,url,body,extra,status] of [
    ['POST',path,input,{},428],
    ['POST',path,input,{'If-Match':'*'},412],
    ['POST',path,input,{'If-Match':second.etag},412],
    ['POST',path,input,{...headers,'Idempotency-Key':''},400],
    ['POST',path,{...input,slug:'not/valid'},headers,422],
    ['POST',path,{...input,hostname:'other.test'},headers,422],
    ['PATCH',target,{enabled:false,slug:'new'},headers,422],
    ['DELETE',target,{confirm:true},headers,400],
    ['DELETE',target+'?force=true',undefined,headers,400],
    ['DELETE',path+'/'+primaryId,undefined,headers,404],
    ['PATCH',path+'/'+primaryId,{enabled:false},headers,404],
    ['DELETE','/links/'+second.id+'/aliases/'+saved.alias.id,undefined,{'If-Match':second.etag},404],
  ]) assert.equal((await request(method,url,body,extra)).status,status);
  await assert.rejects(api.createLinkAlias(first.id,{...input,slug:'changed'},write(first,'alias')),fails(409,'idempotency_conflict'));
  await assert.rejects(api.createLinkAlias(first.id,input,write(first,'stale')),fails(412,'revision_mismatch'));
  await assert.rejects(api.createLinkAlias(first.id,{domainId:primary,slug:'DOCS'},write(saved,'same')),fails(409,'slug_taken'));
  await assert.rejects(api.createLinkAlias(first.id,{...input,domainId:unknown},write(saved,'unknown')),fails(422,'domain_unavailable'));
  assert.deepEqual(state(),before);
  assert.equal(openapi.paths['/links/{id}/aliases'].post.operationId,'createLinkAlias');
  assert.equal(openapi.paths['/links/{id}/aliases/{aliasId}'].delete.operationId,'deleteLinkAlias');
});

test('changing a domain between preflight and commit fails closed, deactivation stays possible',async t=>{
  let disable=false;
  const {api,db,state,serve}=fixture(t,{beforeBatch(database){
    if (disable) database.prepare("UPDATE domains SET status='disabled' WHERE id=?").run(secondary);
  }});
  const link=await api.createLink(secretFree,'link');
  const before=state();
  disable=true;
  await assert.rejects(api.createLinkAlias(link.id,input,write(link,'domain')),fails(422,'domain_unavailable'));
  assert.deepEqual(state(),before);
  disable=false;
  db.prepare("UPDATE domains SET status='active' WHERE id=?").run(secondary);
  const saved=await api.createLinkAlias(link.id,input,write(link,'domain'));
  db.prepare("UPDATE domains SET status='disabled' WHERE id=?").run(secondary);
  await serve(saved.alias.shortUrl,404);
  await serve(link.shortUrl,302,secretFree.destinationUrl);
  const paused=await api.updateLinkAlias(link.id,saved.alias.id,{enabled:false},write(saved,'stop'));
  await assert.rejects(api.updateLinkAlias(link.id,saved.alias.id,{enabled:true},write(paused,'enable')),fails(422,'domain_unavailable'));
  db.prepare("UPDATE domains SET status='active' WHERE id=?").run(secondary);
  db.prepare("INSERT INTO domains VALUES (?,'example.test','pending',0,NULL,1,1)").run(unknown);
  await assert.rejects(api.updateLinkAlias(link.id,saved.alias.id,{enabled:true},write(paused,'enable')),fails(422,'domain_unavailable'));
  const retired=await api.deleteLinkAlias(link.id,saved.alias.id,write(paused,'retire'));
  assert.ok(retired.alias.deletedAt);
});

test('each alias write rechecks live actor grants at CAS, replay and response time',async t=>{
  let revoke;
  const {api,state,db}=fixture(t,{beforeBatch(database){
    if (revoke) database.prepare('DELETE FROM principal_permissions WHERE permission=?').run(revoke);
  }});
  const link=await api.createLink(secretFree,'link');
  const restore=permission=>db.prepare("INSERT INTO principal_permissions SELECT id,?,1 FROM principals WHERE type='owner'").run(permission);
  const before=state();
  for(const permission of ['links:create','links:update','links:read']) {
    revoke=permission;
    await assert.rejects(api.createLinkAlias(link.id,input,write(link,'make')),fails(403,'alias_change_denied'));
    assert.deepEqual(state(),before);
    restore(permission);
  }
  revoke=undefined;
  const saved=await api.createLinkAlias(link.id,input,write(link,'make'));
  const after=state();
  revoke='links:delete';
  await assert.rejects(api.deleteLinkAlias(link.id,saved.alias.id,write(saved,'delete')),fails(403,'alias_change_denied'));
  db.exec("DELETE FROM principal_permissions WHERE permission='links:update'");
  await assert.rejects(api.createLinkAlias(link.id,input,write(link,'make')),fails(403,'alias_change_denied'));
  assert.deepEqual(state(),after);
  restore('links:update');
  revoke=undefined;
  db.exec("CREATE TRIGGER late_revoke AFTER INSERT ON idempotency_keys BEGIN DELETE FROM principal_permissions WHERE permission='links:read'; END");
  await assert.rejects(api.updateLinkAlias(link.id,saved.alias.id,{enabled:false},write(saved,'pause')),fails(403,'alias_change_denied'));
  restore('links:read');
  const result=await api.updateLinkAlias(link.id,saved.alias.id,{enabled:false},write(saved,'pause'));
  assert.equal(result.revision,3);
  assert.equal(result.alias.enabled,false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM link_versions').get().n,3);
});

test('concurrent aliases and normal edits share a single CAS and replay only the exact winning aliases',async t=>{
  const {api,db,state}=fixture(t);
  const link=await api.createLink(secretFree,'first');
  const make=()=>api.createLinkAlias(link.id,input,write(link,'once'));
  const [a,b]=await Promise.all([make(),make()]);
  assert.deepEqual(a,b);
  assert.deepEqual(state().map(rows=>rows.length),[1,2,2,2,2,2]);
  const edits=await Promise.allSettled([
    api.updateLink(link.id,{title:'winner'},write(a,'settings')),
    api.updateLinkAlias(link.id,a.alias.id,{enabled:false},write(a,'stop')),
  ]);
  assert.equal(edits.filter(e=>e.status==='fulfilled').length,1);
  assert.equal(edits.find(e=>e.status==='rejected').reason.failure.problem.status,412);
  const current=await api.getLink(link.id);
  assert.equal(current.revision,3);
  const other=await api.createLink(secretFree,'second');
  const claims=await Promise.allSettled([current,other].map(item=>
    api.createLinkAlias(item.id,{domainId:primary,slug:'reserved'},write(item,'claim'+item.id))));
  assert.equal(claims.filter(e=>e.status==='fulfilled').length,1);
  assert.equal(claims.find(e=>e.status==='rejected').reason.failure.problem.code,'slug_taken');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM public_urls WHERE normalized_slug='reserved'").get().n,1);
  assert.deepEqual(state().map(rows=>rows.length),[2,4,5,5,5,5]);
});

test('suppressed reservation writes or a late outbox failure roll back the entire transaction',async t=>{
  const {api,db,state}=fixture(t);
  const link=await api.createLink(secretFree,'link');
  const before=state();
  for (const trigger of [
    "BEFORE INSERT ON public_urls BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE UPDATE ON links BEGIN SELECT RAISE(IGNORE); END",
    "BEFORE INSERT ON outbox_events BEGIN SELECT RAISE(ABORT,'synthetic'); END",
  ]) {
    db.exec('CREATE TRIGGER simulate '+trigger);
    await assert.rejects(api.createLinkAlias(link.id,input,write(link,'make')),fails(500,'unexpected_failure'));
    assert.deepEqual(state(),before);
    db.exec('DROP TRIGGER simulate');
  }
});

test('a full live set may retire an alias, then reserve another without reusing the retired name',async t=>{
  const {api,db,state}=fixture(t);
  const link=await api.createLink(secretFree,'link');
  db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<200)
    INSERT INTO public_urls SELECT printf('00000000-0000-7000-8000-%012d',i),?,?,'alias'||i,0,1,123,NULL FROM n`).run(link.id,secondary);
  const items=(await api.listLinkAliases(link.id,{limit:200})).items;
  assert.equal(items.length,200);
  const before=state();
  await assert.rejects(api.createLinkAlias(link.id,input,write(link,'full')),fails(409,'alias_limit'));
  assert.deepEqual(state(),before);
  const retired=await api.deleteLinkAlias(link.id,items[0].id,write(link,'retire'));
  const replacement=await api.createLinkAlias(link.id,input,write(retired,'new'));
  assert.equal(replacement.revision,3);
  assert.equal((await api.listLinkAliases(link.id,{limit:200})).items.length,200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM public_urls').get().n,202);
});

test('web aliases require the current session CSRF token and support the same pagination',async t=>{
  const {api,binding,state}=fixture(t);
  const first=await api.createLink(secretFree,'link');
  const web={...config,audience:'b'.repeat(64)};
  const jwt=await signed({audience:web.audience});
  const internal=createInternalAdminApi(web,binding,'a'.repeat(64),getKey);
  const base=config.origin+'/internal/api',path='/links/'+first.id+'/aliases';
  const headers={'Sec-Fetch-Site':'same-origin','X-Shoug-Web':'1',Origin:web.origin,
    'Cf-Access-Jwt-Assertion':jwt,Cookie:'CF_Authorization='+jwt};
  const get=path=>internal.request(base+path,{headers});
  const {token}=await (await get('/csrf')).json();
  assert.equal((await get('/domains?limit=1')).status,200);
  const request=(method,suffix,etag,values,csrf)=>internal.request(base+path+suffix,{method,body:JSON.stringify(values),
    headers:{...headers,'If-Match':etag,'Idempotency-Key':'web-'+method,'Content-Type':'application/json','X-CSRF-Token':csrf}});
  const change=async(method,suffix,etag,values)=>{
    const before=state();
    assert.equal((await request(method,suffix,etag,values,'')).status,403);
    assert.deepEqual(state(),before);
    const result=await request(method,suffix,etag,values,token);
    assert.equal(result.status,method==='POST'?201:200);
    const data=await result.json();
    return {...data,etag:result.headers.get('ETag')};
  };
  const made=await change('POST','',first.etag,input);
  const list=await get(path+'?limit=1');
  assert.equal(list.headers.get('ETag'),made.etag);
  assert.deepEqual((await list.json()).items,[made.alias]);
  const paused=await change('PATCH','/'+made.alias.id,made.etag,{enabled:false});
  const retired=await change('DELETE','/'+made.alias.id,paused.etag);
  assert.ok(retired.alias.deletedAt);
});

test('SDK rejects incorrect ownership, revision and misleading short URLs before exposing a result',async()=>{
  const alias={id:secondary,domainId:primary,slug:'docs',shortUrl:'https://short.test/docs',
    enabled:true,createdAt:new Date(1).toISOString(),deletedAt:null};
  const etag='"sl-'+primary+'-v2"';
  const body={revision:2,linkId:primary,items:[alias],nextCursor:null};
  for (const candidate of [
    {...body,linkId:secondary}, {...body,revision:3}, {...body,items:[alias,alias]},
    {...body,items:[{...alias,shortUrl:'https://short.test/docs?account=private'}]},
    {...body,items:[{...alias,shortUrl:'https://user@short.test/docs'}]},
    {...body,items:[{...alias,shortUrl:'https://short.test/other'}]},
    {...body,nextCursor:'aliases.'+secondary+'.'+secondary},
  ]) {
    const api=createAdminClient({origin:config.origin,accessToken:async()=>'synthetic',
      transport:async()=>Response.json(candidate,{headers:{ETag:etag}})});
    await assert.rejects(api.listLinkAliases(primary),e=>e.failure.kind==='invalid-response');
  }
});
