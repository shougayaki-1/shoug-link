import {test} from 'node:test';
import assert from 'node:assert/strict';
import {changeAlias,loadAliases} from '../src/features/links/aliases/requests.ts';
import {webMutation} from '../src/features/links/quick-create/internal.ts';

const id='00000000-0000-7000-8000-000000000001';
const other='00000000-0000-7000-8000-000000000002';
const domain={id,hostname:'short.test',isDefault:true};
const alias={id:other,domainId:id,shortUrl:'https://short.test/qr',slug:'qr',
  enabled:true,createdAt:'2026-01-01T00:00:00.000Z',deletedAt:null};
const tag=revision=>'"sl-'+id+'-v'+revision+'"';
const path='/internal/api/links/'+id+'/aliases';
const signal=()=>AbortSignal.timeout(2000);

test('alias writes require the correct fixed path and method before requesting CSRF',async t=>{
  const blocked=t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected request');});
  for (const [route,method] of [[path,'DELETE'],[path,'PATCH'],[path+'/'+other,'POST'],
      [path+'?force=true','POST'],[path+'/'+other+'/restore','POST'],['https://admin.test'+path,'POST']]) {
    await assert.rejects(webMutation(route,method,'key'),/Invalid route/);
  }
  assert.equal(blocked.mock.callCount(),0);
});

test('load all verified domain pages and reject an incomplete or mismatched alias list',async t=>{
  const page={linkId:id,revision:1,items:[alias],nextCursor:null};
  const next={id:other,hostname:'second.test',isDefault:false};
  let data=page;
  let etag=tag(1);
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.mode,'same-origin');
    assert.equal(options.cache,'no-store');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers['X-Shoug-Web'],'1');
    if (url==='/internal/api/domains?limit=200') return Response.json({items:[domain],nextCursor:'domains.'+id});
    if (url==='/internal/api/domains?limit=200&cursor=domains.'+id) return Response.json({items:[next],nextCursor:null});
    assert.equal(url,path+'?limit=200');
    return Response.json(data,{headers:{ETag:etag}});
  });
  assert.deepEqual(await loadAliases(id,signal()),{domains:[domain,next],aliases:[alias],revision:1,etag:tag(1)});
  for (const broken of [{...page,linkId:other},{...page,items:[alias,alias]},{...page,nextCursor:'aliases.'+id+'.'+other}]) {
    data=broken;
    await assert.rejects(loadAliases(id,signal()),{reason:'load'});
  }
  data=page;etag=tag(2);
  await assert.rejects(loadAliases(id,signal()),{reason:'load'});
});

test('creation cannot settle with the wrong revision, operation, host or key context',async t=>{
  const state={domains:[domain],aliases:[],revision:1,etag:tag(1)};
  const action={kind:'create',domain,slug:'qr'};
  const body={linkId:id,revision:2,alias};
  let result=body;
  t.mock.method(globalThis,'fetch',async (url,options)=>{
    if (url==='/internal/api/csrf') return Response.json({token:'1234567890.'+'a'.repeat(64)});
    assert.equal(url,path);
    assert.equal(options.method,'POST');
    assert.equal(options.headers['If-Match'],state.etag);
    assert.equal(options.headers['Idempotency-Key'],'retry');
    assert.deepEqual(JSON.parse(options.body),{domainId:id,slug:'qr'});
    return Response.json(result,{status:201,headers:{ETag:tag(2)}});
  });
  for (const wrong of [{...body,linkId:other},{...body,revision:3},
    {...body,alias:{...alias,enabled:false}},{...body,alias:{...alias,shortUrl:'https://second.test/qr'}}]) {
    result=wrong;
    await assert.rejects(changeAlias(id,state,action,'retry'),{reason:'unknown'});
    assert.deepEqual(state.aliases,[]);
  }
  result=body;
  assert.deepEqual(await changeAlias(id,state,action,'retry'),{...state,aliases:[alias],revision:2,etag:tag(2)});
});
