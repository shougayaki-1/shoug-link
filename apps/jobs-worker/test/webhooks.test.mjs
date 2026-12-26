import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {uuidV7} from '@shoug-link/core-db';
import {seal,rotate,verifyWebhook} from '@shoug-link/webhooks';
import {dispatchWebhooks,consumeWebhooks,pruneWebhookHistory} from '../dist/index.js';
import {WebhookStore} from '../dist/webhook-store.js';
import {fixture,message} from './fixture.mjs';

const key=()=>randomBytes(32).toString('hex');
const response=(status=204)=>async()=>new Response(null,{status});
const verify=(packet,secret)=>verifyWebhook(secret,new Headers(packet.headers),Buffer.from(packet.body));
async function setup(t,total=1) {
  const f=fixture(t);
  const config={keys:{active:1,versions:{1:key()}},protectedHosts:['short.test','admin.test']};
  const options={config,usagePercent:30,remaining:5};
  const secret=key(),hooks=[];
  f.sql.exec("INSERT INTO principal_permissions VALUES ('actor','webhooks:manage',1)");
  for (let n=0;n<total;n++) {
    const hook=await seal(config,uuidV7(Date.now()),1,'https://receiver.example.org/private?fixture=hidden',secret);
    hooks.push(hook);
    f.sql.prepare(`INSERT INTO webhooks(id,owner_id,name,host,generation,key_version,nonce,ciphertext,revision,enabled,created_at,updated_at)
      VALUES (?,'actor','test',?,1,1,?,?,1,1,1,1)`).run(hook.id,hook.host,hook.nonce,hook.ciphertext);
    for (const type of ['link.created','link.updated','link.unhealthy'])
      f.sql.prepare("INSERT INTO webhook_subscriptions VALUES (?,?,1,0)").run(hook.id,type);
  }
  const dispatch=(budget=options,queue=f.queue)=>dispatchWebhooks(f.db,queue,budget);
  const consume=async(notice,simulate,budget=options)=>{
    const msg=message(notice);
    await consumeWebhooks(f.db,[msg],simulate,budget);
    return msg.events;
  };
  const rows=()=>f.sql.prepare('SELECT * FROM webhook_deliveries ORDER BY rowid').all();
  return {...f,config,options,secret,hooks,dispatch,consume,rows};
}

test('bounded concurrent fanout creates one stable delivery per webhook and event, with no private fields',async t=>{
  const f=await setup(t,7);
  const {id}=await f.create();
  f.sql.exec(`UPDATE outbox_events SET payload_json=json_set(payload_json,'$.destinationUrl','private','$.title','hidden')`);
  const event=f.sql.prepare('SELECT * FROM outbox_events').get();
  const first=await f.dispatch();
  assert.equal(first.staged,5);
  assert.equal(first.sent,5);
  assert.equal(f.sql.prepare('SELECT webhook_staged_at FROM outbox_events').get().webhook_staged_at,null);
  await Promise.all([f.dispatch(),f.dispatch()]);
  assert.equal(f.rows().length,7);
  assert.equal(f.notices.length,7);
  assert.equal(new Set(f.notices.map(n=>n.deliveryId)).size,7);
  assert.ok(f.sql.prepare('SELECT webhook_staged_at FROM outbox_events').get().webhook_staged_at);
  assert.equal(f.sql.prepare('SELECT metadata_staged_at FROM outbox_events').get().metadata_staged_at,null);
  const notices=f.notices.map(n=>message(n));
  let calls=0;
  const packets=[];
  const simulate=async packet=>{calls++;packets.push(packet);return new Response(null,{status:204});};
  await Promise.all([f.consume(f.notices[0],simulate),f.consume(f.notices[0],simulate)]);
  assert.equal(calls,1);
  await consumeWebhooks(f.db,notices.slice(1,6),simulate,f.options);
  await f.consume(f.notices[6],simulate);
  assert.equal(calls,7);
  for (const packet of packets) {
    const content=await verify(packet,f.secret);
    assert.equal(content.linkId,id);
    assert.equal(content.eventId,event.id);
    assert.equal(content.event,'link.created');
  }
  assert.doesNotMatch(JSON.stringify([packets,f.rows(),f.notices]),/http|hidden|catalog|private|receiver|fixture/);
  assert.ok(f.rows().every(d=>d.status==='delivered' && d.total_attempts===1));
  f.sql.exec("UPDATE outbox_events SET webhook_staged_at=NULL");
  assert.equal((await f.dispatch()).staged,0);
  assert.equal(f.rows().length,7);
});

