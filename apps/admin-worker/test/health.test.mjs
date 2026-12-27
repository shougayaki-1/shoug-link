import assert from 'node:assert/strict';
import test from 'node:test';
import { setup, assertion, config, hostname, signed, getKey } from './fixture.mjs';
import { createInternalAdminApi, openapi } from '../dist/index.js';
import { consumeHealth } from '../../jobs-worker/dist/index.js';

const permissions=['links:read','links:create','links:update','health:check'];
const enabled={...config,healthRead:true,healthCheck:true};
const check=(f,id,key='manual',extra={})=>f.app.request(hostname+'/links/'+id+'/health/check'+(extra.query??''),{
  method:'POST',headers:{authorization:'Bearer test','cf-access-jwt-assertion':extra.jwt??assertion,'Idempotency-Key':key},
  body:extra.body,
});
const create=async(f,slug)=>(await f.post({slug,destinationUrl:'https://catalog.example.org/hidden?test=private'},
  {'Idempotency-Key':'create-'+slug})).json();
const counts=db=>['jobs','audit_logs','idempotency_keys'].map((table,i)=>db.prepare(
  'SELECT COUNT(*) n FROM '+table+' WHERE '+["type='health'","action='health.check'","operation='admin-v1-health-check'"][i]).get().n);
async function observe(f,jobId,status) {
  const outcomes=[];
  await consumeHealth(f.binding,[{body:{schemaVersion:1,type:'health',jobId},ack:()=>outcomes.push('ack'),
    retry:({delaySeconds})=>outcomes.push(delaySeconds)}],
  async()=>({protectedHosts:['short.test'],responses:[new Response(null,{status})]}),{usagePercent:20,remaining:1});
  return outcomes;
}

test('disabled, unverified JWT, missing read or missing check grant and no implicit manual authority',async t=>{
  const off=setup(t,{permissions});
  const item=await create(off,'off');
  assert.equal((await off.get('/health/links')).status,503);
  assert.equal((await check(off,item.id)).status,503);
  assert.deepEqual(counts(off.db),[0,0,0]);
  const noCheck=setup(t,{config:enabled});
  const one=await create(noCheck,'one');
  assert.equal((await noCheck.get('/health/links',await signed({subject:'other'}))).status,401);
  assert.equal((await check(noCheck,one.id,'a',{jwt:'invalid'})).status,401);
  assert.equal((await check(noCheck,one.id)).status,403);
  assert.equal((await (await noCheck.get('/links/'+one.id+'/health')).json()).canCheck,false);
  noCheck.db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  assert.equal((await noCheck.get('/health/links')).status,403);
  const readOnly=setup(t,{permissions,config:{...enabled,healthCheck:false}});
  const two=await create(readOnly,'two');
  assert.equal((await check(readOnly,two.id)).status,503);
  assert.equal((await (await readOnly.get('/links/'+two.id+'/health')).json()).canCheck,false);
  assert.ok(openapi.paths['/links/{id}/health/check'].post.responses['429']);
});

test('admission is atomic, idempotent and bodyless, including concurrent requests and replay after a result',async t=>{
  const f=setup(t,{permissions,config:enabled});
  const one=await create(f,'one'),two=await create(f,'two');
  for (const [key,extra] of [['',{}],['invalid key',{}],['manual',{query:'?url=bad'}],['manual',{body:'{}'}]])
    assert.equal((await check(f,one.id,key,extra)).status,400);
  assert.deepEqual(counts(f.db),[0,0,0]);
  const [a,b]=await Promise.all([check(f,one.id),check(f,one.id)]);
  assert.equal(a.status,202);
  assert.equal(b.status,202);
  const receipt=await a.json();
  assert.deepEqual(await b.json(),receipt);
  assert.equal(receipt.linkId,one.id);
  assert.deepEqual(counts(f.db),[1,1,1]);
  assert.equal((await check(f,two.id)).status,409);
  assert.equal((await check(f,one.id,'another')).status,409);
  const path='/links/'+one.id+'/health';
  const pending=await (await f.get(path)).json();
  assert.equal(pending.pending,true);
  assert.equal(pending.canCheck,false);
  assert.equal(pending.status,'unchecked');
  assert.deepEqual(await observe(f,receipt.jobId,403),['ack']);
  assert.deepEqual(await (await check(f,one.id)).json(),receipt);
  const current=await (await f.get(path)).json();
  assert.equal(current.status,'unconfirmed');
  assert.equal(current.statusCode,403);
  assert.equal(current.pending,false);
  assert.equal(current.canCheck,true);
  assert.doesNotMatch(JSON.stringify([pending,current,receipt]),/private|hidden|catalog/);
  assert.deepEqual(counts(f.db),[1,1,1]);
  f.db.exec("UPDATE idempotency_keys SET expires_at=1 WHERE operation='admin-v1-health-check'");
  const again=await (await check(f,one.id)).json();
  assert.notEqual(again.jobId,receipt.jobId);
  assert.deepEqual(counts(f.db),[2,2,1]);
});

