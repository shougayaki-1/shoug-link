import assert from 'node:assert/strict';
import test from 'node:test';
import { fitsMutationBody, MutationNotSentError, webMutation } from '../src/features/links/quick-create/internal.ts';

const path='/internal/api/links/019c181a-0000-7000-8000-000000000077';
const csrf='/internal/api/csrf';
const patch={title:'資料'};
const validProof=()=>Response.json({token:'1800000000.'+'a'.repeat(64)});
const mutate=()=>webMutation(path,'PATCH','test-key',patch,'"sl-019c181a-0000-7000-8000-000000000077-v1"');

test('the shared limit measures encoded JSON bytes, not input character count',()=>{
  const prefix={description:'日'.repeat(4000),title:'"\\\n'};
  const missing=16_384-Buffer.byteLength(JSON.stringify(prefix));
  const exact={...prefix,description:prefix.description+'x'.repeat(missing)};
  assert.equal(Buffer.byteLength(JSON.stringify(exact)),16_384);
  assert.equal(fitsMutationBody(exact),true);
  assert.equal(fitsMutationBody({...exact,description:exact.description+'日'}),false);
});

test('proof status never sends the mutation; proof failure or timeout gets the not-sent error only before the write',async t=>{
  const calls=[];
  let proof;
  const fetch=t.mock.method(globalThis,'fetch',async(path,options)=>{
    calls.push([path,options.method]);
    if(path===csrf) return proof();
    throw new Error('Unexpected write');
  });
  for(const status of [401,403,503]){
    calls.length=0;
    proof=()=>Response.json({}, {status});
    const result=await mutate();
    assert.equal(result.sent,false);
    assert.equal(result.response.status,status);
    assert.deepEqual(calls,[[csrf,undefined]]);
  }
  for(const fail of [
    ()=>{throw new DOMException('Timeout','TimeoutError');},
    ()=>Response.json(null),
    ()=>Response.json({token:'invalid'}),
    ()=>new Response('{',{headers:{'content-type':'application/json'}}),
  ]){
    calls.length=0;
    proof=fail;
    await assert.rejects(mutate(),MutationNotSentError);
    assert.deepEqual(calls,[[csrf,undefined]]);
  }
  fetch.mock.restore();
});

test('timeout in the mutation itself is not mistaken for a failed proof',async t=>{
  const calls=[];
  const failure=new DOMException('Timeout','TimeoutError');
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    calls.push([path,options.method]);
    if(path===csrf)return validProof();
    throw failure;
  });
  await assert.rejects(mutate(),error=>error===failure && !(error instanceof MutationNotSentError));
  assert.deepEqual(calls,[[csrf,undefined],[path,'PATCH']]);
});
