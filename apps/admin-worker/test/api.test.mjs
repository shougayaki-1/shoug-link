import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeAdminError } from '@shoug-link/admin-contract';
import worker, { createInternalAdminApi, openapi } from '../dist/index.js';
import { owner, config, actorId, primary, secondary, alternate, getKey, signed, assertion, secretFree, hostname, setup } from './fixture.mjs';

const expectedAudit = db => db.prepare('SELECT actor_id,request_id FROM audit_logs ORDER BY id').all().map(x => ({...x}));

const effects = db => ['links','public_urls','link_versions','audit_logs','outbox_events','idempotency_keys']
  .map(table=>db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
async function problem(response,status,code) {
  assert.equal(response.status,status);
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  const body=await response.text();
  const result=decodeAdminError(response.status,response.headers.get('content-type'),body);
  assert.equal(result.kind,'problem');
  assert.equal(result.problem.code,code);
  assert.doesNotMatch(body,/synthetic-private-value|synthetic\.token/);
}

test('Worker is closed when not configured, with no key or database call',async()=>{
  const response=await worker.fetch(new Request(`${hostname}/links`),{CORE_DB:{prepare(){assert.fail('DB called');}}});
  await problem(response,503,'access_not_configured');
});

test('Configured Worker requires admission by the expected Access application',async()=>{
  const env={ADMIN_API_ENABLED:'true',ADMIN_ORIGIN:config.origin,ACCESS_ISSUER:config.issuer,
    ACCESS_AUDIENCE:config.audience,ACCESS_OWNER_SUBJECT:owner,CORE_DB:{prepare(){assert.fail('DB called');}}};
  const request=new Request(`${hostname}/links`,{headers:{'cf-access-jwt-assertion':assertion}});
  for (const ctx of [undefined,{access:{aud:'b'.repeat(64)}}]) {
    await problem(await worker.fetch(request,env,ctx),401,'access_required');
  }
  const web='b'.repeat(64);
  for (const settings of [{WEB_ACCESS_AUDIENCE:config.audience},{MCP_ACCESS_AUDIENCE:config.audience},
    {WEB_ACCESS_AUDIENCE:web,MCP_ACCESS_AUDIENCE:web},{MCP_ACCESS_AUDIENCE:'invalid'},
    {MCP_ENABLED:'true',WEB_ACCESS_AUDIENCE:web},{WEB_API_ENABLED:'true'}]) {
    await problem(await worker.fetch(request,{...env,...settings},{access:{aud:config.audience}}),503,'access_not_configured');
  }
  await problem(await worker.fetch(request,{...env,WEB_ACCESS_AUDIENCE:web,MCP_ACCESS_AUDIENCE:'c'.repeat(64)}),
    401,'access_required');
});

test('Hono + signed assertion + real SQLite create, read and immutable replay',async t=>{
  const {db,post,get}=setup(t);
  const [first,replay]=await Promise.all([post(),post()]);
  assert.equal(first.status,201);assert.equal(replay.status,201);
  const body=await first.json();
  assert.equal(body.status,'active');assert.equal(body.destinationUrl,secretFree.destinationUrl);
  assert.match(body.shortUrl,/^https:\/\/short\.test\/[a-z0-9]{6}$/);
  assert.deepEqual(await replay.json(),body);
  assert.equal(first.headers.get('ETag'),replay.headers.get('ETag'));
  assert.equal(first.headers.get('Location'),`/api/v1/links/${body.id}`);
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
  const audit=expectedAudit(db);
  assert.equal(audit[0].actor_id,actorId);assert.match(audit[0].request_id,/^[a-f0-9-]{36}$/);
  assert.doesNotMatch(db.prepare('SELECT response_json FROM idempotency_keys').get().response_json,/synthetic-private-value/);
  const read=await get(`/links/${body.id}`);
  assert.equal(read.status,200);assert.equal(read.headers.get('ETag'),first.headers.get('ETag'));
  assert.deepEqual(await read.json(),body);
  db.exec("UPDATE domains SET is_default=0 WHERE is_default=1");
  db.prepare('UPDATE domains SET is_default=1 WHERE id=?').run(secondary);
  assert.deepEqual(await (await post()).json(),body);
  await problem(await post({destinationUrl:'https://example.test/different'}),409,'idempotency_conflict');
  await problem(await get(`/links/${secondary}`),404,'not_found');
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
});

test('JWT verification requires exact audience, issuer, expiry, assertion type, and signing key',async t=>{
  const {db,post}=setup(t);
  for (const claims of [{audience:'b'.repeat(64)},{audience:[config.audience,'b'.repeat(64)]},
    {issuer:'https://other-synthetic.cloudflareaccess.com'},{expires:1},{type:'org'},{key:alternate.privateKey}]) {
    await problem(await post(secretFree,{},await signed(claims)),401,'access_required');
  }
  await problem(await post(secretFree,{},await signed({subject:'not-an-owner'})),401,'access_required');
  assert.deepEqual(effects(db),[0,0,0,0,0,0]);
});

test('A second owner row and grants cannot extend the fixed Access subject',async t=>{
  const {db,post,get,batches}=setup(t);
  const first=await post();assert.equal(first.status,201);
  const {id}=await first.json();
  const secondSubject='synthetic-second-owner';
  db.prepare(`INSERT INTO principals VALUES ('second-principal','owner',?,?,'Second',1,123,NULL)`)
    .run(config.issuer,secondSubject);
  db.exec(`INSERT INTO principal_permissions VALUES ('second-principal','links:read',123),
    ('second-principal','links:create',123)`);
  const secondJwt=await signed({subject:secondSubject});
  await problem(await post(secretFree,{},secondJwt),401,'access_required');
  await problem(await get(`/links/${id}`,secondJwt),401,'access_required');
  assert.equal(batches(),1);assert.deepEqual(effects(db),[1,1,1,1,1,1]);
});

test('Unverified request authority and cross-origin credentials do not reach the write path',async t=>{
  const {app,db,post,batches}=setup(t);
  await problem(await app.request(`${hostname}/links`,{method:'POST',headers:{'x-actor-id':actorId}}),401,'access_required');
  await problem(await post(secretFree,{cookie:'CF_Authorization=synthetic'}),403,'external_client_only');
  await problem(await post(secretFree,{origin:'https://other.test'}),403,'external_client_only');
  await problem(await post(secretFree,{authorization:'not-bearer'}),401,'access_required');
  await problem(await post(secretFree,{},assertion,'https://other.test/api/v1/links'),404,'not_found');
  assert.equal(batches(),0);assert.deepEqual(effects(db),[0,0,0,0,0,0]);
});

test('Read and create require distinct grants and disabling a principal blocks replay',async t=>{
  const {db,post,get}=setup(t,{permissions:['links:create']});
  const original=await post();assert.equal(original.status,201);
  const {id}=await original.json();
  await problem(await get(`/links/${id}`),403,'links_read_denied');
  db.prepare('INSERT INTO principal_permissions VALUES (?, ?,123)').run(actorId,'links:read');
  assert.equal((await get(`/links/${id}`)).status,200);
  db.prepare('UPDATE principals SET enabled=0 WHERE id=?').run(actorId);
  await problem(await post(),403,'links_create_denied');
  await problem(await get(`/links/${id}`),403,'links_read_denied');
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
});

test('Withdrawal of a grant between HTTP admission and transaction causes no writes',async t=>{
  const {db,post}=setup(t,{beforeBatch:db=>db.exec("DELETE FROM principal_permissions WHERE permission='links:create'")});
  await problem(await post(),403,'links_create_denied');
  assert.deepEqual(effects(db),[0,0,0,0,0,0]);
});

test('Size, media type, malformed JSON, URL and key validation are covered by route',async t=>{
  const {db,post,batches}=setup(t);
  await problem(await post(secretFree,{'Idempotency-Key':''}),400,'idempotency_key_required');
  await problem(await post(secretFree,{'Content-Type':'text/plain'}),415,'json_required');
  await problem(await post('{'+' '.repeat(16_384)),413,'body_too_large');
  await problem(await post('{'),400,'malformed_json');
  await problem(await post({...secretFree,actorId}),422,'invalid_link');
  for (const suffix of ['', '.', '..']) {
    await problem(await post({destinationUrl:'https://short.test'+suffix+'/no-loop'}),422,'invalid_link');
  }
  assert.equal(batches(),0);assert.deepEqual(effects(db),[0,0,0,0,0,0]);
});

test('Structured provider and transaction failures do not expose raw exceptions',async t=>{
  const unavailable=setup(t,{getKey:()=>{throw new Error('synthetic-private-value');}});
  await problem(await unavailable.post(),503,'access_verification_unavailable');
  const {db,post}=setup(t);
  db.exec("CREATE TRIGGER fixture_abort BEFORE INSERT ON outbox_events BEGIN SELECT RAISE(ABORT,'synthetic-private-value'); END;");
  await problem(await post(),500,'unexpected_failure');
  assert.deepEqual(effects(db),[0,0,0,0,0,0]);
});

test('OpenAPI describes implemented history and CRUD and shares request schemas',()=>{
  assert.equal(openapi.openapi,'3.1.0');
  assert.deepEqual(Object.keys(openapi.paths),['/domains','/links/{id}/aliases','/links/{id}/aliases/{aliasId}','/links/{id}/password','/links/{id}/usage-limit','/links/{id}/usage-limit/reset','/links/{id}/rules','/links/{id}/rules/evaluate','/folders','/tags','/folders/{id}','/tags/{id}','/links/{id}/versions','/links/{id}/versions/{version}','/links','/links/{id}','/links/{id}/tags','/links/{id}/versions/{version}/restore','/links/{id}/duplicate','/links/{id}/restore',
    '/analytics/overview','/analytics/timeseries','/analytics/dimensions','/analytics/top-links','/analytics/quality','/links/{id}/analytics',
    '/health/links','/links/{id}/health','/links/{id}/health/checks','/links/{id}/health/check',
    '/webhooks','/webhooks/{id}','/webhooks/{id}/rotate-secret','/webhooks/{id}/test','/webhooks/{id}/deliveries',
    '/webhook-deliveries/{id}/retry']);
  assert.deepEqual(Object.keys(openapi.paths['/links/{id}']),['get','patch','delete']);
  for(const operation of [openapi.paths['/links/{id}'].delete,openapi.paths['/links/{id}/restore'].post]){
    assert.ok(operation.parameters.some(p=>p.name==='If-Match'&&p.required));assert.ok(operation.parameters.some(p=>p.name==='Idempotency-Key'&&p.required));
    assert.ok(operation.responses['412']);assert.ok(operation.responses['428']);assert.equal(operation.requestBody,undefined);
  }
  assert.ok(openapi.paths['/links'].get.responses['200']);
  const patchOperation=openapi.paths['/links/{id}'].patch;
  assert.ok(patchOperation.responses['412']);assert.ok(patchOperation.responses['428']);
  assert.ok(patchOperation.parameters.some(x=>x.name==='If-Match'&&x.required));
  const operation=openapi.paths['/links'].post;
  assert.deepEqual(operation.requestBody.content['application/json'].schema.required,['destinationUrl']);
  assert.equal(operation.responses['201'].headers.Location.schema.type,'string');
});

test('authorized bounded list, exact filters, stable same-timestamp continuation, no deleted by default',async t=>{
  const {db,post,get}=setup(t);
  const records=[];
  for (const [i,input] of [
    {destinationUrl:'https://example.test/a',title:'first Alpha',slug:'one'},
    {destinationUrl:'https://example.test/b',title:'second Alpha',slug:'two'},
    {destinationUrl:'https://example.test/c',title:'Beta',slug:'three',domainId:secondary},
    {destinationUrl:'https://example.test/d',title:'Trash',slug:'four'},
  ].entries()) {
    const response=await post(input,{'Idempotency-Key':`create-${i}`});assert.equal(response.status,201);records.push(await response.json());
  }
  db.exec('UPDATE links SET created_at=1234567890');
  db.prepare("UPDATE links SET status='deleted',deleted_at=123,deleted_from_status='active' WHERE id=?").run(records[3].id);
  db.prepare('UPDATE public_urls SET enabled=0,deleted_at=123 WHERE link_id=?').run(records[3].id);
  const before=effects(db);const page=await get('/links?limit=2');assert.equal(page.status,200);assert.equal(page.headers.get('Cache-Control'),'no-store');
  const p=await page.json();assert.equal(p.items.length,2);assert.ok(p.nextCursor);
  const p2=await(await get(`/links?limit=2&cursor=${encodeURIComponent(p.nextCursor)}`)).json();
  assert.equal(p2.items.length,1);assert.equal(p2.nextCursor,null);
  assert.deepEqual([...p.items,...p2.items].map(x=>x.id),records.slice(0,3).map(x=>x.id).sort().reverse());
  for(const item of p.items)assert.equal(item.etag,`"sl-${item.id}-v1"`);
  const filtered=await(await get('/links?q=alpha&limit=50')).json();assert.equal(filtered.items.length,2);
  const domain=await(await get(`/links?domainId=${secondary}`)).json();assert.equal(domain.items[0].id,records[2].id);
  const trash=await(await get('/links?status=deleted')).json();assert.deepEqual(trash.items.map(x=>x.id),[records[3].id]);
  assert.deepEqual(await(await get('/links?q=absent')).json(),{items:[],nextCursor:null});
  for(const query of ['limit=0','limit=201','limit=1&limit=2','q=a&q=b','sort=unknown','cursor=fake',`q=beta&cursor=${p.nextCursor}`]) {
    const response=await get('/links?'+query);assert.equal(response.status,400);
  }
  assert.deepEqual(effects(db),before);
});

test('memo and tag searches combine with filters, and continuation is bound to the chosen order',async t=>{
  const {app,db,post,get}=setup(t);
  const {createAdminClient}=await import('@shoug-link/admin-sdk');
  const api=createAdminClient({origin:config.origin,accessToken:async()=>'synthetic.token',transport(request){
    request.headers.set('cf-access-jwt-assertion',assertion);
    return app.fetch(request);
  }});
  db.prepare("INSERT INTO tags VALUES (?,'Review 共有','review 共有',NULL,1)").run(primary);
  const ids=[];
  for (let i=0;i<4;i++) {
    const response=await post({destinationUrl:'https://target.test/'+i,slug:'item-'+i,
      description:i%2===0?'読書メモ 100%_':'',tagIds:i>0?[primary]:[]},{'Idempotency-Key':'search-'+i});
    assert.equal(response.status,201);
    const {id}=await response.json();
    ids.push(id);
    db.prepare('UPDATE links SET created_at=?,updated_at=?,is_favorite=? WHERE id=?')
      .run(i<2?10:20,i%2?40:50,Number(i===2),id);
  }
  const before=effects(db);
  const matches=async filters=>(await api.listLinks(filters)).items.map(row=>row.id).sort();
  assert.deepEqual(await matches({q:'EM-1'}),[ids[1]]);
  assert.deepEqual(await matches({q:'https://target.test/2'}),[ids[2]]);
  const memoPage=await api.listLinks({q:'読書メモ',limit:1,sort:'oldest'});
  assert.equal(memoPage.items[0].id,ids[0]);
  assert.ok(memoPage.nextCursor);
  const lastMemo=await api.listLinks({q:'読書メモ',limit:1,sort:'oldest',cursor:memoPage.nextCursor});
  assert.deepEqual(lastMemo.items.map(row=>row.id),[ids[2]]);
  assert.equal(lastMemo.nextCursor,null);
  assert.deepEqual(await matches({q:'読書メモ'}),[ids[0],ids[2]].sort());
  assert.deepEqual(await matches({q:'%_'}),[ids[0],ids[2]].sort());
  assert.deepEqual(await matches({q:'REVIEW 共有'}),ids.slice(1).sort());
  assert.deepEqual(await matches({q:'共有',tagIds:primary,favorite:true}),[ids[2]]);
  assert.deepEqual(await matches({q:'存在しない'}),[]);
  const group=(a,b)=>[ids[a],ids[b]].sort();
  const oldest=[...group(0,1),...group(2,3)];
  const updated=[...group(0,2).reverse(),...group(1,3).reverse()];
  for(const [sort,expected] of [['oldest',oldest],['newest',oldest.toReversed()],['updated',updated]]) {
    const seen=[];
    let cursor;
    do {
      const page=await api.listLinks({sort,limit:1,cursor});
      assert.equal(page.items.length,1);
      seen.push(page.items[0].id);
      assert.ok(seen.length<=ids.length);
      cursor=page.nextCursor;
      if (seen.length===1) {
        const other=sort==='newest'?'oldest':'newest';
        await problem(await get('/links?sort='+other+'&cursor='+cursor),400,'invalid_cursor');
      }
    } while (cursor);
    assert.deepEqual(seen,expected);
  }
  assert.equal((await api.listLinks({limit:1})).nextCursor,(await api.listLinks({limit:1,sort:'newest'})).nextCursor);
  for (const query of ['sort=oldest&sort=updated','sort=updated%20desc']) {
    await problem(await get('/links?'+query),400,'invalid_list_query');
  }
  assert.deepEqual(effects(db),before);
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await problem(await get('/links?q=Review&sort=updated'),403,'links_read_denied');
  await problem(await get('/links?'+new URLSearchParams({q:'存在しない'})),403,'links_read_denied');
});

test('favorite edits preserve revision, replay, history and filtered continuation semantics', async t => {
  const { app, db, post, patch, get } = setup(t, { permissions: ['links:create', 'links:read', 'links:update'] });
  const { createAdminClient } = await import('@shoug-link/admin-sdk');
  const api = createAdminClient({
    origin: config.origin,
    accessToken: async () => 'synthetic.token',
    transport(request) {
      request.headers.set('cf-access-jwt-assertion', assertion);
      return app.request(request);
    },
  });
  const created = await post({ ...secretFree, title: '保管' });
  const { id } = await created.json();
  const second = await api.createLink(secretFree, 'second');
  const headers = { 'If-Match': created.headers.get('ETag') };
  await problem(await patch(id, { isFavorite: 1 }, headers), 422, 'invalid_link');
  await problem(await get('/links?favorite=1'), 400, 'invalid_list_query');
  const page = await api.listLinks({ favorite: false, limit: 1 });
  assert.ok(page.nextCursor);
  await problem(await get('/links?favorite=true&cursor=' + page.nextCursor), 400, 'invalid_cursor');
  const write = { idempotencyKey: 'favorite', ifMatch: headers['If-Match'] };
  const saved = await api.updateLink(id, { isFavorite: true }, write);
  assert.equal(saved.isFavorite, true);
  assert.equal(saved.revision, 2);
  assert.deepEqual((await api.listLinks({ favorite: true, q: '保管', status: 'active' })).items, [saved]);
  assert.deepEqual((await api.listLinks({ favorite: false })).items.map(item => item.id), [second.id]);
  await problem(await patch(id, { isFavorite: false }, { ...headers, 'Idempotency-Key': 'favorite' }), 409, 'idempotency_conflict');
  await problem(await patch(id, { isFavorite: false }, headers), 412, 'revision_mismatch');
  const cleared = await api.updateLink(id, { isFavorite: false }, { idempotencyKey: 'clear', ifMatch: saved.etag });
  assert.equal(cleared.isFavorite, false);
  assert.deepEqual(await api.updateLink(id, { isFavorite: true }, write), saved);
  assert.equal((await api.getLinkVersion(id, 2)).snapshot.isFavorite, true);
  assert.deepEqual((await api.listLinks({ favorite: true })).items, []);
  assert.deepEqual(effects(db), [2, 2, 4, 4, 4, 4]);
});

test('list default page is 50, explicit limit may be 200',async t=>{
  const {db,get}=setup(t);
  const insert=db.prepare(`INSERT INTO links(id,destination_url,title,status,redirect_status,is_favorite,query_policy,revision,created_at,updated_at)
    VALUES (?,'https://example.test/a','Synthetic','active',302,0,'discard',1,123,123)`);
  const reserve=db.prepare(`INSERT INTO public_urls(id,link_id,domain_id,normalized_slug,is_primary,enabled,created_at) VALUES(?,?,?,?,1,1,123)`);
  for(let n=1;n<=51;n++){
    const id=`10000000-0000-7000-8000-${String(n).padStart(12,'0')}`;
    insert.run(id);reserve.run('reservation-'+n,id,primary,'item-'+n);
  }
  const first=await(await get('/links')).json();assert.equal(first.items.length,50);assert.ok(first.nextCursor);
  const next=await(await get('/links?cursor='+first.nextCursor)).json();assert.equal(next.items.length,1);assert.equal(next.nextCursor,null);
  assert.equal((await(await get('/links?limit=200')).json()).items.length,51);
});

test('list fixed Access owner and live read grant; denied is never empty success',async t=>{
  let revoked=false;
  const {db,get,post}=setup(t,{beforeList(db){if(revoked)db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");}});
  assert.deepEqual(await(await get('/links')).json(),{items:[],nextCursor:null});
  assert.equal((await post()).status,201);
  await problem(await get('/links',await signed({subject:'not-an-owner'})),401,'access_required');
  await problem(await get('/links',await signed({audience:'b'.repeat(64)})),401,'access_required');
  revoked=true;await problem(await get('/links'),403,'links_read_denied');
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
});

test('PATCH guarded revision, original immutable replay, no new URL reservation and no secret-bearing response copy',async t=>{
  const {db,post,get,patch}=setup(t,{permissions:['links:create','links:read','links:update']});
  const created=await post({...secretFree,title:'Original',description:'original note'});const old=await created.json();const tag=created.headers.get('ETag');
  const body={destinationUrl:'https://example.test/new?value=synthetic-edit-secret',title:' New title ',description:null,status:'paused'};
  const [first,replay]=await Promise.all([patch(old.id,body,{'If-Match':tag}),patch(old.id,body,{'If-Match':tag})]);
  assert.equal(first.status,200);assert.equal(replay.status,200);const updated=await first.json();
  assert.deepEqual(await replay.json(),updated);assert.equal(updated.revision,2);assert.equal(updated.title,'New title');assert.equal(updated.description,null);
  assert.equal(updated.status,'paused');assert.equal(updated.shortUrl,old.shortUrl);assert.equal(updated.createdAt,old.createdAt);
  assert.deepEqual(effects(db),[1,1,2,2,2,2]);
  assert.equal(first.headers.get('ETag'),`"sl-${old.id}-v2"`);assert.equal(first.headers.get('Cache-Control'),'no-store, no-transform');
  const next=await patch(old.id,{title:'Another',status:'active'},{'If-Match':first.headers.get('ETag'),'Idempotency-Key':'edit-key-2'});
  assert.equal(next.status,200);assert.equal((await next.json()).revision,3);
  assert.deepEqual(await(await patch(old.id,body,{'If-Match':tag})).json(),updated);
  await problem(await patch(old.id,{title:'different'},{'If-Match':tag}),409,'idempotency_conflict');
  await problem(await patch(old.id,{title:'stale'},{'If-Match':tag,'Idempotency-Key':'stale-new'}),412,'revision_mismatch');
  const versions=db.prepare('SELECT version,change_type,snapshot_json FROM link_versions ORDER BY version').all();
  assert.deepEqual(versions.map(v=>v.change_type),['create','edit','edit']);
  assert.equal(JSON.parse(versions[0].snapshot_json).title,'Original');assert.equal(JSON.parse(versions[1].snapshot_json).title,'New title');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM audit_logs WHERE action='link.edit'").get().n,2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM outbox_events WHERE event_type='link.edit'").get().n,2);
  assert.ok(db.prepare("SELECT response_json FROM idempotency_keys WHERE operation='admin-v1-edit'").all().every(x=>!x.response_json.includes('synthetic-edit-secret')&&!x.response_json.includes('New title')));
  const current=await get(`/links/${old.id}`);assert.equal(current.headers.get('ETag'),`"sl-${old.id}-v3"`);
  db.exec("DELETE FROM principal_permissions WHERE permission='links:update'");
  await problem(await patch(old.id,body,{'If-Match':tag}),403,'links_update_denied');
  assert.deepEqual(effects(db),[1,1,3,3,3,3]);
});

test('PATCH missing/unsafe tags, unsupported or empty mutation, loop and deleted state fail without side effects',async t=>{
  const {db,post,patch}=setup(t,{permissions:['links:create','links:read','links:update']});
  const made=await post();const {id}=await made.json();const tag=made.headers.get('ETag');
  await problem(await patch(id,{title:'x'}),428,'if_match_required');
  for(const value of ['*',`W/${tag}`,`"sl-${secondary}-v1"`,'invalid'])await problem(await patch(id,{title:'x'},{'If-Match':value}),412,'revision_mismatch');
  for(const value of [{},{slug:'other'},{status:'deleted'},{destinationUrl:'file:///etc/passwd'},{destinationUrl:'https://short.test/loop'},{destinationUrl:'https://other-short.test../loop'},{destinationUrl:'https://u:p@example.test/a'}]) {
    await problem(await patch(id,value,{'If-Match':tag}),422,'invalid_link');
  }
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
  db.prepare("UPDATE links SET status='deleted',deleted_at=123,deleted_from_status='active' WHERE id=?").run(id);
  db.prepare('UPDATE public_urls SET enabled=0,deleted_at=123 WHERE link_id=?').run(id);
  await problem(await patch(id,{title:'x'},{'If-Match':tag}),409,'link_deleted');
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
});

test('PATCH requires independent live read/update grants even at D1 mutation; fixed owner cannot be bypassed',async t=>{
  let revoke=false;
  const {db,post,patch}=setup(t,{permissions:['links:create','links:read','links:update'],beforeBatch(db){if(revoke)db.exec("DELETE FROM principal_permissions WHERE permission='links:update'");}});
  const made=await post();const {id}=await made.json();const tag=made.headers.get('ETag');
  await problem(await patch(id,{title:'x'},{'If-Match':tag},await signed({subject:'another'})),401,'access_required');
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await problem(await patch(id,{title:'x'},{'If-Match':tag}),403,'links_update_denied');
  db.prepare('INSERT INTO principal_permissions VALUES(?,?,123)').run(actorId,'links:read');
  revoke=true;await problem(await patch(id,{title:'x'},{'If-Match':tag}),403,'links_update_denied');
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
  assert.equal(db.prepare('SELECT revision FROM links').get().revision,1);
});

test('concurrent different edits allow one CAS; a late event failure rolls back all mutation effects',async t=>{
  const {db,post,patch}=setup(t,{permissions:['links:create','links:read','links:update']});
  const made=await post();const {id}=await made.json();const tag=made.headers.get('ETag');
  const responses=await Promise.all([patch(id,{title:'a'},{'If-Match':tag,'Idempotency-Key':'compete-a'}),patch(id,{title:'b'},{'If-Match':tag,'Idempotency-Key':'compete-b'})]);
  assert.deepEqual(responses.map(x=>x.status).sort(),[200,412]);
  assert.deepEqual(effects(db),[1,1,2,2,2,2]);
  db.exec("CREATE TRIGGER synthetic_edit_outbox_failure BEFORE INSERT ON outbox_events WHEN NEW.event_type='link.edit' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
  await problem(await patch(id,{title:'failed'},{'If-Match':`"sl-${id}-v2"`,'Idempotency-Key':'rollback'}),500,'unexpected_failure');
  assert.deepEqual(effects(db),[1,1,2,2,2,2]);assert.equal(db.prepare('SELECT revision FROM links').get().revision,2);
  assert.notEqual(db.prepare('SELECT title FROM links').get().title,'failed');
});

const soon=()=>Math.floor(Date.now()/1000)+2;
async function waitExpiry(exp) {await new Promise(resolve=>setTimeout(resolve,Math.max(0,exp*1000-Date.now()+15)));}

test('signed assertion must have an integral NumericDate',async t=>{
  const {get}=setup(t);
  const invalid=await signed({expires:Math.floor(Date.now()/1000)+30.5});
  await problem(await get('/links',invalid),401,'access_required');
});

test('old POST cannot write after signed expiry during D1 admission-to-batch delay',async t=>{
  const exp=soon();const jwt=await signed({expires:exp});
  const {db,post,batches}=setup(t,{beforeBatch:()=>waitExpiry(exp)});
  await problem(await post(secretFree,{},jwt),401,'access_required');
  assert.equal(batches(),1);assert.deepEqual(effects(db),[0,0,0,0,0,0]);
});

test('PATCH expiry between guarded UPDATE and final idempotency effect rolls back the whole D1 batch',async t=>{
  let exp=null;
  const {db,post,patch,batches}=setup(t,{permissions:['links:create','links:read','links:update'],
    async beforeStatement(sql){if(exp!==null&&sql.startsWith('INSERT INTO idempotency_keys'))await waitExpiry(exp);}});
  const made=await post();const {id}=await made.json();const tag=made.headers.get('ETag');
  exp=soon();const jwt=await signed({expires:exp});
  await problem(await patch(id,{title:'must not commit'},{'If-Match':tag},jwt),401,'access_required');
  assert.equal(batches(),2);assert.deepEqual(effects(db),[1,1,1,1,1,1]);
  assert.equal(db.prepare('SELECT revision FROM links').get().revision,1);
});

test('list expiry after the authorized read withholds data instead of empty or successful page',async t=>{
  let exp=null;
  const {db,post,get}=setup(t,{afterList:async()=>{if(exp!==null)await waitExpiry(exp);}});
  assert.equal((await post()).status,201);
  exp=soon();const jwt=await signed({expires:exp});
  await problem(await get('/links',jwt),401,'access_required');
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
});

test('edit committed while authorized but expired readback returns no data; fresh signed retry settles the original effect',async t=>{
  let exp=null;
  const {db,post,patch}=setup(t,{permissions:['links:create','links:read','links:update'],
    async afterFirst(sql){if(exp!==null&&sql.includes('SELECT v.snapshot_json'))await waitExpiry(exp);}});
  const made=await post();const {id}=await made.json();const tag=made.headers.get('ETag');
  exp=soon();const jwt=await signed({expires:exp});const body={title:'one retained edit'};
  const denied=await patch(id,body,{'If-Match':tag},jwt);
  assert.equal(denied.headers.get('ETag'),null);assert.equal(denied.headers.get('Location'),null);
  await problem(denied,401,'access_required');
  assert.deepEqual(effects(db),[1,1,2,2,2,2]);exp=null;
  const retry=await patch(id,body,{'If-Match':tag},await signed());assert.equal(retry.status,200);
  assert.equal((await retry.json()).title,'one retained edit');assert.deepEqual(effects(db),[1,1,2,2,2,2]);
});

test('expired edit idempotency key retained for stale or failed transaction and may be reused only after a successful current CAS',async t=>{
  const {db,post,patch}=setup(t,{permissions:['links:create','links:read','links:update']});
  const made=await post();const {id}=await made.json();const tag=made.headers.get('ETag');
  const first=await patch(id,{title:'old'},{'If-Match':tag});assert.equal(first.status,200);
  const tag2=first.headers.get('ETag');
  db.exec("UPDATE idempotency_keys SET expires_at=1 WHERE operation='admin-v1-edit'");
  const keyRow=()=>({...db.prepare("SELECT * FROM idempotency_keys WHERE operation='admin-v1-edit'").get()});
  const oldKey=keyRow();
  await problem(await patch(id,{title:'stale'},{'If-Match':tag}),412,'revision_mismatch');assert.deepEqual(keyRow(),oldKey);
  db.exec("CREATE TRIGGER synthetic_edit_final_failure BEFORE INSERT ON idempotency_keys WHEN NEW.operation='admin-v1-edit' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
  await problem(await patch(id,{title:'failed'},{'If-Match':tag2}),500,'unexpected_failure');assert.deepEqual(keyRow(),oldKey);
  assert.deepEqual(effects(db),[1,1,2,2,2,2]);db.exec('DROP TRIGGER synthetic_edit_final_failure');
  const body={title:'reused after expiry'};const success=await patch(id,body,{'If-Match':tag2});assert.equal(success.status,200);
  const row=keyRow();assert.notEqual(row.request_hash,oldKey.request_hash);assert.ok(row.expires_at>Date.now());
  assert.deepEqual(await(await patch(id,body,{'If-Match':tag2})).json(),await success.json());assert.deepEqual(effects(db),[1,1,3,3,3,2]);
});

test('an asynchronously completed PATCH body after expiry cannot dispatch any mutation batch',async t=>{
  const {db,post,app,batches}=setup(t,{permissions:['links:create','links:read','links:update']});
  const made=await post();const {id}=await made.json();const tag=made.headers.get('ETag');
  const exp=soon();const jwt=await signed({expires:exp});
  const body=new ReadableStream({async start(controller){await waitExpiry(exp);controller.enqueue(new TextEncoder().encode('{"title":"late body"}'));controller.close();}});
  const response=await app.fetch(new Request(`${hostname}/links/${id}`,{method:'PATCH',body,duplex:'half',headers:{
    authorization:'Bearer synthetic.token','cf-access-jwt-assertion':jwt,'Content-Type':'application/json','Idempotency-Key':'late-body','If-Match':tag,
  }}));
  await problem(response,401,'access_required');assert.equal(batches(),1);assert.deepEqual(effects(db),[1,1,1,1,1,1]);
});

const allLinkPermissions=['links:create','links:read','links:update','links:delete','links:restore'];
const reservations=db=>db.prepare('SELECT id,link_id,domain_id,normalized_slug,is_primary FROM public_urls ORDER BY id').all();

test('dedicated DELETE and restore keep all URL reservations and reproduce exact revisions/replays',async t=>{
  const {db,post,get,patch,changeState}=setup(t,{permissions:allLinkPermissions});
  const made=await post({...secretFree,slug:'permanent',title:'keep title'});assert.equal(made.status,201);
  const initial=await made.json(),tag=made.headers.get('ETag');
  db.prepare('INSERT INTO public_urls(id,link_id,domain_id,normalized_slug,is_primary,enabled,created_at) VALUES(?,?,?,?,0,1,123)')
    .run('synthetic-alias-id',initial.id,secondary,'alias');
  const reserved=reservations(db);
  const [first,replay]=await Promise.all([changeState(initial.id,'delete',{'If-Match':tag}),changeState(initial.id,'delete',{'If-Match':tag})]);
  assert.equal(first.status,200);assert.equal(replay.status,200);const deleted=await first.json();
  assert.equal(deleted.status,'deleted');assert.equal(deleted.revision,2);assert.equal(deleted.shortUrl,initial.shortUrl);
  assert.deepEqual(await replay.json(),deleted);assert.deepEqual(reservations(db),reserved);
  assert.equal(db.prepare('SELECT enabled FROM public_urls WHERE is_primary=1').get().enabled,0);
  assert.deepEqual((await(await get('/links')).json()).items,[]);
  assert.equal((await(await get('/links?status=deleted')).json()).items[0].id,initial.id);
  await problem(await post({destinationUrl:'https://example.test/reuse',slug:'permanent'},{'Idempotency-Key':'reuse'}),409,'slug_taken');
  await problem(await patch(initial.id,{status:'active'},{'If-Match':first.headers.get('ETag')}),409,'link_deleted');
  const restoredResponse=await changeState(initial.id,'restore',{'If-Match':first.headers.get('ETag'),'Idempotency-Key':'delete-key-1'});
  assert.equal(restoredResponse.status,200);const restored=await restoredResponse.json();
  assert.equal(restored.status,'active');assert.equal(restored.revision,3);assert.equal(restored.shortUrl,initial.shortUrl);assert.equal(restored.title,'keep title');
  assert.deepEqual(reservations(db),reserved);assert.equal(db.prepare('SELECT enabled FROM public_urls WHERE is_primary=1').get().enabled,1);
  assert.deepEqual(await(await changeState(initial.id,'delete',{'If-Match':tag})).json(),deleted);
  assert.deepEqual(await(await changeState(initial.id,'restore',{'If-Match':first.headers.get('ETag'),'Idempotency-Key':'delete-key-1'})).json(),restored);
  await problem(await changeState(initial.id,'delete',{'If-Match':restoredResponse.headers.get('ETag')}),409,'idempotency_conflict');
  assert.deepEqual(effects(db),[1,2,3,3,3,3]);
  const versions=db.prepare('SELECT version,change_type,snapshot_json FROM link_versions ORDER BY version').all();
  assert.deepEqual(versions.map(x=>x.change_type),['create','delete','restore']);
  assert.deepEqual(versions.map(x=>JSON.parse(x.snapshot_json).primaryEnabled),[1,0,1]);
  assert.deepEqual(db.prepare('SELECT action FROM audit_logs ORDER BY rowid').all().map(x=>x.action),['link.create','link.delete','link.restore']);
  assert.deepEqual(db.prepare('SELECT event_type FROM outbox_events ORDER BY rowid').all().map(x=>x.event_type),['link.create','link.delete','link.restore']);
  assert.ok(db.prepare("SELECT response_json FROM idempotency_keys WHERE operation IN ('admin-v1-delete','admin-v1-restore')").all()
    .every(x=>!x.response_json.includes('synthetic-private-value')&&!x.response_json.includes('keep title')));
});

test('restore preserves prior paused state, blocks disabled domain and current self-loop, never reserves a new slug',async t=>{
  const {db,post,patch,changeState}=setup(t,{permissions:allLinkPermissions});
  const made=await post();const {id}=await made.json();const tag=made.headers.get('ETag');
  const paused=await patch(id,{status:'paused'},{'If-Match':tag});assert.equal(paused.status,200);
  const reserved=reservations(db);
  db.prepare("UPDATE domains SET status='disabled' WHERE id=?").run(primary);
  const deleted=await changeState(id,'delete',{'If-Match':paused.headers.get('ETag')});assert.equal(deleted.status,200);
  const deletedTag=deleted.headers.get('ETag');const before=effects(db);
  await problem(await changeState(id,'restore',{'If-Match':deletedTag}),422,'domain_unavailable');
  assert.deepEqual(effects(db),before);
  db.prepare("UPDATE domains SET status='active' WHERE id=?").run(primary);
  db.prepare("INSERT INTO domains VALUES (?, 'example.test','active',0,123,123,123)").run('00000000-0000-7000-8000-000000000003');
  await problem(await changeState(id,'restore',{'If-Match':deletedTag}),422,'invalid_link');assert.deepEqual(effects(db),before);
  // Only this synthetic fixture is removed; never rewrite public reservations.
  db.prepare("DELETE FROM domains WHERE hostname='example.test'").run();
  const restored=await changeState(id,'restore',{'If-Match':deletedTag});assert.equal(restored.status,200);
  assert.equal((await restored.json()).status,'paused');assert.deepEqual(reservations(db),reserved);
  assert.equal(db.prepare('SELECT enabled FROM public_urls WHERE is_primary=1').get().enabled,1);
});

test('transition conditions require strong target revision, exact key and bodyless DELETE/restore, before no writes',async t=>{
  const {db,post,changeState}=setup(t,{permissions:allLinkPermissions});
  const made=await post();const {id}=await made.json();const tag=made.headers.get('ETag');
  await problem(await changeState(id,'delete'),428,'if_match_required');
  await problem(await changeState(id,'restore'),428,'if_match_required');
  for(const value of ['*',`W/${tag}`,`"sl-${secondary}-v1"`,'invalid'])await problem(await changeState(id,'delete',{'If-Match':value}),412,'revision_mismatch');
  await problem(await changeState(id,'delete',{'If-Match':tag,'Idempotency-Key':''}),400,'idempotency_key_required');
  await problem(await changeState(id,'delete',{'If-Match':tag},assertion,{body:'{}'}),400,'unexpected_body_or_query');
  await problem(await changeState(id,'restore',{'If-Match':tag},assertion,{query:'?actor=other'}),400,'unexpected_body_or_query');
  await problem(await changeState(id,'restore',{'If-Match':tag}),412,'revision_mismatch');
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
  const deleted=await changeState(id,'delete',{'If-Match':tag});assert.equal(deleted.status,200);
  await problem(await changeState(id,'restore',{'If-Match':tag}),412,'revision_mismatch');
  await problem(await changeState(id,'delete',{'If-Match':deleted.headers.get('ETag'),'Idempotency-Key':'new-delete'}),412,'revision_mismatch');
  assert.deepEqual(effects(db),[1,1,2,2,2,2]);
  const restoreHeaders={'If-Match':deleted.headers.get('ETag'),'Content-Length':'0'};
  await problem(await changeState(id,'restore',restoreHeaders,assertion,{body:' '}),400,'unexpected_body_or_query');
  assert.deepEqual(effects(db),[1,1,2,2,2,2]);
  const restored=await changeState(id,'restore',restoreHeaders,assertion,{body:new Uint8Array(0)});
  assert.equal(restored.status,200);
});

test('delete and restore permissions are independent, fixed owner and late revoke remain fail-closed',async t=>{
  let revoke=false;
  const {db,post,changeState}=setup(t,{permissions:['links:create','links:read','links:delete'],
    beforeBatch(db){if(revoke)db.exec("DELETE FROM principal_permissions WHERE permission='links:restore'");}});
  const made=await post();const {id}=await made.json();const tag=made.headers.get('ETag');
  await problem(await changeState(id,'delete',{'If-Match':tag},await signed({subject:'not-the-owner'})),401,'access_required');
  await problem(await changeState(id,'delete',{'If-Match':tag},await signed({audience:'b'.repeat(64)})),401,'access_required');
  const deleted=await changeState(id,'delete',{'If-Match':tag});assert.equal(deleted.status,200);
  const deletedTag=deleted.headers.get('ETag');
  await problem(await changeState(id,'restore',{'If-Match':deletedTag}),403,'links_restore_denied');
  db.prepare('INSERT INTO principal_permissions VALUES(?,?,123)').run(actorId,'links:restore');
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await problem(await changeState(id,'restore',{'If-Match':deletedTag}),403,'links_restore_denied');
  db.prepare('INSERT INTO principal_permissions VALUES(?,?,123)').run(actorId,'links:read');
  revoke=true;await problem(await changeState(id,'restore',{'If-Match':deletedTag}),403,'links_restore_denied');
  assert.deepEqual(effects(db),[1,1,2,2,2,2]);assert.equal(db.prepare('SELECT status FROM links').get().status,'deleted');
  revoke=false;db.prepare('INSERT INTO principal_permissions VALUES(?,?,123)').run(actorId,'links:restore');
  db.exec("DELETE FROM principal_permissions WHERE permission='links:delete'");
  const restored=await changeState(id,'restore',{'If-Match':deletedTag});assert.equal(restored.status,200);
  await problem(await changeState(id,'delete',{'If-Match':tag}),403,'links_delete_denied');
  assert.deepEqual(effects(db),[1,1,3,3,3,3]);
});

test('concurrent transitions use exact revision CAS, failure at late outbox rolls back link and reservation',async t=>{
  const {db,post,changeState}=setup(t,{permissions:allLinkPermissions});
  const made=await post();const {id}=await made.json();const tag=made.headers.get('ETag');
  const results=await Promise.all([changeState(id,'delete',{'If-Match':tag,'Idempotency-Key':'delete-a'}),changeState(id,'delete',{'If-Match':tag,'Idempotency-Key':'delete-b'})]);
  assert.deepEqual(results.map(x=>x.status).sort(),[200,412]);
  const deletedTag=results.find(x=>x.status===200).headers.get('ETag');const before=effects(db);
  db.exec("CREATE TRIGGER synthetic_restore_failure BEFORE INSERT ON outbox_events WHEN NEW.event_type='link.restore' BEGIN SELECT RAISE(ABORT,'fixture rollback'); END");
  await problem(await changeState(id,'restore',{'If-Match':deletedTag}),500,'unexpected_failure');
  assert.deepEqual(effects(db),before);assert.equal(db.prepare('SELECT status FROM links').get().status,'deleted');
  assert.equal(db.prepare('SELECT enabled FROM public_urls').get().enabled,0);
  db.exec('DROP TRIGGER synthetic_restore_failure');
  const pair=await Promise.all([changeState(id,'restore',{'If-Match':deletedTag,'Idempotency-Key':'restore-a'}),changeState(id,'restore',{'If-Match':deletedTag,'Idempotency-Key':'restore-b'})]);
  assert.deepEqual(pair.map(x=>x.status).sort(),[200,412]);assert.deepEqual(effects(db),[1,1,3,3,3,3]);
});

test('restore assertion expiry before final batch completion rolls back reservation and all effects',async t=>{
  let exp=null;
  const {db,post,changeState}=setup(t,{permissions:allLinkPermissions,async beforeStatement(sql){if(exp!==null&&sql.startsWith('INSERT INTO idempotency_keys'))await waitExpiry(exp);}});
  const made=await post();const {id}=await made.json();const deleted=await changeState(id,'delete',{'If-Match':made.headers.get('ETag')});
  const before=effects(db),reserved=reservations(db);
  const deletedTag=deleted.headers.get('ETag');exp=soon();const jwt=await signed({expires:exp});
  await problem(await changeState(id,'restore',{'If-Match':deletedTag},jwt),401,'access_required');
  assert.deepEqual(effects(db),before);assert.deepEqual(reservations(db),reserved);
  assert.equal(db.prepare('SELECT revision FROM links').get().revision,2);assert.equal(db.prepare('SELECT enabled FROM public_urls').get().enabled,0);
  exp=null;assert.equal((await changeState(id,'restore',{'If-Match':deletedTag},await signed())).status,200);
  assert.deepEqual(effects(db),[1,1,3,3,3,3]);
});

test('history keyset remains stable across edits and exposes only approved settings',async t=>{
  const {post,patch,get,db}=setup(t,{permissions:['links:create','links:read','links:update']});
  const created=await post({...secretFree,title:'Previous'});
  const {id}=await created.json();
  const path=`/links/${id}/versions`;
  const second=await patch(id,{title:'Current'},{'If-Match':created.headers.get('ETag')});
  assert.equal(second.status,200);
  assert.equal(created.headers.get('Cache-Control'),'no-store, no-transform');
  assert.equal(second.headers.get('Cache-Control'),'no-store, no-transform');
  assert.equal(second.headers.get('ETag'),'"sl-'+id+'-v2"');
  const current=await get('/links/'+id);
  assert.equal(current.headers.get('Cache-Control'),'no-store, no-transform');
  assert.equal(current.headers.get('ETag'),second.headers.get('ETag'));
  const page=await get(path+'?limit=1');
  assert.equal(page.headers.get('cache-control'),'no-store');
  const {items,nextCursor}=await page.json();
  assert.deepEqual(items.map(x=>[x.version,x.changeType]),[[2,'edit']]);
  assert.deepEqual(Object.keys(items[0]).sort(),['changeType','createdAt','restoredFromVersion','version']);
  const third=await patch(id,{status:'paused'},{'If-Match':second.headers.get('ETag'),'Idempotency-Key':'third'});
  assert.equal(third.status,200);
  const rest=await (await get(path+'?cursor='+nextCursor)).json();
  assert.deepEqual(rest.items.map(x=>x.version),[1]);
  assert.equal(rest.nextCursor,null);
  db.exec("UPDATE link_versions SET snapshot_json=json_set(snapshot_json,'$.credential','synthetic-private','$.usedCount',13) WHERE version=1");
  const detail=await get(path+'/1');
  assert.equal(detail.headers.get('cache-control'),'no-store');
  const {snapshot}=await detail.json();
  assert.equal(snapshot.title,'Previous');
  assert.deepEqual(Object.keys(snapshot).sort(),['description','destinationUrl','domainId','expiresAt','folderId','isFavorite','rules','slug','startsAt','status','tagIds','title','usageLimit']);
  assert.equal((await (await get(path+'/2')).json()).snapshot.title,'Current');
  for(const query of ['limit=0','limit=201','limit=2&limit=1','q=a','cursor='+nextCursor+'.1','cursor=bad.1']){
    assert.equal((await get(path+'?'+query)).status,400);
  }
  for(const version of ['0','01','-1','4','9007199254740992']){
    await problem(await get(path+'/'+version),404,'not_found');
  }
  db.exec('UPDATE link_versions SET schema_version=2 WHERE version=1');
  await problem(await get(path+'/1'),503,'unsupported_snapshot');
});

test('history denies revoked reads and separates missing links from empty pages',async t=>{
  let revoke=false;
  const {db,get,post}=setup(t,{beforeList(db){if(revoke)db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");}});
  const {id}=await (await post()).json();
  const path=`/links/${id}/versions`;
  await problem(await get('/links/aaaaaaaa-aaaa-7aaa-8aaa-aaaaaaaaaaaa/versions'),404,'not_found');
  assert.deepEqual(await (await get(path+'?cursor='+id+'.1')).json(),{items:[],nextCursor:null});
  revoke=true;
  await problem(await get(path),403,'links_read_denied');
  await problem(await get(path+'/1'),403,'links_read_denied');
  assert.equal(db.prepare('SELECT count(*) n FROM link_versions').get().n,1);
});

test('reject raw backslashes before reserving or editing a link and preserve encoded ones', async t => {
  const { default: redirect } = await import('../../redirect-worker/dist/index.js');
  const { binding, db, post, patch } = setup(t, { permissions: ['links:create', 'links:read', 'links:update'] });
  const initial = effects(db);
  for (const suffix of ['a\\b', '?q=a\\b', '#a\\b']) {
    await problem(await post({ destinationUrl: 'https://example.test/' + suffix }), 422, 'invalid_link');
  }
  assert.deepEqual(effects(db), initial);
  const destinationUrl = 'https://example.test/?q=a%5Cb#c%5Cd';
  const created = await post({ destinationUrl });
  assert.equal(created.status, 201);
  const { id, shortUrl } = await created.json();
  const beforeEdit = effects(db);
  await problem(await patch(id, { destinationUrl: 'https://example.test/#a\\b' }, {
    'If-Match': created.headers.get('ETag'),
  }), 422, 'invalid_link');
  assert.deepEqual(effects(db), beforeEdit);
  const response = await redirect.fetch(new Request(shortUrl), { CORE_DB: binding });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('Location'), destinationUrl);
});

test('admin writes immediately control public redirects on the same migrated Core database',async t=>{
  const {default:redirect}=await import('../../redirect-worker/dist/index.js');
  const {db,post,patch,changeState}=setup(t,{permissions:[
    'links:create','links:read','links:update','links:delete','links:restore',
  ]});
  const CORE_DB={prepare(sql){
    return {bind(...args){return {async first(){return db.prepare(sql).get(...args)??null;}};}};
  }};
  const created=await post({...secretFree,slug:'lifecycle'});
  assert.equal(created.status,201);
  const {id,shortUrl}=await created.json();
  const check=async (status,location=null)=>{
    for(const method of ['GET','HEAD']){
      const response=await redirect.fetch(new Request(shortUrl+'?ignored=1',{method}),{CORE_DB});
      assert.equal(response.status,status);
      assert.equal(response.headers.get('Location'),location);
      assert.match(response.headers.get('Cache-Control'),/no-store/);
      if(method==='HEAD')assert.equal(await response.text(),'');
    }
  };
  await check(302,secretFree.destinationUrl);
  const paused=await patch(id,{status:'paused'},{'If-Match':created.headers.get('ETag')});
  assert.equal(paused.status,200);
  await check(410);
  const destinationUrl='https://example.test/revised';
  const active=await patch(id,{status:'active',destinationUrl},{
    'If-Match':paused.headers.get('ETag'),'Idempotency-Key':'resume',
  });
  assert.equal(active.status,200);
  await check(302,destinationUrl);
  const deleted=await changeState(id,'delete',{'If-Match':active.headers.get('ETag')});
  assert.equal(deleted.status,200);
  await check(410);
  await problem(await post({...secretFree,slug:'LIFECYCLE'},{'Idempotency-Key':'reuse'}),409,'slug_taken');
  const restored=await changeState(id,'restore',{'If-Match':deleted.headers.get('ETag')});
  assert.equal(restored.status,200);
  await check(302,destinationUrl);
});

test('SDK round trip through signed Access assertion, Hono, and Core transactions', async t => {
  const { createAdminClient, compareLinkVersions } = await import('@shoug-link/admin-sdk');
  const { app } = setup(t, { permissions: ['links:read', 'links:create', 'links:update', 'links:delete', 'links:restore'] });
  const api = createAdminClient({
    origin: config.origin,
    accessToken: async () => 'synthetic.token',
    transport(request) {
      assert.equal(request.headers.get('Authorization'), 'Bearer synthetic.token');
      assert.equal(request.headers.has('cf-access-jwt-assertion'), false);
      request.headers.set('cf-access-jwt-assertion', assertion);
      return app.request(request);
    },
  });
  const created = await api.createLink(secretFree, 'sdk-create');
  assert.deepEqual(await api.createLink(secretFree, 'sdk-create'), created);
  const { id, etag } = created;
  assert.deepEqual(await api.getLink(id), created);
  const changed = await api.updateLink(id, { title: '検索 + & #', status: 'paused' },
    { ifMatch: etag, idempotencyKey: 'sdk-edit' });
  assert.deepEqual(await api.listLinks({ q: '検索 + & #', limit: 1 }), { items: [changed], nextCursor: null });
  await assert.rejects(api.deleteLink(id, { ifMatch: etag, idempotencyKey: 'sdk-stale' }),
    e => e.failure.kind === 'problem' && e.failure.status === 412);
  const deleted = await api.deleteLink(id, { ifMatch: changed.etag, idempotencyKey: 'sdk-delete' });
  assert.equal(deleted.status, 'deleted');
  assert.deepEqual((await api.listLinks({ status: 'deleted' })).items, [deleted]);
  const restored = await api.restoreLink(id, { ifMatch: deleted.etag, idempotencyKey: 'sdk-restore' });
  assert.equal(restored.status, 'paused');
  assert.equal(restored.shortUrl, created.shortUrl);
  assert.equal(restored.revision, 4);

  const copy = await api.duplicateLink(id,{ifMatch:restored.etag,idempotencyKey:'sdk-duplicate'});
  assert.notEqual(copy.shortUrl,created.shortUrl);
  assert.equal(copy.destinationUrl,created.destinationUrl);
  assert.equal(copy.status,'active');
  const recent = await api.listLinkVersions(id, { limit: 2 });
  assert.deepEqual(recent.items.map(v => v.version), [4, 3]);
  const older = await api.listLinkVersions(id, { cursor: recent.nextCursor });
  assert.deepEqual(older.items.map(v => v.version), [2, 1]);
  assert.equal(older.nextCursor, null);
  const original = await api.getLinkVersion(id, 1);
  const current = await api.getLinkVersion(id, 4);
  assert.deepEqual(compareLinkVersions(original, current), [
    { field: 'title', before: '', after: changed.title },
    { field: 'status', before: 'active', after: 'paused' },
  ]);
  await assert.rejects(api.getLinkVersion(id, 5), e => e.failure.status === 404);
});

test('web creation requires same-origin, a dedicated signed session and a session-bound CSRF proof',async t=>{
  const {binding,db}=setup(t);
  const web={...config,audience:'b'.repeat(64)};
  const jwt=await signed({audience:web.audience});
  const secret=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
  const api=createInternalAdminApi(web,binding,secret,getKey);
  const base=config.origin+'/internal/api';
  const headersFor=token=>({'Sec-Fetch-Site':'same-origin','X-Shoug-Web':'1',
    'Cf-Access-Jwt-Assertion':token,Cookie:'CF_Authorization='+token});
  const headers=headersFor(jwt);
  const csrf=await api.request(base+'/csrf',{headers});
  assert.equal(csrf.headers.get('cache-control'),'no-store');
  const {token}=await csrf.json();
  assert.match(token,/^\d{10}\.[0-9a-f]{64}$/);
  const create=(extra={})=>api.request(base+'/links',{method:'POST',
    headers:{...headers,Origin:web.origin,'Content-Type':'application/json','Idempotency-Key':'web-key',
      'X-CSRF-Token':token,...extra},body:JSON.stringify(secretFree)});
  const other=await signed({audience:web.audience,expires:'4m'});
  for (const extra of [{Origin:''},{Origin:'https://other.test'},{'Sec-Fetch-Site':'same-site'},
    {'X-Shoug-Web':''},{Cookie:''},{Cookie:headers.Cookie+'; '+headers.Cookie},{Authorization:'Bearer synthetic'},
    {'X-CSRF-Token':''},{'X-CSRF-Token':token+'a'},headersFor(other)]) {
    assert.equal((await create(extra)).status,403);
  }
  assert.equal((await create(headersFor(assertion))).status,401);
  assert.deepEqual(effects(db),[0,0,0,0,0,0]);
  const first=await create();
  assert.equal(first.status,201);
  const link=await first.json();
  assert.equal(first.headers.get('Location'),'/internal/api/links/'+link.id);
  assert.deepEqual(await (await create()).json(),link);
  assert.deepEqual(effects(db),[1,1,1,1,1,1]);
  const read = path => api.request(base+'/links'+path,{headers});
  const page = await read('?q=example&limit=1');
  assert.equal(page.headers.get('Cache-Control'),'no-store');
  assert.deepEqual((await page.json()).items.map(item=>item.id),[link.id]);
  assert.equal((await read('?q=a&q=b')).status,400);
  assert.equal((await read('/'+link.id)).status,200);
  assert.equal((await read('/'+link.id+'/versions?limit=1')).status,200);
  assert.equal((await read('/'+link.id+'/versions/1')).status,200);
  assert.equal((await api.request(base+'/links',{headers:{...headers,Authorization:'Bearer synthetic'}})).status,403);
  assert.equal((await api.request(base+'/links',{headers:{...headers,'Sec-Fetch-Site':'cross-site'}})).status,403);
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  for (const path of ['', '/'+link.id, '/'+link.id+'/versions','/'+link.id+'/versions/1']) {
    await problem(await read(path),403,'links_read_denied');
  }
  db.exec("DELETE FROM principal_permissions WHERE permission='links:create'");
  await problem(await create(),403,'links_create_denied');
  const env={WEB_API_ENABLED:'true',CORE_DB:binding,ADMIN_ORIGIN:web.origin,ACCESS_ISSUER:web.issuer,
    WEB_CSRF_SECRET:secret,ACCESS_OWNER_SUBJECT:owner,ACCESS_AUDIENCE:config.audience,WEB_ACCESS_AUDIENCE:web.audience};
  const request=new Request(base+'/csrf',{headers});
  assert.equal((await worker.fetch(request,env)).status,401);
  assert.equal((await worker.fetch(request,env,{access:{aud:config.audience}})).status,401);
  assert.equal((await worker.fetch(request,{...env,WEB_API_ENABLED:'false'})).status,503);
  assert.equal((await worker.fetch(request,{...env,ACCESS_AUDIENCE:web.audience})).status,503);
  for (const value of [web.audience,config.audience,'malformed']) {
    await problem(await worker.fetch(request,{...env,MCP_ACCESS_AUDIENCE:value},{access:{aud:web.audience}}),503,'access_not_configured');
  }
});

test('web link changes require CSRF, current revision and separate permissions',async t=>{
  const {binding,post,db}=setup(t,{permissions:['links:read','links:create','links:update','links:delete','links:restore']});
  const created=await post();
  const {id}=await created.json();
  const web={...config,audience:'b'.repeat(64)};
  const jwt=await signed({audience:web.audience});
  const api=createInternalAdminApi(web,binding,crypto.randomUUID().replaceAll('-','').repeat(2),getKey);
  const base=config.origin+'/internal/api';
  const headers={'Sec-Fetch-Site':'same-origin','X-Shoug-Web':'1',Origin:web.origin,
    'Cf-Access-Jwt-Assertion':jwt,Cookie:'CF_Authorization='+jwt};
  const {token}=await (await api.request(base+'/csrf',{headers})).json();
  let tag=created.headers.get('ETag');
  for(const [method,expected] of [['PATCH','paused'],['DELETE','deleted'],['POST','paused']]){
    const url=base+'/links/'+id+(method==='POST'?'/restore':'');
    const write=extra=>api.request(url,{method,headers:{...headers,'X-CSRF-Token':token,
      'If-Match':tag,'Idempotency-Key':'web-'+method,'Content-Type':'application/json',...extra},
      body:method==='PATCH'?JSON.stringify({status:'paused'}):undefined});
    await problem(await write({'X-CSRF-Token':''}),403,'csrf_required');
    await problem(await write({'If-Match':'*'}),412,'revision_mismatch');
    const response=await write();
    assert.equal(response.status,200);
    assert.equal((await response.json()).status,expected);
    tag=response.headers.get('ETag');
  }
  assert.deepEqual(effects(db),[1,1,4,4,4,4]);
});

test('historical restore is revision guarded, authorized, replayable and preserves the reservation',async t=>{
  const {db,post,patch,app,get}=setup(t,{permissions:['links:read','links:create','links:update','links:restore']});
  const created=await post({...secretFree,title:'原本'});
  const {id,shortUrl}=await created.json();
  const changed=await patch(id,{title:'変更',status:'paused',isFavorite:true},{'If-Match':created.headers.get('etag')});
  const write=(version,etag,key='restore-v1')=>app.request(hostname+'/links/'+id+'/versions/'+version+'/restore',{
    method:'POST',headers:{authorization:'Bearer synthetic.token','cf-access-jwt-assertion':assertion,'If-Match':etag,'Idempotency-Key':key}});
  const before=effects(db);
  assert.equal((await write(1,created.headers.get('etag'))).status,412);
  db.exec("DELETE FROM principal_permissions WHERE permission='links:restore'");
  assert.equal((await write(1,changed.headers.get('etag'))).status,403);
  assert.deepEqual(effects(db),before);
  db.prepare("INSERT INTO principal_permissions VALUES (?,'links:restore',123)").run(actorId);
  const results=await Promise.all([write(1,changed.headers.get('etag')),write(1,changed.headers.get('etag'))]);
  assert.deepEqual(results.map(x=>x.status),[200,200]);
  const [left,right]=await Promise.all(results.map(x=>x.json()));
  assert.deepEqual(left,right);
  assert.equal(left.shortUrl,shortUrl);
  assert.equal(left.revision,3);
  assert.equal(left.title,'原本');
  assert.equal(left.isFavorite,false);
  assert.equal(left.status,'active');
  assert.equal((await write(1,changed.headers.get('etag'),'different')).status,412);
  assert.equal((await write(2,changed.headers.get('etag'))).status,409);
  assert.equal((await write(3,results[0].headers.get('etag'),'current-version')).status,422);
  assert.deepEqual(effects(db),before.map((n,i)=>i<2?n:n+1));
  const version=await (await get('/links/'+id+'/versions/3')).json();
  assert.equal(version.restoredFromVersion,1);
});

test('period edits are atomic, validate partial bounds and can be explicitly cleared',async t=>{
  const {post,patch,db}=setup(t,{permissions:['links:create','links:read','links:update']});
  const created=await post();
  const {id}=await created.json();
  const startsAt='2030-01-01T00:00:00.000Z',expiresAt='2030-01-02T00:00:00.000Z';
  const saved=await patch(id,{startsAt,expiresAt},{'If-Match':created.headers.get('etag')});
  assert.equal(saved.status,200);
  const result=await saved.json();
  assert.equal(result.startsAt,startsAt);
  assert.equal(result.expiresAt,expiresAt);
  const before=effects(db);
  const headers={'If-Match':saved.headers.get('etag'),'Idempotency-Key':'period-change'};
  for(const body of [{expiresAt:startsAt},{startsAt:expiresAt},{startsAt:'2030-02-30T00:00:00.000Z'}]){
    assert.equal((await patch(id,body,headers)).status,422);
    assert.deepEqual(effects(db),before);
  }
  const cleared=await patch(id,{startsAt:null},headers);
  assert.equal(cleared.status,200);
  assert.equal((await cleared.json()).expiresAt,expiresAt);
  assert.equal(db.prepare('SELECT starts_at FROM links').get().starts_at,null);
});

test('folder constraints and authorized intersection of tags on 10k synthetic links', async t=>{
  const {db,get}=setup(t);
  const folder=db.prepare('INSERT INTO folders(id,parent_id,name,normalized_name,created_at,updated_at) VALUES(?,?,?,?,1,1)');
  folder.run(primary,null,'Root','root');
  folder.run(secondary,primary,'Child','child');
  folder.run('third',secondary,'Root','root');
  assert.throws(()=>folder.run('other',null,'ROOT','root'),/UNIQUE/);
  assert.throws(()=>folder.run('other',primary,'CHILD','child'),/UNIQUE/);
  assert.throws(()=>folder.run('self','self','Self','self'),/invalid folder/);
  assert.throws(()=>db.prepare("UPDATE folders SET parent_id='third' WHERE id=?").run(primary),/folder cycle/);
  assert.equal(db.prepare('SELECT parent_id FROM folders WHERE id=?').get(primary).parent_id,null);
  db.exec(`INSERT INTO tags VALUES ('${primary}','A','a',NULL,1),('${secondary}','B','b',NULL,1);
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<10000)
    INSERT INTO links(id,destination_url,title,status,redirect_status,is_favorite,query_policy,revision,created_at,updated_at,folder_id)
    SELECT printf('12345678-abcd-7000-8000-%012d',n),'https://example.test/','Entry','active',302,0,'discard',1,n,n,
      CASE WHEN n%2=0 THEN '${primary}' ELSE '${secondary}' END FROM seq;
    INSERT INTO public_urls SELECT id,id,'${primary}','s'||created_at,1,1,1,NULL FROM links;
    INSERT INTO link_tags SELECT id,'${primary}',1 FROM links WHERE created_at%3=0;
    INSERT INTO link_tags SELECT id,'${secondary}',1 FROM links WHERE created_at%5=0;`);
  assert.throws(()=>db.prepare('DELETE FROM folders WHERE id=?').run(primary),/FOREIGN KEY/);
  const query=`/links?limit=2&folderId=${primary}&tagIds=`;
  const start=performance.now();
  const first=await (await get(query+primary+','+secondary)).json();
  t.diagnostic('10k local SQLite filtered first page ms: '+(performance.now()-start).toFixed(2));
  assert.deepEqual(first.items.map(item=>item.slug),['s9990','s9960']);
  const cursor='&cursor='+first.nextCursor;
  const next=await (await get(query+secondary+','+primary+cursor)).json();
  assert.deepEqual(next.items.map(item=>item.slug),['s9930','s9900']);
  await problem(await get(query+primary+cursor),400,'invalid_cursor');
  for(const invalid of ['',primary+','+primary,'invalid'])await problem(await get(query+invalid),400,'invalid_list_query');
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await problem(await get(query+primary),403,'links_read_denied');
});

test('classification reads share authorization, keep parent IDs and isolate cursors',async t=>{
  const {db,get,app,binding}=setup(t);
  const {createAdminClient}=await import('@shoug-link/admin-sdk');
  const api=createAdminClient({origin:config.origin,accessToken:async()=>'synthetic',
    transport(request){request.headers.set('cf-access-jwt-assertion',assertion);return app.request(request);}});
  assert.deepEqual(await api.listTags(),{items:[],nextCursor:null});
  db.exec(`INSERT INTO folders VALUES ('${primary}',NULL,'Root','root',0,1,1),
    ('${secondary}','${primary}','Child','child',1,1,1);
    INSERT INTO tags VALUES ('${primary}','Alpha','alpha',NULL,1);`);
  const first=await api.listFolders({limit:1});
  assert.deepEqual(first.items,[{id:primary,name:'Root',parentId:null,sortOrder:0}]);
  const last=await api.listFolders({cursor:first.nextCursor});
  assert.deepEqual(last,{items:[{id:secondary,name:'Child',parentId:primary,sortOrder:1}],nextCursor:null});
  assert.deepEqual((await api.listTags()).items,[{id:primary,name:'Alpha',color:null}]);
  await problem(await get('/tags?cursor='+first.nextCursor),400,'invalid_cursor');
  for(const query of ['limit=201','limit=1&limit=2','unknown=x']) {
    await problem(await get('/folders?'+query),400,'invalid_list_query');
  }
  const web={...config,audience:'b'.repeat(64)};
  const jwt=await signed({audience:web.audience});
  const internal=createInternalAdminApi(web,binding,'a'.repeat(64),getKey);
  const read=()=>internal.request(config.origin+'/internal/api/folders?limit=1',{headers:{
    'Sec-Fetch-Site':'same-origin','X-Shoug-Web':'1','Cf-Access-Jwt-Assertion':jwt,Cookie:'CF_Authorization='+jwt}});
  const response=await read();
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.deepEqual(await response.json(),first);
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await problem(await read(),403,'links_read_denied');
  await problem(await get('/tags'),403,'links_read_denied');
});

test('classification creates normalize sibling names, replay once and preserve hierarchy', async t => {
  const {db, post, get} = setup(t, {permissions:['links:read', 'folders:create', 'tags:create']});
  const create = (resource, key, body) =>
    post(body, {'Idempotency-Key':key}, assertion, hostname+'/'+resource);
  const root = () => create('folders', 'root', {name:'  Ｄｏｃｓ  '});
  const [first, retry] = await Promise.all([root(), root()]);
  assert.equal(first.status, 201);
  assert.equal(retry.status, 201);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  const folder = await first.json();
  assert.deepEqual(await retry.json(), folder);
  assert.deepEqual(folder, {id:folder.id, name:'Ｄｏｃｓ', parentId:null, sortOrder:0});
  await problem(await create('folders', 'duplicate', {name:'docs'}), 409, 'classification_name_taken');
  await problem(await create('folders', 'root', {name:'New'}), 409, 'idempotency_conflict');
  await problem(await create('folders', 'missing', {name:'Child', parentId:primary}), 422, 'invalid_classification');
  const child = await create('folders', 'child', {name:'docs', parentId:folder.id});
  assert.equal(child.status, 201);
  assert.equal((await child.json()).parentId, folder.id);
  await problem(await create('folders', 'second', {name:'ＤＯＣＳ', parentId:folder.id}), 409, 'classification_name_taken');
  const tag = await create('tags', 'root', {name:'カ\u3099イド', color:'#bcd123'});
  assert.equal(tag.status, 201);
  const saved = await tag.json();
  assert.deepEqual(saved, {id:saved.id, name:'ガイド', color:'#BCD123'});
  assert.deepEqual((await (await get('/tags')).json()).items, [saved]);
  await problem(await create('tags', 'again', {name:'ガイド'}), 409, 'classification_name_taken');
  for (const body of [{name:'　'}, {name:'A\u0000B'}, {name:'X',color:'red'}, {name:'X',parentId:null}]) {
    await problem(await create('tags', 'invalid', body), 422, 'invalid_classification');
  }
  assert.deepEqual(effects(db), [0,0,0,3,3,3]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM folders').get().n, 2);
  for (const {response_json} of db.prepare('SELECT response_json FROM idempotency_keys').all()) {
    assert.deepEqual(Object.keys(JSON.parse(response_json)), ['id']);
  }
  assert.equal(openapi.paths['/folders'].post.operationId, 'createFolder');
  assert.equal(openapi.paths['/tags'].post.requestBody.content['application/json'].schema.additionalProperties, false);
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await problem(await root(), 403, 'folders_create_denied');
});

test('classification writes require current grants and roll back late effect failures', async t => {
  let revoke = false;
  const {db, post} = setup(t, {permissions:['links:read', 'links:create', 'tags:create'],
    beforeBatch(database) {
      if (revoke) database.exec("DELETE FROM principal_permissions WHERE permission='tags:create'");
    },
  });
  const create = (resource, key) =>
    post({name:'Private'}, {'Idempotency-Key':key}, assertion, hostname+'/'+resource);
  await problem(await create('folders', 'denied'), 403, 'folders_create_denied');
  await problem(await create('tags', ''), 400, 'idempotency_key_required');
  db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON outbox_events BEGIN SELECT RAISE(ABORT,'fail'); END");
  await problem(await create('tags', 'retry'), 500, 'unexpected_failure');
  db.exec('DROP TRIGGER fail_event');
  revoke = true;
  await problem(await create('tags', 'retry'), 403, 'tags_create_denied');
  assert.equal(db.prepare('SELECT count(*) AS n FROM tags').get().n, 0);
  assert.deepEqual(effects(db), [0,0,0,0,0,0]);
});

test('classification races keep one name and expired keys change only on success', async t => {
  const {db, post} = setup(t, {permissions:['links:read', 'tags:create']});
  const create = (key, name) => post({name}, {'Idempotency-Key':key}, assertion, hostname+'/tags');
  const attempts = await Promise.all([create('first', 'Alpha'), create('second', 'ＡＬＰＨＡ')]);
  assert.deepEqual(attempts.map(response => response.status).sort(), [201,409]);
  const key = attempts[0].status === 201 ? 'first' : 'second';
  db.exec('UPDATE idempotency_keys SET expires_at=0');
  await problem(await create(key, 'alpha'), 409, 'classification_name_taken');
  assert.equal(db.prepare('SELECT expires_at FROM idempotency_keys').get().expires_at, 0);
  assert.equal((await create(key, 'Other')).status, 201);
  assert.equal(db.prepare('SELECT count(*) AS n FROM tags').get().n, 2);
  assert.deepEqual(effects(db), [0,0,0,2,2,1]);
});

test('classification creation through an internal session enforces CSRF', async t => {
  const {binding} = setup(t, {permissions:['links:read', 'folders:create']});
  const web = {...config,audience:'b'.repeat(64)};
  const jwt = await signed({audience:web.audience});
  const internal = createInternalAdminApi(web, binding, 'a'.repeat(64), getKey);
  const headers = {'Sec-Fetch-Site':'same-origin','X-Shoug-Web':'1',Origin:web.origin,
    'Cf-Access-Jwt-Assertion':jwt,Cookie:'CF_Authorization='+jwt};
  const create = token => internal.request(web.origin+'/internal/api/folders', {
    method:'POST', body:JSON.stringify({name:'Work'}), headers:{...headers,'Idempotency-Key':'web-create',
      'Content-Type':'application/json','X-CSRF-Token':token},
  });
  await problem(await create('missing'), 403, 'csrf_required');
  const csrf = await internal.request(web.origin+'/internal/api/csrf', {headers});
  const created = await create((await csrf.json()).token);
  assert.equal(created.status, 201);
  assert.equal((await created.json()).name, 'Work');
});