test('bounded list and 90-day history cursors are bound to filters and link, status follows the current destination',async t=>{
  const f=setup(t,{permissions,config:enabled});
  const one=await create(f,'one'),two=await create(f,'two');
  for (const path of ['/health/links?limit=201','/health/links?status=other','/health/links?limit=1&limit=2',
    '/links/'+one.id+'/health?foo=1','/links/'+one.id+'/health/checks?status=broken'])
    assert.equal((await f.get(path)).status,400);
  const page=await (await f.get('/health/links?limit=1')).json();
  const next=await (await f.get('/health/links?cursor='+page.nextCursor)).json();
  assert.equal(next.nextCursor,null);
  assert.notEqual(page.items[0].linkId,next.items[0].linkId);
  assert.equal((await f.get('/health/links?status=unchecked&cursor='+page.nextCursor)).status,400);
  const path='/links/'+one.id+'/health';
  assert.deepEqual(await (await f.get(path+'/checks')).json(),{items:[],nextCursor:null});
  const {jobId}=await (await check(f,one.id)).json();
  assert.deepEqual(await observe(f,jobId,404),[60]);
  f.db.exec("UPDATE jobs SET scheduled_at=1");
  assert.deepEqual(await observe(f,jobId,404),['ack']);
  const broken=await (await f.get('/health/links?status=broken')).json();
  assert.equal(broken.items[0].linkId,one.id);
  assert.equal(broken.items[0].consecutiveFailures,2);
  f.db.prepare("UPDATE health_checks SET checked_at=? WHERE attempt=1").run(Date.now()-10000);
  const recent=await (await f.get(path+'/checks?limit=1')).json();
  assert.equal(recent.items[0].result,'broken');
  const before=await (await f.get(path+'/checks?cursor='+recent.nextCursor)).json();
  assert.equal(before.items[0].result,'unconfirmed');
  assert.equal((await f.get('/links/'+two.id+'/health/checks?cursor='+recent.nextCursor)).status,400);
  f.db.exec("UPDATE health_checks SET checked_at=1 WHERE attempt=1");
  assert.equal((await (await f.get(path+'/checks')).json()).items.length,1);
  f.db.prepare("UPDATE links SET destination_url='https://catalog.example.org/new' WHERE id=?").run(one.id);
  assert.equal((await (await f.get(path)).json()).status,'unchecked');
  f.db.prepare("UPDATE links SET status='paused' WHERE id=?").run(one.id);
  assert.equal((await check(f,one.id,'paused')).status,409);
  f.db.prepare("UPDATE links SET status='deleted',deleted_at=1,deleted_from_status='paused' WHERE id=?").run(one.id);
  assert.equal((await f.get(path)).status,404);
  assert.equal((await f.get(path+'/checks')).status,404);
  assert.equal((await check(f,one.id)).status,404);
});

test('revoked grants, aborted transactions and missing idempotency receipts do not leak or enqueue',async t=>{
  let revoke=false;
  const f=setup(t,{permissions,config:enabled,beforeBatch:db=>{
    if (revoke) db.exec("DELETE FROM principal_permissions WHERE permission='health:check'");
  }});
  const one=await create(f,'one');
  f.db.exec("CREATE TRIGGER suppress_receipt BEFORE INSERT ON idempotency_keys BEGIN SELECT RAISE(IGNORE); END");
  assert.equal((await check(f,one.id)).status,500);
  assert.deepEqual(counts(f.db),[0,0,0]);
  f.db.exec("DROP TRIGGER suppress_receipt");
  revoke=true;
  assert.equal((await check(f,one.id)).status,403);
  assert.deepEqual(counts(f.db),[0,0,0]);
  const noRead=setup(t,{permissions,config:enabled,beforeList:db=>db.exec("DELETE FROM principal_permissions WHERE permission='links:read'")});
  await create(noRead,'two');
  assert.equal((await noRead.get('/health/links')).status,403);
});

