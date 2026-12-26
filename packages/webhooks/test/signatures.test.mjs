import assert from 'node:assert/strict';
import {createHmac,randomBytes} from 'node:crypto';
import test from 'node:test';
import {seal,rotate,rewrap,packet,verifyWebhook,endpointHost} from '../dist/index.js';

const key=()=>randomBytes(32).toString('hex');
const id='00000000-0000-7000-8000-000000000001';
const event={schemaVersion:1,event:'link.created',eventId:'00000000-0000-7000-8000-000000000002',
  deliveryId:'00000000-0000-7000-8000-000000000003',occurredAt:'2026-12-26T12:00:00.000Z',
  linkId:'00000000-0000-7000-8000-000000000004',revision:1};
const endpoint='https://hooks.example.org/synthetic-private?path=fixture';
const configuration=()=>({keys:{active:1,versions:{1:key()}},protectedHosts:['admin.test','short.test']});
const signature=(signingSecret,timestamp,body)=>'v1='+createHmac('sha256',Buffer.from(signingSecret,'hex'))
  .update(timestamp+'.').update(body).digest('hex');

test('HMAC authenticates exact bytes, event and delivery identity within ±300s only',async t=>{
  const now=Date.now();
  t.mock.timers.enable({apis:['Date'],now});
  const config=configuration(),secret=key();
  const sealed=await seal(config,id,1,endpoint,secret);
  const {headers,body}=await packet(config,sealed,event);
  const time=headers['X-Shoug-Link-Timestamp'];
  assert.equal(headers['X-Shoug-Link-Signature'],signature(secret,time,body));
  const verify=(overrides={},raw=body)=>verifyWebhook(secret,new Headers({...headers,...overrides}),Buffer.from(raw));
  assert.deepEqual(await verify(),event);
  assert.equal(await verify({},body+' '),null);
  assert.equal(await verify({'X-Shoug-Link-Event':'link.deleted'}),null);
  assert.equal(await verify({'X-Shoug-Link-Delivery':id}),null);
  assert.equal(await verify({'X-Shoug-Link-Signature':'v2=abc'}),null);
  for (const offset of [-301,-300,300,301]) {
    const timestamp=String(Number(time)+offset);
    const result=await verify({'X-Shoug-Link-Timestamp':timestamp,'X-Shoug-Link-Signature':signature(secret,timestamp,body)});
    assert.deepEqual(result,Math.abs(offset)>300?null:event);
  }
  await assert.rejects(packet(config,sealed,{...event,destinationUrl:'https://hidden.example.org'}));
  assert.doesNotMatch(JSON.stringify([headers,body,sealed]),/synthetic-private|path=fixture/);
  for (const raw of [secret,config.keys.versions[1]]) assert.ok(!JSON.stringify([headers,body,sealed]).includes(raw));
});

test('fresh AES-GCM nonces, authenticated row identity, separate signing rotation and master-key rewrap',async()=>{
  const config=configuration(),secret=key(),next=key();
  const first=await seal(config,id,1,endpoint,secret);
  const again=await seal(config,id,1,endpoint,secret);
  assert.notEqual(first.nonce,again.nonce);
  assert.notEqual(first.ciphertext,again.ciphertext);
  for (const changes of [{id:event.linkId},{host:'other.example.org'},{generation:2},{keyVersion:3},
    {nonce:again.nonce},{ciphertext:again.ciphertext}]) await assert.rejects(packet(config,{...first,...changes},event));
  const both={...config,keys:{active:2,versions:{...config.keys.versions,2:key()}}};
  const migrated=await rewrap(both,first);
  assert.equal(migrated.generation,1);
  assert.equal(migrated.keyVersion,2);
  const onlyNew={...config,keys:{active:2,versions:{2:both.keys.versions[2]}}};
  await assert.rejects(packet(onlyNew,first,event));
  const matches=async(sealed,candidate)=>{
    const {headers,body}=await packet(onlyNew,sealed,event);
    return verifyWebhook(candidate,new Headers(headers),Buffer.from(body));
  };
  assert.deepEqual(await matches(migrated,secret),event);
  await assert.rejects(rotate(onlyNew,migrated,secret));
  const rotated=await rotate(onlyNew,migrated,next);
  assert.equal(rotated.generation,2);
  assert.deepEqual(await matches(rotated,next),event);
  assert.equal(await matches(rotated,secret),null);
});

test('offline validation rechecks protected hosts at signing, rejects unsafe endpoints and malformed configuration',async()=>{
  const config=configuration();
  for (const url of ['http://hooks.example.org','https://127.0.0.1','https://user@hooks.example.org','https://short.test/',
    'https://hooks.example.org/#fragment','https://hooks.example.org:8080']) assert.equal(endpointHost(url,config),null);
  assert.equal(endpointHost(endpoint,{...config,protectedHosts:[]}),null);
  await assert.rejects(seal(config,id,1,endpoint,'too-short'));
  const valid=await seal(config,id,1,endpoint,key());
  await assert.rejects(packet({...config,protectedHosts:['example.org']},valid,event));
  await assert.rejects(packet({...config,keys:{active:2,versions:config.keys.versions}},valid,event));
});