test('budget, outage, missing keys and revoked grants preserve work until an authorized redispatch',async t=>{
  const f=await setup(t);
  await f.create();
  const denied={...f.options,usagePercent:95};
  assert.equal((await dispatchWebhooks(f.db,f.queue)).paused,true);
  assert.equal((await f.dispatch(denied)).paused,true);
  assert.equal(f.rows().length,0);
  assert.equal((await f.dispatch(f.options,{async send(){throw Error('private');}})).deferred,1);
  assert.equal(f.rows().length,1);
  assert.equal((await f.dispatch()).sent,0);
  f.sql.exec('UPDATE webhook_deliveries SET dispatch_at=1');
  const unavailable={...f.options,config:{...f.config,keys:{active:2,versions:{2:key()}}}};
  assert.equal((await f.dispatch(unavailable)).sent,0);
  assert.equal((await f.dispatch()).sent,1);
  const notice=f.notices[0];
  let calls=0;
  const simulate=async()=>{calls++;return new Response();};
  for (const budget of [denied,unavailable,{...f.options,remaining:0}]) await f.consume(notice,simulate,budget);
  await f.consume({...notice,endpoint:'private'},simulate);
  f.sql.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await f.consume(notice,simulate);
  assert.equal(calls,0);
  assert.equal(f.rows()[0].attempts,0);
  f.sql.exec("INSERT INTO principal_permissions VALUES ('actor','links:read',1)");
  await f.consume(notice,simulate);
  assert.equal(calls,1);
  assert.equal(f.rows()[0].status,'delivered');
});

test('same event and raw body, fresh timestamp and rotated signing secret after transient failure',async t=>{
  const f=await setup(t);
  await f.create();
  await f.dispatch();
  const notice=f.notices[0],packets=[];
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const send=async packet=>{packets.push(packet);return new Response(null,{status:packets.length===1?429:204});};
  assert.deepEqual(await f.consume(notice,send),[30]);
  assert.deepEqual(await f.consume(notice,send),['ack']);
  assert.equal(packets.length,1);
  const next=key();
  const sealed=await rotate(f.config,f.hooks[0],next);
  f.sql.prepare("UPDATE webhooks SET nonce=?,ciphertext=?,generation=2,revision=2").run(sealed.nonce,sealed.ciphertext);
  f.sql.exec("UPDATE webhook_deliveries SET next_retry_at=1");
  t.mock.timers.tick(30_000);
  assert.deepEqual(await f.consume(notice,send),['ack']);
  assert.equal(packets[0].body,packets[1].body);
  assert.notEqual(packets[0].headers['X-Shoug-Link-Timestamp'],packets[1].headers['X-Shoug-Link-Timestamp']);
  assert.ok(await verify(packets[0],f.secret));
  assert.ok(await verify(packets[1],next));
  assert.equal(await verify(packets[1],f.secret),null);
  assert.equal(f.rows()[0].status,'delivered');
});

