import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {verifyWebhook} from '@shoug-link/webhooks';
import {setup,config,assertion,hostname,signed,actorId} from './fixture.mjs';
import {openapi} from '../dist/index.js';
import {dispatchWebhooks,consumeWebhooks} from '../../jobs-worker/dist/index.js';
import {WebhookStore} from '../../jobs-worker/dist/webhook-store.js';

const key=()=>randomBytes(32).toString('hex');
const permissions=['links:read','links:create','webhooks:manage'];
const createBody=()=>({name:'Synthetic',events:['link.created','link.deleted'],
  endpoint:'https://receiver.example.org/hidden?key=private',signingSecret:key(),enabled:true});
function local(t,opts={}) {
  const webhooks={keys:{active:1,versions:{1:key()}},protectedHosts:['short.test','admin.test']};
  const f=setup(t,{permissions,config:{...config,webhooks},...opts});
  const request=(method,path,body,etag,idem=crypto.randomUUID(),jwt=assertion)=>f.app.request(hostname+path,{
    method,headers:{authorization:'Bearer test','cf-access-jwt-assertion':jwt,'Idempotency-Key':idem,
      ...(body!==undefined?{'Content-Type':'application/json'}:{}),...(etag?{'If-Match':etag}:{})},
    body:body===undefined?undefined:JSON.stringify(body),
  });
  const create=(body=createBody(),idem)=>request('POST','/webhooks',body,null,idem);
  const rows=table=>f.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all();
  const hooks=async()=> (await (await f.get('/webhooks')).json()).items;
  const options={config:webhooks,usagePercent:10,remaining:5};
  const notices=[];
  const dispatch=()=>dispatchWebhooks(f.binding,{async send(notice){notices.push(notice);}},options);
  const consume=async(notice,status)=>{
    const packets=[];
    const msg={body:notice,ack(){},retry(){}};
    await consumeWebhooks(f.binding,[msg],async packet=>{packets.push(packet);return new Response(null,{status});},options);
    return packets;
  };
  return {...f,webhooks,request,create,hooks,rows,options,notices,dispatch,consume};
}

test('owner, webhooks:manage and links:read remain mandatory, unavailable by default',async t=>{
  const off=setup(t,{permissions});
  assert.equal((await off.get('/webhooks')).status,503);
  const f=local(t);
  assert.equal((await f.get('/webhooks',await signed({subject:'other'}))).status,401);
  for (const missing of ['links:read','webhooks:manage']) {
    const unauthorized=local(t,{permissions:permissions.filter(p=>p!==missing)});
    assert.equal((await unauthorized.get('/webhooks')).status,403);
    assert.equal((await unauthorized.create()).status,403);
    assert.equal(unauthorized.rows('webhooks').length,0);
  }
  for(const data of [{events:['link.clicked']},{events:['link.deleted','link.deleted']},{endpoint:'https://127.0.0.1/'},
    {endpoint:'https://admin.test/private'},{endpoint:'http://receiver.example.org/'},{signingSecret:'bad'},{destinationUrl:'hidden'}])
    assert.equal((await f.create({...createBody(),...data})).status,422);
  assert.equal((await f.create(createBody(),'')).status,400);
  assert.equal((await f.get('/webhooks?limit=2&limit=3')).status,400);
  assert.equal((await f.get('/webhooks?cursor=foo')).status,400);
  assert.equal(f.rows('webhooks').length,0);
  const schema=openapi.paths['/webhooks'].post.requestBody.content['application/json'].schema;
  assert.equal(schema.properties.signingSecret.writeOnly,true);
  assert.equal(schema.properties.endpoint.writeOnly,true);
});

