import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatchHealth, consumeHealth, pruneHealthHistory, consumeMetadata } from '../dist/index.js';
import { HealthStore } from '../dist/health-store.js';
import { inspectHealth } from '../dist/health.js';
import { capture, fixture, message } from './fixture.mjs';

const ample={usagePercent:40,remaining:5};
const response=(status,headers={})=>new Response(null,{status,headers});
const sample=status=>async()=>capture(response(status));
const summary=sql=>sql.prepare('SELECT * FROM link_health').get();
const history=sql=>sql.prepare('SELECT * FROM health_checks ORDER BY rowid').all();
const events=sql=>sql.prepare("SELECT * FROM outbox_events WHERE event_type IN ('link.unhealthy','link.recovered') ORDER BY rowid").all();
const due=sql=>sql.exec('UPDATE links SET created_at=1;UPDATE link_health SET checked_at=1');
async function start(f) {
  due(f.sql);
  assert.equal((await dispatchHealth(f.db,f.queue,ample)).sent,1);
  return f.notices.at(-1);
}
async function check(f,notice,read) {
  const m=message(notice);
  await consumeHealth(f.db,[m],read,ample);
  return m.events;
}

test('two consecutive 404/410 observations raise one alert, interruptions do not recover, healthy recovers once',async t=>{
  const f=fixture(t);
  const link=await f.create();
  const {db,sql,queue,current}=f;
  const notice=await start(f);
  assert.deepEqual(notice,{schemaVersion:1,type:'health',jobId:notice.jobId});
  const before=sql.prepare('SELECT * FROM links').get();
  const first=await Promise.all([check(f,notice,sample(404)),check(f,notice,sample(404))]);
  assert.deepEqual(first.flat().sort(),[60,'ack']);
  assert.equal(summary(sql).status,'unconfirmed');
  assert.equal(summary(sql).consecutive_failures,1);
  assert.equal(events(sql).length,0);
  assert.equal(current(notice.jobId).status,'queued');
  await check(f,notice,sample(404));
  assert.equal(history(sql).length,1);
  sql.exec('UPDATE jobs SET scheduled_at=1');
  assert.deepEqual(await check(f,notice,sample(410)),['ack']);
  assert.equal(summary(sql).status,'broken');
  assert.equal(summary(sql).consecutive_failures,2);
  assert.deepEqual(events(sql).map(e=>e.event_type),['link.unhealthy']);
  assert.equal(current(notice.jobId).status,'completed');
  assert.equal((await dispatchHealth(db,queue,ample)).sent,0);
  for (const status of [404,403,401,200,204]) await check(f,await start(f),sample(status));
  assert.deepEqual(history(sql).map(row=>row.result),
    ['unconfirmed','broken','broken','unconfirmed','unconfirmed','healthy','healthy']);
  assert.deepEqual(events(sql).map(e=>e.event_type),['link.unhealthy','link.recovered']);
  assert.ok(events(sql).every(e=>e.resource_id===link.id && e.published_at===null));
  assert.doesNotMatch(JSON.stringify([events(sql),history(sql),summary(sql),current(notice.jobId),notice]),/https|hidden|catalog/);
  assert.deepEqual(sql.prepare('SELECT * FROM links').get(),before);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM link_versions').get().n,1);
});

test('challenge, denied access and malformed responses never confirm a missing page',async t=>{
  const f=fixture(t);
  await f.create();
  for (const captureResponse of [
    response(403),response(401),response(404,{'cf-mitigated':'challenge'}),response(200,{'cf-mitigated':'challenge'}),
    response(404,{'content-length':'1000'}),response(404,{'content-encoding':'gzip'}),
    response(302,{location:'https://admin.example.org/private'}),response(302,{location:'http://127.0.0.1/'}),
  ]) {
    await check(f,await start(f),async()=>capture(captureResponse));
    assert.equal(summary(f.sql).status,'unconfirmed');
    assert.equal(summary(f.sql).consecutive_failures,0);
  }
  assert.equal(events(f.sql).length,0);
  assert.equal(history(f.sql)[0].status_code,403);
  const inspect=(...responses)=>inspectHealth('https://catalog.example.org/',capture(...responses),new AbortController().signal);
  assert.equal((await inspect(response(302,{location:'/item'}),response(204))).data.observation,'healthy');
  assert.equal((await inspect(response(302,{location:'https://short.test/'}),response(204))).reason,'blocked');
  assert.equal((await inspect(...Array.from({length:6},(_,i)=>response(302,{location:'/'+i})),response(204))).reason,'blocked');
  const bytes=256*1024;
  assert.equal((await inspect(new Response(new Uint8Array(bytes)))).data.observation,'healthy');
  assert.equal((await inspect(new Response(new Uint8Array(bytes+1)))).reason,'oversize');
  assert.equal((await inspect(response(404,{'content-length':String(bytes+1)}))).reason,'oversize');
});

