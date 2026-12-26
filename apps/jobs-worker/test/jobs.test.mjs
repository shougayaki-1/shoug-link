import assert from 'node:assert/strict';
import test from 'node:test';
import {dispatchMetadata,consumeMetadata,readMetadata} from '../dist/index.js';
import {MetadataStore,maxAttempts} from '../dist/storage.js';
import {capture,fixture,html,message,parserEvents} from './fixture.mjs';

const snapshot=sql=>['links','link_versions','audit_logs','public_urls','idempotency_keys'].map(table=>
  sql.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());

test('committed outbox to a bounded queue, duplicate delivery and manual title precedence',async t=>{
  parserEvents(t,[{property:'og:title',content:'  A &amp; B  '},{name:'description',content:'Site note'},
    {property:'og:site_name',content:'Catalog'}]);
  const {sql,db,queue,notices,create,current}=fixture(t);
  const link=await create({title:'Manual title'});
  const before=snapshot(sql);
  const [a,b]=await Promise.all([dispatchMetadata(db,queue),dispatchMetadata(db,queue)]);
  assert.equal(a.sent+b.sent,1);
  assert.equal(a.staged+b.staged,1);
  const event=sql.prepare('SELECT * FROM outbox_events').get();
  assert.ok(event.metadata_staged_at);
  assert.equal(event.published_at,null);
  assert.deepEqual(notices,[{schemaVersion:1,type:'metadata',jobId:event.id}]);
  assert.doesNotMatch(JSON.stringify([current(event.id),notices]),/https|hidden|Manual/);
  const first=message(notices[0]),second=message(notices[0]);
  const calls=[];
  const read=async id=>{calls.push(id);return capture(html('Fallback'));};
  await Promise.all([consumeMetadata(db,[first],read),consumeMetadata(db,[second],read)]);
  assert.equal(current(event.id).status,'completed');
  assert.equal(current(event.id).attempts,1);
  assert.deepEqual([first.events,second.events],[['ack'],['ack']]);
  assert.deepEqual(calls,[event.id]);
  assert.deepEqual(snapshot(sql),before);
  const saved=sql.prepare('SELECT * FROM link_metadata').get();
  assert.equal(saved.title,'A & B');
  assert.doesNotMatch(JSON.stringify(saved),/hidden|catalog\.example/);
  const view=await readMetadata(db,link.id);
  assert.equal(view.title,'Manual title');
  assert.equal(view.description,'Site note');
  assert.equal(view.siteName,'Catalog');
  sql.exec('UPDATE outbox_events SET metadata_staged_at=NULL');
  await dispatchMetadata(db,queue);
  assert.equal(notices.length,1);
  assert.equal(current(event.id).status,'completed');
  assert.ok(sql.prepare('SELECT metadata_staged_at FROM outbox_events').get().metadata_staged_at);
});

test('broker outage, message loss and lease expiry recover without publishing twice per window',async t=>{
  parserEvents(t);
  const {db,sql,queue,notices,current,create}=fixture(t);
  const link=await create();
  const outage=await dispatchMetadata(db,{async send(){throw Error('not delivered');}});
  assert.deepEqual(outage,{staged:1,sent:0,deferred:1});
  assert.equal((await dispatchMetadata(db,queue)).sent,0);
  for (let i=0;i<2;i++) {
    sql.exec('UPDATE jobs SET dispatch_at=0');
    assert.equal((await dispatchMetadata(db,queue)).sent,1);
  }
  assert.deepEqual(notices[0],notices[1]);
  const store=new MetadataStore(db);
  const id=notices[0].jobId;
  const stale=await store.target(await store.claim(id));
  assert.equal(await store.claim(id),null);
  sql.exec('UPDATE jobs SET dispatch_at=0,lease_until=0');
  assert.equal((await dispatchMetadata(db,queue)).sent,1);
  const winner=message(notices[2]);
  await consumeMetadata(db,[winner],async()=>capture(html('Current')));
  assert.deepEqual(winner.events,['ack']);
  assert.equal(current(id).attempts,2);
  assert.equal(await store.complete(stale,{title:'Too late',description:null,siteName:null}),false);
  assert.equal(await store.fail(stale,'timeout',60),null);
  assert.equal((await readMetadata(db,link.id)).title,'Current');
});