test('creation, editing, subscription fences, rotation, deletion and receipts omit endpoint and secrets',async t=>{
  const f=local(t);
  const input=createBody();
  const [a,b]=await Promise.all([f.create(input,'same'),f.create(input,'same')]);
  assert.equal(a.status,201);
  assert.equal(b.status,201);
  const created=await a.json();
  assert.deepEqual(created,await b.json());
  assert.equal((await f.create({...input,name:'changed'},'same')).status,409);
  assert.equal(f.rows('webhooks').length,1);
  assert.equal(f.rows('audit_logs').length,1);
  const [item]=await f.hooks();
  assert.deepEqual(item.events,input.events);
  assert.equal(item.host,'receiver.example.org');
  assert.equal(item.etag,a.headers.get('etag'));
  const path='/webhooks/'+item.id;
  assert.equal((await f.request('PATCH',path,{name:'change'})).status,428);
  assert.equal((await f.request('PATCH',path,{events:[]},item.etag)).status,422);
  assert.equal((await f.request('PATCH',path,{endpoint:input.endpoint},item.etag)).status,422);
  const edit=()=>f.request('PATCH',path,{name:'change',events:['link.unhealthy']},item.etag,'edit');
  const editResponse=await edit();
  assert.equal(editResponse.status,200);
  assert.deepEqual(await editResponse.json(),{id:item.id,revision:2});
  assert.equal((await edit()).status,200);
  assert.equal((await f.request('DELETE',path,undefined,item.etag)).status,412);
  const [edited]=await f.hooks();
  assert.deepEqual(edited.events,['link.unhealthy']);
  assert.equal(edited.name,'change');
  const signingSecret=key();
  const rotate=()=>f.request('POST',path+'/rotate-secret',{signingSecret},edited.etag,'rotate');
  assert.equal((await rotate()).status,200);
  assert.equal((await rotate()).status,200);
  const [rotated]=await f.hooks();
  assert.equal(rotated.generation,2);
  const saved=JSON.stringify([created,item,edited,rotated,...['webhooks','idempotency_keys','audit_logs'].map(f.rows)]);
  for (const secret of [input.signingSecret,signingSecret,f.webhooks.keys.versions[1],'hidden','private'])
    assert.ok(!saved.includes(secret));
  const remove=()=>f.request('DELETE',path,undefined,rotated.etag,'delete');
  assert.equal((await remove()).status,200);
  assert.equal((await remove()).status,200);
  assert.deepEqual(await f.hooks(),[]);
  assert.equal(f.rows('webhooks')[0].ciphertext,null);
  assert.equal(f.rows('webhooks')[0].nonce,null);
  assert.deepEqual(f.rows('webhook_subscriptions'),[]);
  assert.equal((await f.get(path+'/deliveries')).status,404);
});

test('test admission limit, history scoping, failed delivery replay and fresh HMAC after rotation',async t=>{
  const f=local(t);
  const settings=createBody();
  const first=await (await f.create(settings)).json();
  const second=await (await f.create({...createBody(),enabled:false})).json();
  const path='/webhooks/'+first.id,other='/webhooks/'+second.id;
  const send=id=>f.request('POST',path+'/test',undefined,null,'test'+id);
  assert.equal((await f.request('POST',path+'/test',{})).status,400);
  assert.equal((await f.request('POST',other+'/test')).status,409);
  const created=await send(1);
  assert.equal(created.status,202);
  const receipt=await created.json();
  assert.deepEqual(await (await send(1)).json(),receipt);
  const retryPath='/webhook-deliveries/'+receipt.deliveryId+'/retry';
  assert.equal((await f.request('POST',retryPath)).status,409);
  await f.dispatch();
  const [failed]=await f.consume(f.notices[0],403);
  const body=await verifyWebhook(settings.signingSecret,new Headers(failed.headers),Buffer.from(failed.body));
  assert.equal(body.event,'webhook.test');
  assert.equal(body.eventId,receipt.eventId);
  assert.equal(Object.hasOwn(body,'linkId'),false);
  const history=async()=> (await (await f.get(path+'/deliveries')).json()).items;
  assert.equal((await history())[0].canRetry,true);
  const next=key();
  const hook=(await f.hooks()).find(h=>h.id===first.id);
  assert.equal((await f.request('POST',path+'/rotate-secret',{signingSecret:next},hook.etag)).status,200);
  const retry=()=>f.request('POST',retryPath,undefined,null,'retry-key');
  assert.equal((await retry()).status,202);
  assert.equal((await retry()).status,202);
  assert.equal((await f.request('POST',retryPath)).status,409);
  await f.dispatch();
  const [delivered]=await f.consume(f.notices[1],204);
  assert.equal(delivered.body,failed.body);
  assert.deepEqual(await verifyWebhook(next,new Headers(delivered.headers),Buffer.from(delivered.body)),body);
  assert.equal(await verifyWebhook(settings.signingSecret,new Headers(delivered.headers),Buffer.from(delivered.body)),null);
  const [completed]=await history();
  assert.equal(completed.status,'delivered');
  assert.equal(completed.attempts,1);
  assert.equal(completed.totalAttempts,2);
  assert.equal(completed.canRetry,false);
  for (let i=2;i<=5;i++) assert.equal((await send(i)).status,202);
  assert.equal((await send(6)).status,429);
  assert.equal((await send(1)).status,202);
  assert.equal((await history()).length,5);
  const page=await (await f.get(path+'/deliveries?limit=1')).json();
  assert.equal(page.items.length,1);
  assert.equal((await f.get(other+'/deliveries?cursor='+page.nextCursor)).status,400);
  assert.equal((await (await f.get(path+'/deliveries?cursor='+page.nextCursor)).json()).items.length,4);
  assert.equal((await f.get('/webhooks?cursor='+page.nextCursor)).status,400);
  assert.doesNotMatch(JSON.stringify([page,await history(),f.rows('audit_logs')]),/private|hidden|signingSecret|ciphertext/);
});