test('rolling per-owner limit admits ten checks and preserves the original receipt on replay',async t=>{
  const f=setup(t,{permissions,config:enabled});
  const items=[];
  for(let i=0;i<11;i++) items.push(await create(f,'item'+i));
  const results=await Promise.all(items.map((item,i)=>check(f,item.id,'manual'+i)));
  assert.equal(results.filter(r=>r.status===202).length,10);
  const blocked=results.findIndex(r=>r.status===429);
  assert.ok(blocked>=0);
  const ok=results.findIndex(r=>r.status===202);
  assert.equal((await check(f,items[ok].id,'manual'+ok)).status,202);
  assert.deepEqual(counts(f.db),[10,10,10]);
  f.db.exec("UPDATE audit_logs SET created_at=1 WHERE action='health.check'");
  assert.equal((await check(f,items[blocked].id,'manual'+blocked)).status,202);
});

test('internal check requires signed matching cookie, same-origin headers and fresh CSRF token',async t=>{
  const f=setup(t,{permissions});
  const one=await create(f,'one');
  const app=createInternalAdminApi(enabled,f.binding,'a'.repeat(64),getKey);
  const root=config.origin+'/internal/api';
  const headers={'x-shoug-web':'1','sec-fetch-site':'same-origin',origin:config.origin,
    'cf-access-jwt-assertion':assertion,cookie:'CF_Authorization='+assertion,'idempotency-key':'web'};
  const path=root+'/links/'+one.id+'/health';
  const post=more=>app.request(path+'/check',{method:'POST',headers:{...headers,...more}});
  assert.equal((await post({})).status,403);
  const {token}=await (await app.request(root+'/csrf',{headers})).json();
  assert.equal((await post({'x-csrf-token':token,'sec-fetch-site':'cross-site'})).status,403);
  assert.equal((await post({'x-csrf-token':token})).status,202);
  assert.equal((await app.request(root+'/health/links?limit=1',{headers})).status,200);
  assert.equal((await app.request(path+'/checks?limit=1',{headers})).status,200);
  assert.deepEqual(counts(f.db),[1,1,1]);
});

test('initial one-use and counted targets reject manual admission independently of the feature setting',async t=>{
  const f=setup(t,{permissions,config:{...enabled,strictLimitsEnabled:true}});
  for (const maxCount of [1,5]) {
    const created=await f.post({destinationUrl:'https://catalog.example.org/hidden',
      usageLimit:{maxCount,requiresConfirmation:maxCount===1}},{'Idempotency-Key':'protected'+maxCount});
    assert.equal(created.status,201);
    const {id}=await created.json();
    const view=await (await f.get('/links/'+id+'/health')).json();
    assert.equal(view.canCheck,false);
    assert.equal(view.pending,false);
    const disabled=setup(t,{permissions,config:enabled});
    const one=await create(disabled,'one');
    disabled.db.prepare('INSERT INTO link_usage_limits VALUES (?, ?, 0, 1, 1)').run(one.id,maxCount);
    assert.equal((await check(disabled,one.id)).status,409);
    const receipt=await check(f,id);
    assert.equal(receipt.status,409);
    assert.equal((await receipt.json()).code,'health_ineligible');
    assert.deepEqual(counts(f.db),[0,0,0]);
    assert.deepEqual(counts(disabled.db),[0,0,0]);
    assert.equal(f.db.prepare('SELECT used_count FROM link_usage_limits WHERE link_id=?').get(id).used_count,0);
  }
});

test('a password on its own prevents manual health admission even with password UI disabled',async t=>{
  const f=setup(t,{permissions,config:enabled});
  const {id}=await create(f,'guarded');
  f.db.prepare("INSERT INTO link_credentials VALUES (?,1,1,?,?,1,'[]')").run(id,'a'.repeat(32),'b'.repeat(64));
  const view=await (await f.get('/links/'+id+'/health')).json();
  assert.equal(view.canCheck,false);
  assert.equal((await check(f,id)).status,409);
  assert.deepEqual(counts(f.db),[0,0,0]);
});