test('destination changes before or during execution never overwrite metadata or edit link settings',async t=>{
  parserEvents(t);
  const {db,sql,queue,notices,current,create,edit,core,scope}=fixture(t);
  const first=await create();
  await dispatchMetadata(db,queue);
  const second=await edit(first,{destinationUrl:'https://new.example.org/'});
  await consumeMetadata(db,[message(notices[0])],async()=>assert.fail());
  assert.equal(current(notices[0].jobId).status,'superseded');
  await dispatchMetadata(db,queue);
  let third;
  await consumeMetadata(db,[message(notices[1])],async()=>{
    third=await edit(second,{destinationUrl:'https://revised.example.org/'});
    return capture(html('Stale'));
  });
  assert.equal(current(notices[1].jobId).status,'superseded');
  assert.equal(sql.prepare('SELECT count(*) n FROM link_metadata').get().n,0);
  await dispatchMetadata(db,queue);
  await consumeMetadata(db,[message(notices[2])],async()=>capture(html('Current')));
  assert.equal((await readMetadata(db,first.id)).title,'Current');
  const fourth=await edit(third,{destinationUrl:'https://final.example.org/'});
  assert.equal((await readMetadata(db,first.id)).title,null);
  await dispatchMetadata(db,queue);
  await core.transition(scope(),'delete',first.id,fourth.revision);
  await consumeMetadata(db,[message(notices[3])],async()=>assert.fail());
  assert.equal(current(notices[3].jobId).status,'superseded');
  assert.equal(await readMetadata(db,first.id),null);
  assert.equal((await dispatchMetadata(db,queue)).staged,0);
});

test('transient errors back off to a durable terminal state and early replays do not consume attempts',async t=>{
  const {db,sql,queue,notices,current,create}=fixture(t);
  await create();
  await dispatchMetadata(db,queue);
  const id=notices[0].jobId;
  for (let attempt=1;attempt<=maxAttempts;attempt++) {
    const msg=message(notices[0]);
    await consumeMetadata(db,[msg],async()=>capture(new Response('private upstream text',{status:503})));
    assert.deepEqual(msg.events,[attempt===maxAttempts?'ack':30*4**(attempt-1)]);
    const early=message(notices[0]);
    await consumeMetadata(db,[early],async()=>assert.fail());
    assert.deepEqual(early.events,['ack']);
    assert.equal(current(id).attempts,attempt);
    assert.equal(current(id).status,attempt===maxAttempts?'failed':'queued');
    assert.equal(current(id).last_error,'upstream');
    assert.doesNotMatch(JSON.stringify(current(id)),/private|hidden/);
    sql.exec('UPDATE jobs SET scheduled_at=0,dispatch_at=0');
  }
  assert.equal((await dispatchMetadata(db,queue)).sent,0);
});

test('failure during staging or final metadata persistence rolls back the respective D1 batch',async t=>{
  parserEvents(t);
  const {db,sql,queue,notices,current,create}=fixture(t);
  await create();
  sql.exec("CREATE TRIGGER abort_stage BEFORE UPDATE ON outbox_events BEGIN SELECT RAISE(ABORT,'synthetic'); END");
  await assert.rejects(dispatchMetadata(db,queue));
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,0);
  assert.equal(sql.prepare('SELECT metadata_staged_at FROM outbox_events').get().metadata_staged_at,null);
  sql.exec('DROP TRIGGER abort_stage');
  await dispatchMetadata(db,queue);
  const id=notices[0].jobId;
  for (const trigger of [
    "CREATE TRIGGER block BEFORE INSERT ON link_metadata BEGIN SELECT RAISE(IGNORE); END",
    "CREATE TRIGGER block BEFORE UPDATE ON jobs WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'private'); END",
  ]) {
    sql.exec(trigger);
    const msg=message(notices[0]);
    await consumeMetadata(db,[msg],async()=>capture(html('Not persisted')));
    assert.deepEqual(msg.events,[60]);
    assert.equal(current(id).status,'running');
    assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM link_metadata').get().n,0);
    sql.exec('DROP TRIGGER block; UPDATE jobs SET lease_until=0');
  }
  const msg=message(notices[0]);
  await consumeMetadata(db,[msg],async()=>capture(html('Recovered')));
  assert.deepEqual(msg.events,['ack']);
  assert.equal(current(id).status,'completed');
});

