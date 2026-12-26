import assert from 'node:assert/strict';
import test from 'node:test';
import { createAdminClient } from '@shoug-link/admin-sdk';
import { openapi } from '../dist/index.js';
import { assertion, config, hostname, primary, secondary, setup } from './fixture.mjs';

const permissions=['links:read','links:create','folders:create','tags:create','folders:update','tags:update',
  'tags:delete','folders:delete'];
const options=(item,idempotencyKey)=>({ifMatch:item.etag,idempotencyKey});
const status=(code,problem)=>e=>e.failure?.problem?.status===code && (!problem||e.failure.problem.code===problem);

function fixture(t,overrides={}) {
  const testApi=setup(t,{permissions,...overrides});
  const {db,app}=testApi;
  db.exec(`INSERT INTO folders VALUES ('${primary}',NULL,'Root','root',0,1,1),
    ('${secondary}','${primary}','Child','child',0,1,1);
    INSERT INTO tags VALUES ('${primary}','First','first',NULL,1),('${secondary}','Second','second',NULL,1)`);
  const api=createAdminClient({origin:config.origin,accessToken:async()=>'synthetic',transport(request) {
    request.headers.set('cf-access-jwt-assertion',assertion);
    return app.fetch(request);
  }});
  const counts=()=>['audit_logs','outbox_events','idempotency_keys'].map(table=>
    db.prepare('SELECT count(*) n FROM '+table).get().n);
  return {...testApi,api,counts};
}

test('folder edits reject cycles, missing parents and normalized duplicates, including at the root',async t=>{
  const {api,counts}=fixture(t);
  const root=await api.getFolder(primary);
  const child=await api.getFolder(secondary);
  const rejected=(patch,key)=>api.updateFolder(secondary,patch,options(child,key));
  await assert.rejects(api.updateFolder(primary,{parentId:secondary},options(root,'cycle')),status(422));
  await assert.rejects(rejected({parentId:'00000000-0000-7000-8000-000000000003'},'bad'),status(422));
  await assert.rejects(rejected({parentId:null,name:'ＲＯＯＴ'},'name'),status(409,'classification_name_taken'));
  await assert.rejects(api.deleteFolder(primary,options(root,'in-use')),status(409,'classification_in_use'));
  assert.deepEqual(counts(),[0,0,0]);
  const change=()=>api.updateFolder(secondary,{name:'  子  ',parentId:null},options(child,'move'));
  const [left,right]=await Promise.all([change(),change()]);
  assert.deepEqual(left,{id:secondary});
  assert.deepEqual(left,right);
  const moved=await api.getFolder(secondary);
  assert.notEqual(moved.etag,child.etag);
  assert.equal(moved.name,'子');
  assert.equal(moved.parentId,null);
  await assert.rejects(rejected({name:'other'},'move'),status(409,'idempotency_conflict'));
  await assert.rejects(rejected({name:'other'},'new'),status(412));
  assert.deepEqual(counts(),[1,1,1]);
  await api.deleteFolder(primary,options(root,'unused'));
  await assert.rejects(api.getFolder(primary),status(404));
  assert.deepEqual(await api.deleteFolder(primary,options(root,'unused')),{id:primary});
  assert.deepEqual(counts(),[2,2,2]);
});

test('tag settings preserve links and only permit removal of unused classifications',async t=>{
  const {api,db,counts}=fixture(t);
  const link=await api.createLink({destinationUrl:'https://article.test/',folderId:secondary,tagIds:[primary]},'link');
  const initial=await api.getTag(primary);
  const folder=await api.getFolder(secondary);
  await assert.rejects(api.deleteFolder(secondary,options(folder,'used-folder')),status(409,'classification_in_use'));
  await assert.rejects(api.deleteTag(primary,options(initial,'used-tag')),status(409,'classification_in_use'));
  await assert.rejects(api.updateTag(primary,{name:' SeCond '},options(initial,'dupe')),status(409));
  await assert.rejects(api.updateTag(primary,{color:null},options(initial,'same')),status(422));
  assert.deepEqual(counts(),[1,1,1]);
  const rename=()=>api.updateTag(primary,{name:'  非公開の分類  ',color:'#ffeeaa'},options(initial,'edit'));
  await rename();
  const updated=await api.getTag(primary);
  assert.equal(updated.name,'非公開の分類');
  assert.equal(updated.color,'#FFEEAA');
  await api.updateTag(primary,{color:null},options(updated,'clear'));
  assert.deepEqual(await rename(),{id:primary});
  assert.equal((await api.getTag(primary)).color,null);
  const row=await api.getLink(link.id);
  assert.deepEqual(row.tagIds,[primary]);
  assert.equal(row.folderId,secondary);
  assert.equal(row.revision,link.revision);
  const other=await api.getTag(secondary);
  const remove=()=>api.deleteTag(secondary,options(other,'delete'));
  await Promise.all([remove(),remove()]);
  assert.deepEqual(counts(),[4,4,4]);
  for (const [table,column] of [['outbox_events','payload_json'],['idempotency_keys','response_json']]) {
    assert.ok(!JSON.stringify(db.prepare('SELECT '+column+' FROM '+table).all()).includes('非公開の分類'));
  }
});