test('six attempts, expiry fencing and terminal errors never retain raw diagnostics',async t=>{
  const f=await setup(t);
  await f.create();
  await f.dispatch();
  const notice=f.notices[0];
  const store=new WebhookStore(f.db,f.config.keys);
  const old=await store.claim(notice.deliveryId);
  f.sql.exec("UPDATE webhook_deliveries SET lease_until=1");
  const winner=await store.claim(notice.deliveryId);
  assert.equal(await store.current(old),null);
  assert.equal(await store.finish(old,null,204),0);
  assert.equal(await store.finish(winner,'upstream',500),120);
  for (const expected of [480,1920,7680,'ack']) {
    f.sql.exec('UPDATE webhook_deliveries SET next_retry_at=1');
    assert.deepEqual(await f.consume(notice,async()=>{throw Error('synthetic-private-diagnostic');}),[expected]);
  }
  assert.equal(f.rows()[0].attempts,6);
  assert.equal(f.rows()[0].status,'failed');
  assert.equal(f.rows()[0].last_error,'upstream');
  assert.doesNotMatch(JSON.stringify(f.rows()),/synthetic|private|diagnostic/);
  assert.deepEqual(await f.consume(notice,response()),['ack']);
  f.sql.exec('UPDATE webhook_deliveries SET updated_at=1');
  assert.equal(await pruneWebhookHistory(f.db),0);
  assert.equal(f.rows().length,1);
});

test('redirects, overlong responses, altered ciphertext and timed out streams are isolated',async t=>{
  const f=await setup(t,5);
  await f.create();
  await f.dispatch();
  await f.consume(f.notices[0],async()=>new Response(null,{status:302,headers:{location:'https://other.example.org/private'}}));
  await f.consume(f.notices[1],async()=>new Response(new Uint8Array(65537)));
  await f.consume(f.notices[2],response(403));
  f.sql.prepare("UPDATE webhooks SET ciphertext=lower(hex(randomblob(80))) WHERE id=?").run(f.rows().find(d=>d.id===f.notices[3].deliveryId).webhook_id);
  let leaked=false;
  await f.consume(f.notices[3],async()=>{leaked=true;return new Response();});
  assert.equal(leaked,false);
  t.mock.timers.enable({apis:['setTimeout']});
  let cancelled=false,notify;
  const ready=new Promise(resolve=>{notify=resolve;});
  const attempt=f.consume(f.notices[4],async()=>new Response(new ReadableStream({
    pull(){notify();},cancel(){cancelled=true;},
  })));
  await ready;
  t.mock.timers.tick(10_000);
  assert.deepEqual(await attempt,[30]);
  assert.equal(cancelled,true);
  assert.deepEqual(f.notices.map(n=>f.rows().find(d=>d.id===n.deliveryId).last_error),['redirect','oversize','rejected','configuration','timeout']);
});

test('event age, unsubscribe, unsupported clicks and malformed payloads cannot be delivered',async t=>{
  const f=await setup(t);
  const link=await f.create();
  const one=f.sql.prepare('SELECT * FROM outbox_events').get();
  f.sql.prepare('UPDATE webhook_subscriptions SET subscribed_at=?,after_rowid=1').run(one.created_at);
  const add=f.sql.prepare('INSERT INTO outbox_events(id,event_type,resource_id,payload_json,created_at) VALUES (?,?,?,?,?)');
  add.run(uuidV7(Date.now()),'link.clicked',link.id,one.payload_json,one.created_at+1);
  add.run(uuidV7(Date.now()),'link.unhealthy',link.id,'{}',one.created_at+1);
  await f.dispatch();
  assert.equal(f.rows().length,0);
  assert.equal(f.sql.prepare("SELECT webhook_stage_error FROM outbox_events WHERE event_type='link.unhealthy'").get().webhook_stage_error,'invalid-event');
  add.run(uuidV7(Date.now()),'link.edit',link.id,one.payload_json,one.created_at+2);
  await f.dispatch();
  f.sql.exec("DELETE FROM webhook_subscriptions WHERE event_type='link.updated'");
  await f.consume(f.notices[0],response());
  assert.equal(f.rows()[0].attempts,0);
});