test('batch budget, malformed event quarantine, unrelated outbox events and per-message retry isolation',async t=>{
  parserEvents(t);
  const {db,sql,queue,notices,current,create}=fixture(t);
  for(let n=0;n<7;n++) await create();
  const [bad,other]=sql.prepare('SELECT id FROM outbox_events ORDER BY created_at,id').all();
  sql.prepare("UPDATE outbox_events SET payload_json='{\"schemaVersion\":2,\"raw\":\"hidden\"}' WHERE id=?").run(bad.id);
  sql.prepare("UPDATE outbox_events SET event_type='tag.create' WHERE id=?").run(other.id);
  assert.deepEqual(await dispatchMetadata(db,queue),{staged:5,sent:4,deferred:0});
  assert.deepEqual(await dispatchMetadata(db,queue),{staged:1,sent:1,deferred:0});
  assert.equal(current(bad.id).last_error,'invalid-event');
  assert.equal(current(bad.id).payload_json,'{}');
  assert.equal(current(other.id),undefined);
  const messages=[message({...notices[0],url:'https://unexpected.test/'}),...notices.map(message)];
  await consumeMetadata(db,messages,async id=>{
    if (id===notices[1].jobId) throw Error('hidden');
    return capture(html('Good'));
  });
  assert.deepEqual(messages.map(m=>m.events),[['ack'],['ack'],[30],['ack'],['ack'],['ack']]);
  assert.equal(current(notices[0].jobId).attempts,1);
});

test('exhausted leases fail once without accepting late metadata or reopening the job',async t=>{
  const {db,sql,queue,notices,current,create}=fixture(t);
  await create();
  await dispatchMetadata(db,queue);
  const id=notices[0].jobId;
  const store=new MetadataStore(db);
  for (let attempt=1;attempt<=maxAttempts;attempt++) {
    assert.equal((await store.claim(id)).attempts,attempt);
    sql.exec('UPDATE jobs SET lease_until=0,dispatch_at=0');
  }
  assert.equal(await store.claim(id),null);
  assert.equal(current(id).last_error,'lease-expired');
  assert.equal(current(id).status,'failed');
  assert.equal(current(id).attempts,maxAttempts);
  assert.equal((await dispatchMetadata(db,queue)).sent,0);
});

test('a source mismatch after restoring only part of the database cannot expose stale metadata',async t=>{
  parserEvents(t);
  const {db,sql,queue,notices,create}=fixture(t);
  const link=await create();
  await dispatchMetadata(db,queue);
  await consumeMetadata(db,[message(notices[0])],async()=>capture(html('Previous source')));
  assert.equal((await readMetadata(db,link.id)).title,'Previous source');
  sql.exec("UPDATE links SET destination_url='https://different.example.org/'");
  assert.equal((await readMetadata(db,link.id)).title,null);
});

test('alias-only revisions preserve a completed or pending result without extra delivery',async t=>{
  parserEvents(t);
  const {db,sql,create,edit,queue,notices}=fixture(t);
  let link=await create();
  // Reproduce #61's version/outbox contract on a branch without its alias API.
  async function alias(action) {
    link=await edit(link,{title:''});
    const event='link.alias.'+action;
    sql.prepare('UPDATE link_versions SET change_summary=? WHERE link_id=? AND version=?').run(event,link.id,link.revision);
    sql.prepare("UPDATE outbox_events SET event_type=? WHERE resource_id=? AND json_extract(payload_json,'$.revision')=?")
      .run(event,link.id,link.revision);
  }
  await dispatchMetadata(db,queue);
  await alias('create');
  await consumeMetadata(db,[message(notices[0])],async()=>{
    await alias('edit');
    return capture(html('Original'));
  });
  assert.equal((await readMetadata(db,link.id)).title,'Original');
  await alias('delete');
  await alias('create');
  assert.equal((await readMetadata(db,link.id)).title,'Original');
  assert.deepEqual(await dispatchMetadata(db,queue),{staged:0,sent:0,deferred:0});
  sql.prepare("UPDATE link_versions SET snapshot_json=json_set(snapshot_json,'$.destinationUrl','https://other.example.org') WHERE version=?")
    .run(link.revision-1);
  assert.equal((await readMetadata(db,link.id)).title,null);
});