test('two distinct writes against the same tag cannot both commit',async t=>{
  const {api,counts}=fixture(t);
  const tag=await api.getTag(primary);
  const results=await Promise.allSettled(['A','B'].map(name=>api.updateTag(primary,{name},options(tag,name))));
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(results.find(x=>x.status==='rejected').reason.failure.problem.status,412);
  assert.deepEqual(counts(),[1,1,1]);
});

test('change between read and D1 batch refuses the write and does not remove expired keys',async t=>{
  const {api,db,counts}=fixture(t,{beforeBatch(database) {
    database.prepare("UPDATE tags SET color='#000000' WHERE id=?").run(primary);
  }});
  db.prepare("INSERT INTO idempotency_keys(principal_id,operation,key,request_hash,response_json,expires_at) VALUES('synthetic-principal','admin-v1-tag-update','edit','old','{}',0)").run();
  const tag=await api.getTag(primary);
  await assert.rejects(api.updateTag(primary,{name:'lost'},options(tag,'edit')),status(412));
  assert.equal((await api.getTag(primary)).name,'First');
  assert.deepEqual(counts(),[0,0,1]);
  assert.equal(db.prepare('SELECT request_hash FROM idempotency_keys').get().request_hash,'old');
});

test('live classification permissions apply at admission, mutation and replay',async t=>{
  let revoke=false;
  const {api,db,counts}=fixture(t,{beforeBatch(database) {
    if (revoke) database.exec("DELETE FROM principal_permissions WHERE permission='tags:update'");
  }});
  const tag=await api.getTag(primary);
  const edit=()=>api.updateTag(primary,{name:'allowed'},options(tag,'valid'));
  await edit();
  revoke=true;
  const next=await api.getTag(primary);
  await assert.rejects(api.updateTag(primary,{name:'denied'},options(next,'denied')),status(403));
  await assert.rejects(edit(),status(403));
  assert.equal((await api.getTag(primary)).name,'allowed');
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await assert.rejects(api.getFolder(primary),status(403));
  await assert.rejects(api.deleteTag(primary,options(next,'denied')),status(403));
  assert.deepEqual(counts(),[1,1,1]);
});

test('mid-batch failure rolls back catalog write, audit and outbox',async t=>{
  const {api,db,counts}=fixture(t);
  db.exec("CREATE TRIGGER stop BEFORE INSERT ON idempotency_keys BEGIN SELECT RAISE(ABORT,'synthetic'); END");
  const tag=await api.getTag(primary);
  await assert.rejects(api.deleteTag(primary,options(tag,'delete')),status(500));
  assert.deepEqual(await api.getTag(primary),tag);
  assert.deepEqual(counts(),[0,0,0]);
});

test('catalog contract rejects weak, missing and cross-resource preconditions, delete bodies and extra fields',async t=>{
  const {app,api,counts}=fixture(t);
  const folder=await api.getFolder(primary);
  const tag=await api.getTag(primary);
  const request=(method,body,etag)=>app.request(hostname+'/tags/'+primary,{method,headers:{
    authorization:'Bearer synthetic','cf-access-jwt-assertion':assertion,'content-type':'application/json',
    'Idempotency-Key':'edit',...(etag?{'If-Match':etag}:{}),
  },body:JSON.stringify(body)});
  for (const [etag,expected] of [[undefined,428],['*',412],['W/'+tag.etag,412],[folder.etag,412]]) {
    assert.equal((await request('PATCH',{name:'x'},etag)).status,expected);
  }
  for (const patch of [{},{name:'ok',parentId:null},{color:'#aaa'}]) {
    assert.equal((await request('PATCH',patch,tag.etag)).status,422);
  }
  assert.equal((await request('DELETE',{},tag.etag)).status,400);
  assert.equal(openapi.paths['/folders/{id}'].patch.operationId,'updateFolder');
  assert.equal(openapi.paths['/tags/{id}'].delete.operationId,'deleteTag');
  assert.deepEqual(counts(),[0,0,0]);
});
