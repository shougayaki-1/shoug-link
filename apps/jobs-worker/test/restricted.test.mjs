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

test('one-use links are never dispatched, and removing restrictions restores periodic eligibility',async t=>{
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
  assert.deepEqual(notices.map(n=>n.type),['health']);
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