test('blocked budget or missing budget defers every job, allocates by batch, skips stale targets and spreads first checks',async t=>{
  const f=fixture(t);
  const {db,sql,queue,notices}=f;
  for (let i=0;i<9;i++) await f.create();
  sql.exec("UPDATE links SET created_at=253402300799000");
  assert.equal((await dispatchHealth(db,queue,ample)).staged,0);
  due(sql);
  sql.exec("UPDATE links SET status='paused' WHERE rowid=1;UPDATE links SET expires_at=1 WHERE rowid=2;UPDATE links SET starts_at=253402300799000 WHERE rowid=3");
  for (const budget of [undefined,{...ample,usagePercent:85},{...ample,usagePercent:NaN},{...ample,remaining:0}])
    assert.deepEqual(await dispatchHealth(db,queue,budget),{staged:0,sent:0,deferred:0,paused:true});
  assert.equal((await dispatchHealth(db,queue,{...ample,remaining:1})).sent,1);
  let reads=0;
  const read=async()=>{reads++;return capture(response(200));};
  await consumeHealth(db,[message(notices[0])],read,{...ample,usagePercent:85});
  await consumeMetadata(db,[message({...notices[0],type:'metadata'})],read);
  assert.equal(reads,0);
  assert.equal(f.current(notices[0].jobId).attempts,0);
  sql.exec('UPDATE jobs SET dispatch_at=1');
  await Promise.all([dispatchHealth(db,queue,ample),dispatchHealth(db,queue,ample)]);
  assert.equal(new Set(notices.map(n=>n.jobId)).size,6);
  assert.equal(notices.length,7);
  await consumeHealth(db,notices.slice(1).map(message),read,{...ample,remaining:2});
  assert.equal(reads,2);
  assert.equal(history(sql).length,2);
});

test('timeout aborts the reader and transient failures use bounded retries',async t=>{
  const f=fixture(t);
  await f.create();
  const notice=await start(f);
  let signal,notify;
  const started=new Promise(resolve=>{notify=resolve;});
  t.mock.timers.enable({apis:['setTimeout']});
  const result=check(f,notice,async(_id,s)=>{signal=s;notify();return new Promise(()=>{});});
  await started;
  t.mock.timers.tick(10_000);
  assert.deepEqual(await result,[60]);
  assert.equal(signal.aborted,true);
  assert.equal(summary(f.sql).status,'timeout');
  f.sql.exec('UPDATE jobs SET scheduled_at=1');
  assert.deepEqual(await check(f,notice,sample(429)),[300]);
  f.sql.exec('UPDATE jobs SET scheduled_at=1');
  assert.deepEqual(await check(f,notice,sample(500)),['ack']);
  assert.equal(f.current(notice.jobId).attempts,3);
  assert.equal(f.current(notice.jobId).status,'completed');
  assert.equal(events(f.sql).length,0);
  assert.deepEqual(history(f.sql).map(h=>h.status_code),[null,429,500]);
});

test('changed destination, expired or competing leases and outbox failures cannot commit partial observations',async t=>{
  const f=fixture(t);
  const link=await f.create();
  const {sql,db}=f;
  const first=await start(f);
  await check(f,first,async()=>{
    await f.edit(link,{destinationUrl:'https://catalog.example.org/replaced'});
    return capture(response(404));
  });
  assert.equal(f.current(first.jobId).status,'superseded');
  assert.equal(history(sql).length,0);
  const next=await start(f);
  const store=new HealthStore(db);
  const stale=await store.target(await store.claim(next.jobId));
  sql.exec('UPDATE jobs SET lease_until=0 WHERE status=\'running\'');
  const replacement=await store.target(await store.claim(next.jobId));
  assert.equal(await store.record(stale,'healthy',200),0);
  assert.equal(history(sql).length,0);
  assert.equal(await store.record(replacement,'missing',404),300);
  sql.exec(`UPDATE jobs SET scheduled_at=1;
    CREATE TRIGGER lose_event BEFORE INSERT ON outbox_events BEGIN SELECT RAISE(IGNORE); END`);
  assert.deepEqual(await check(f,next,sample(404)),[60]);
  assert.equal(history(sql).length,1);
  assert.equal(summary(sql).status,'unconfirmed');
  assert.equal(events(sql).length,0);
  sql.exec("DROP TRIGGER lose_event; UPDATE jobs SET lease_until=0 WHERE status='running'");
  await check(f,next,sample(404));
  assert.equal(events(sql).length,1);
  assert.equal(history(sql).length,2);
  sql.exec("UPDATE health_checks SET checked_at=1 WHERE result='unconfirmed'");
  assert.equal(await pruneHealthHistory(db),1);
  assert.equal(await pruneHealthHistory(db),0);
  assert.equal(summary(sql).status,'broken');
  assert.equal(events(sql).length,1);
});