test('no permission change, dropped receipt or failed subscription insert can leave an unaudited webhook',async t=>{
  let revoke=false;
  const f=local(t,{beforeBatch:db=>{if (revoke) db.exec("DELETE FROM principal_permissions WHERE permission='webhooks:manage'");}});
  for (const table of ['webhook_subscriptions','idempotency_keys']) {
    f.db.exec('CREATE TRIGGER suppress BEFORE INSERT ON '+table+' BEGIN SELECT RAISE(IGNORE); END');
    assert.equal((await f.create()).status,500);
    assert.equal(f.rows('webhooks').length,0);
    assert.equal(f.rows('audit_logs').length,0);
    f.db.exec('DROP TRIGGER suppress');
  }
  revoke=true;
  assert.equal((await f.create()).status,403);
  assert.equal(f.rows('webhooks').length,0);
  const hidden=local(t,{beforeList:db=>db.exec("DELETE FROM principal_permissions WHERE permission='links:read'")});
  await hidden.create();
  assert.equal((await hidden.get('/webhooks')).status,403);
});

test('unsubscribe and disable cancel queued, leased and failed work permanently even after resubscription',async t=>{
  for (const disable of [false,true]) {
    const f=local(t);
    const input=createBody();
    await f.create(input);
    const [hook]=await f.hooks();
    const path='/webhooks/'+hook.id;
    for (let i=0;i<3;i++) await f.post(undefined,{'Idempotency-Key':'link'+i});
    await f.dispatch();
    assert.equal(f.notices.length,3);
    await f.consume(f.notices[0],403);
    const store=new WebhookStore(f.binding,f.webhooks.keys);
    const lease=await store.claim(f.notices[1].deliveryId);
    assert.ok(await store.current(lease));
    const patch=disable?{enabled:false}:{events:['link.updated']};
    assert.equal((await f.request('PATCH',path,patch,hook.etag)).status,200);
    assert.equal(await store.current(lease),null);
    assert.equal(await store.finish(lease,null,204),0);
    assert.ok(f.rows('webhook_deliveries').every(r=>r.status==='cancelled'));
    const [paused]=await f.hooks();
    await f.post(undefined,{'Idempotency-Key':'while-paused'});
    assert.equal((await f.request('PATCH',path,{enabled:true,events:input.events},paused.etag)).status,200);
    assert.equal((await f.dispatch()).sent,0);
    for (const notice of f.notices) {
      assert.deepEqual(await f.consume(notice,204),[]);
      assert.equal((await f.request('POST','/webhook-deliveries/'+notice.deliveryId+'/retry')).status,409);
    }
    await f.post(undefined,{'Idempotency-Key':'new-event'});
    assert.equal((await f.dispatch()).sent,1);
    assert.equal(f.rows('webhook_deliveries').length,4);
  }
});

test('owner ID remains bound to the authenticated subject across a delayed job',async t=>{
  const f=local(t);
  await f.create();
  const [hook]=await f.hooks();
  await f.request('POST','/webhooks/'+hook.id+'/test');
  await f.dispatch();
  f.db.prepare("UPDATE principals SET enabled=0 WHERE id=?").run(actorId);
  assert.deepEqual(await f.consume(f.notices[0],204),[]);
  assert.equal(f.rows('webhook_deliveries')[0].attempts,0);
});

test('revocation after claiming a delivery blocks even the simulated handoff and does not spend an attempt',async t=>{
  let armed=false;
  const f=local(t,{afterFirst:sql=>{
    if (armed && sql.includes('d.link_revision AS linkRevision')) {
      armed=false;
      f.db.exec("DELETE FROM principal_permissions WHERE permission='webhooks:manage'");
    }
  }});
  await f.create();
  const [hook]=await f.hooks();
  await f.request('POST','/webhooks/'+hook.id+'/test');
  await f.dispatch();
  armed=true;
  assert.deepEqual(await f.consume(f.notices[0],204),[]);
  assert.equal(armed,false);
  const [job]=f.rows('webhook_deliveries');
  assert.equal(job.status,'queued');
  assert.equal(job.attempts,0);
  assert.equal(job.total_attempts,0);
});
