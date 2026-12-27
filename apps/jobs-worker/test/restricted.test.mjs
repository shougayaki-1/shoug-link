import assert from 'node:assert/strict';
import test from 'node:test';
import {consumeHealth,consumeMetadata,dispatchHealth,dispatchMetadata,readMetadata} from '../dist/index.js';
import {fixture,message,capture,html,parserEvents} from './fixture.mjs';

const budget={usagePercent:25,remaining:5};
const restrict=(sql,id)=>sql.prepare('INSERT INTO link_usage_limits VALUES (?,1,0,1,1)').run(id);
const used=sql=>sql.prepare('SELECT used_count FROM link_usage_limits').get().used_count;
const stage=async({db,queue,sql})=>{
  sql.exec('UPDATE links SET created_at=1');
  await dispatchMetadata(db,queue);
  await dispatchHealth(db,queue,budget);
};

test('one-use links are never dispatched, and removing restrictions restores metadata and periodic eligibility',async t=>{
  parserEvents(t);
  const f=fixture(t);
  const {core,sql,scope,notices,db}=f;
  sql.exec("INSERT INTO principal_permissions VALUES ('actor','links:create',123)");
  const auth=()=>({...scope(),accessOwner:{issuer:'issuer',subject:'subject',expiresAtSeconds:Math.floor(Date.now()/1000)+60}});
  const link=await core.create(auth(),{destinationUrl:'https://catalog.example.org/private',
    usageLimit:{maxCount:1,requiresConfirmation:true}});
  await stage(f);
  assert.deepEqual(notices,[]);
  assert.equal(sql.prepare('SELECT status FROM jobs').get().status,'superseded');
  assert.ok(sql.prepare('SELECT metadata_staged_at FROM outbox_events').get().metadata_staged_at);
  assert.equal(used(sql),0);
  assert.equal((await readMetadata(db,link.id)).title,null);
  await core.changeUsageLimit(auth(),link.id,link.revision,{action:'delete'});
  await stage(f);
  assert.deepEqual(notices.map(n=>n.type),['metadata','health']);
  await consumeMetadata(db,[message(notices[0])],async()=>capture(html('Public again')));
  assert.equal((await readMetadata(db,link.id)).title,'Public again');
  assert.equal((await dispatchMetadata(db,f.queue)).sent,0);
});

test('only the final release of a password and a usage limit refreshes metadata, once',async t=>{
  parserEvents(t);
  for (const passwordFirst of [false,true]) {
    const f=fixture(t);
    const {core,sql,scope,notices,db,queue}=f;
    sql.exec("INSERT INTO principal_permissions VALUES ('actor','links:create',123),('actor','links:password',123)");
    const auth=()=>({...scope(),accessOwner:{issuer:'issuer',subject:'subject',expiresAtSeconds:Math.floor(Date.now()/1000)+60}});
    const link=await core.create(auth(),{destinationUrl:'https://catalog.example.org/private',
      usageLimit:{maxCount:1,requiresConfirmation:true}},
      {password:'synthetic-only-password',intentSecret:'b'.repeat(64)});
    await dispatchMetadata(db,queue);
    assert.deepEqual(notices,[]);
    const password=rev=>core.changePassword(auth(),link.id,rev,null);
    const limit=rev=>core.changeUsageLimit(auth(),link.id,rev,{action:'delete'});
    const partial=await (passwordFirst?password:limit)(link.revision);
    assert.deepEqual(await dispatchMetadata(db,queue),{staged:1,sent:0,deferred:0});
    assert.deepEqual(notices,[]);
    const released=await (passwordFirst?limit:password)(partial.revision);
    await Promise.all([dispatchMetadata(db,queue),dispatchMetadata(db,queue)]);
    assert.deepEqual(notices.map(n=>n.type),['metadata']);
    assert.equal(JSON.parse(f.current(notices[0].jobId).payload_json).revision,released.revision);
    let calls=0;
    const read=async()=>{calls++;return capture(html('Available'));};
    await consumeMetadata(db,[message(notices[0]),message(notices[0])],read);
    assert.equal(calls,1);
    assert.equal((await readMetadata(db,link.id)).title,'Available');
    assert.equal(sql.prepare('SELECT count(*) n FROM outbox_events WHERE webhook_staged_at IS NOT NULL OR published_at IS NOT NULL').get().n,0);
  }
});

test('restricting before claim or during inspection suppresses every capture result even at the same revision',async t=>{
  parserEvents(t);
  for (const beforeClaim of [true,false]) {
    const f=fixture(t);
    const {sql,db,notices,current}=f;
    const link=await f.create();
    await stage(f);
    assert.deepEqual(notices.map(n=>n.type),['metadata','health']);
    if (beforeClaim) restrict(sql,link.id);
    let reads=0,release,notify;
    const ready=new Promise(resolve=>{notify=resolve;});
    const gate=new Promise(resolve=>{release=resolve;});
    const read=async()=>{if (++reads===2) notify();await gate;return capture(html('Hidden'));};
    const work=Promise.all([consumeMetadata(db,[message(notices[0])],read),
      consumeHealth(db,[message(notices[1])],read,budget)]);
    if (!beforeClaim) {await ready;restrict(sql,link.id);}
    release();
    await work;
    assert.equal(reads,beforeClaim?0:2);
    assert.deepEqual(notices.map(n=>current(n.jobId).status),['superseded','superseded']);
    for (const table of ['link_metadata','link_health','health_checks'])
      assert.equal(sql.prepare('SELECT count(*) n FROM '+table).get().n,0);
    assert.equal(used(sql),0);
  }
});

test('a newly restricted target no longer exposes an automatic title but keeps its manual description',async t=>{
  parserEvents(t);
  const f=fixture(t);
  const link=await f.create({description:'Manual'});
  await dispatchMetadata(f.db,f.queue);
  await consumeMetadata(f.db,[message(f.notices[0])],async()=>capture(html('Captured')));
  assert.equal((await readMetadata(f.db,link.id)).title,'Captured');
  restrict(f.sql,link.id);
  const view=await readMetadata(f.db,link.id);
  assert.equal(view.title,null);
  assert.equal(view.fetchedAt,null);
  assert.equal(view.description,'Manual');
  assert.equal(used(f.sql),0);
});

test('password protection blocks both queued and future captures without a usage limit',async t=>{
  for (const beforeDispatch of [true,false]) {
    const f=fixture(t);
    const link=await f.create();
    if (!beforeDispatch) await stage(f);
    f.sql.prepare("INSERT INTO link_credentials VALUES (?,1,1,?,?,1,'[]')").run(link.id,'a'.repeat(32),'b'.repeat(64));
    if (beforeDispatch) {
      await stage(f);
      assert.deepEqual(f.notices,[]);
    } else {
      let reads=0;
      const read=async()=>{reads++;return capture(html('Private'));};
      assert.deepEqual(f.notices.map(n=>n.type),['metadata','health']);
      await consumeMetadata(f.db,[message(f.notices[0])],read);
      await consumeHealth(f.db,[message(f.notices[1])],read,budget);
      assert.equal(reads,0);
      assert.deepEqual(f.notices.map(n=>f.current(n.jobId).status),['superseded','superseded']);
    }
    assert.equal((await readMetadata(f.db,link.id)).title,null);
  }
});
