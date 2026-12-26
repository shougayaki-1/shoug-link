import test from 'node:test';
import assert from 'node:assert/strict';
import {createAdminClient,compareLinkVersions} from '@shoug-link/admin-sdk';
import {createInternalAdminApi,openapi} from '../dist/index.js';
import {setup,config,getKey,assertion,signed,hostname,primary,secondary} from './fixture.mjs';

const permissions=['links:create','links:read','links:update','links:delete','links:restore'];
const destinationUrl='https://destination.test/entry';
const unknown='00000000-0000-7000-8000-000000000003';
const write=(etag,key)=>({ifMatch:etag,idempotencyKey:key});
const list=rows=>rows.map(row=>row.tag_id);

function fixture(t,options={}) {
  const testApi=setup(t,{permissions,...options});
  const {db,app}=testApi;
  db.exec(`INSERT INTO folders VALUES ('${primary}',NULL,'Root','root',0,1,1),
    ('${secondary}','${primary}','Child','child',1,1,1);
    INSERT INTO tags VALUES ('${primary}','First','first',NULL,1),('${secondary}','Second','second',NULL,1)`);
  const api=createAdminClient({origin:config.origin,accessToken:async()=>'synthetic',transport(request){
    request.headers.set('cf-access-jwt-assertion',assertion);
    return app.request(request);
  }});
  const state=()=>['links','public_urls','link_versions','audit_logs','outbox_events','idempotency_keys','link_tags']
    .map(table=>db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
  const put=(id,body,headers={})=>app.request(hostname+'/links/'+id+'/tags',{
    method:'PUT',body:JSON.stringify(body),headers:{'cf-access-jwt-assertion':assertion,
      authorization:'Bearer synthetic','Content-Type':'application/json','Idempotency-Key':'replace',...headers}});
  return {...testApi,api,state,put};
}

test('classified create, atomic folder move/tag replacement and immutable replay through SDK',async t=>{
  const {api,db,state}=fixture(t);
  const input={destinationUrl,title:'Example',folderId:primary,tagIds:[secondary,primary]};
  const first=await api.createLink(input,'first');
  const {id}=first;
  assert.equal(first.folderId,primary);
  assert.deepEqual(first.tagIds,[primary,secondary]);
  assert.deepEqual(await api.getLink(id),first);
  assert.deepEqual(await api.createLink({...input,tagIds:[primary,secondary]},'first'),first);
  const createdAt=db.prepare('SELECT created_at FROM link_tags WHERE tag_id=?').get(secondary).created_at;
  const edit=await api.updateLink(id,{folderId:secondary,isFavorite:true,status:'paused'},write(first.etag,'move'));
  assert.deepEqual(edit.tagIds,[primary,secondary]);
  const tags=await api.replaceLinkTags(id,[secondary],write(edit.etag,'set'));
  assert.deepEqual(tags,{...edit,etag:'"sl-'+id+'-v3"',revision:3,tagIds:[secondary]});
  assert.deepEqual((await api.listLinks({folderId:secondary,tagIds:secondary})).items,[tags]);
  assert.equal(db.prepare('SELECT created_at FROM link_tags WHERE tag_id=?').get(secondary).created_at,createdAt);
  const clear=await api.updateLink(id,{folderId:null,tagIds:[]},write(tags.etag,'clear'));
  assert.deepEqual(clear.tagIds,[]);
  assert.equal(clear.folderId,null);
  const saved=state();
  assert.deepEqual(await api.replaceLinkTags(id,[secondary],write(edit.etag,'set')),tags);
  assert.deepEqual(state(),saved);
  const before=await api.getLinkVersion(id,3),after=await api.getLinkVersion(id,4);
  assert.deepEqual(compareLinkVersions(before,after),[
    {field:'folderId',before:secondary,after:null},
    {field:'tagIds',before:[secondary],after:[]},
  ]);
  const restored=await api.restoreLinkVersion(id,3,write(clear.etag,'restore'));
  assert.equal(restored.folderId,secondary);
  assert.deepEqual(restored.tagIds,[secondary]);
  assert.deepEqual(list(db.prepare('SELECT tag_id FROM link_tags').all()),[secondary]);
  const deleted=await api.deleteLink(id,write(restored.etag,'delete'));
  const live=await api.restoreLink(id,write(deleted.etag,'undo'));
  assert.deepEqual(live.tagIds,[secondary]);
  assert.equal(live.folderId,secondary);
  assert.equal(live.status,'paused');
  assert.deepEqual(state().map(rows=>rows.length),[1,1,7,7,7,7,1]);
  for(const row of db.prepare('SELECT response_json FROM idempotency_keys').all()){
    assert.equal('tagIds' in JSON.parse(row.response_json),false);
  }
});

test('restoring pre-classification snapshots preserves the current folder and tags',async t=>{
  const {api,db}=fixture(t);
  const first=await api.createLink({destinationUrl},'create');
  db.exec("UPDATE link_versions SET snapshot_json=json_remove(snapshot_json,'$.folderId','$.tagIds') WHERE version=1");
  const second=await api.updateLink(first.id,{title:'changed',folderId:primary,tagIds:[secondary]},write(first.etag,'edit'));
  const restored=await api.restoreLinkVersion(first.id,1,write(second.etag,'restore'));
  assert.equal(restored.folderId,primary);
  assert.deepEqual(restored.tagIds,[secondary]);
  assert.equal(restored.title,'');
  const old=await api.getLinkVersion(first.id,1);
  const fresh=await api.getLinkVersion(first.id,3);
  assert.deepEqual(compareLinkVersions(old,fresh),[]);
});

test('invalid classification, missing version, stale version, duplicate IDs and idempotency conflict have no effects',async t=>{
  const {api,put,post,patch,state}=fixture(t);
  const initial=state();
  for(const data of [{folderId:unknown},{tagIds:[unknown]}]) {
    assert.equal((await post({destinationUrl,...data})).status,422);
    assert.deepEqual(state(),initial);
  }
  const {id,etag}=await api.createLink({destinationUrl,tagIds:[primary]},'create');
  const before=state();
  const headers={'If-Match':etag};
  for(const input of [{folderId:unknown,tagIds:[]},{folderId:secondary,tagIds:[unknown]},{tagIds:null}]){
    assert.equal((await patch(id,input,headers)).status,422);
  }
  for(const data of [{},{tagIds:[],title:'no'},{tagIds:[primary,primary]},{tagIds:[primary,unknown]}]) {
    assert.equal((await put(id,data,headers)).status,422);
  }
  assert.equal((await put(id,{tagIds:[]})).status,428);
  assert.deepEqual(state(),before);
  assert.equal((await put(id,{tagIds:[primary,secondary]},headers)).status,200);
  const after=state();
  assert.equal((await put(id,{tagIds:[secondary,primary]},headers)).status,200);
  assert.equal((await put(id,{tagIds:[]},headers)).status,409);
  assert.equal((await put(id,{tagIds:[]},{...headers,'Idempotency-Key':'old'})).status,412);
  assert.deepEqual(state(),after);
  assert.equal(openapi.paths['/links/{id}/tags'].put.operationId,'replaceLinkTags');
});

test('revocation before CAS prevents tag or settings changes and readback',async t=>{
  let revoke=false;
  const {api,put,db,state}=fixture(t,{beforeBatch(database){
    if(revoke) database.exec("DELETE FROM principal_permissions WHERE permission='links:update'");
  }});
  const {id,etag}=await api.createLink({destinationUrl,tagIds:[primary]},'create');
  const before=state();
  revoke=true;
  const response=await put(id,{tagIds:[secondary]},{'If-Match':etag});
  assert.equal(response.status,403);
  assert.equal((await response.json()).code,'links_update_denied');
  assert.deepEqual(state(),before);
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await assert.rejects(api.createLink({destinationUrl,tagIds:[primary]},'create'),e=>e.failure.problem.status===403);
  assert.deepEqual(state(),before);
});

test('competing assignment edits allow one winner and a late failure rolls back the relation change',async t=>{
  const {db,api,state,patch}=fixture(t);
  const {id,etag}=await api.createLink({destinationUrl,tagIds:[primary]},'create');
  const edits=[primary,secondary].map((folderId,index)=>patch(id,{folderId,tagIds:[folderId]},
    {'If-Match':etag,'Idempotency-Key':'race'+index}));
  const results=await Promise.all(edits);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,412]);
  const winner=await api.getLink(id);
  assert.deepEqual(winner.tagIds,[winner.folderId]);
  const before=state();
  db.exec("CREATE TRIGGER reject_link_effect BEFORE INSERT ON idempotency_keys BEGIN SELECT RAISE(ABORT,'synthetic'); END");
  assert.equal((await patch(id,{folderId:null,tagIds:[]},{'If-Match':winner.etag})).status,500);
  assert.deepEqual(state(),before);
});

test('internal tags route enforces session-bound CSRF on PUT',async t=>{
  const {api,binding,state}=fixture(t);
  const first=await api.createLink({destinationUrl},'create');
  const web={...config,audience:'b'.repeat(64)};
  const jwt=await signed({audience:web.audience});
  const internal=createInternalAdminApi(web,binding,'a'.repeat(64),getKey);
  const base=config.origin+'/internal/api';
  const headers={'Sec-Fetch-Site':'same-origin','X-Shoug-Web':'1',Origin:web.origin,
    'Cf-Access-Jwt-Assertion':jwt,Cookie:'CF_Authorization='+jwt};
  const {token}=await (await internal.request(base+'/csrf',{headers})).json();
  const put=csrf=>internal.request(base+'/links/'+first.id+'/tags',{method:'PUT',
    headers:{...headers,'If-Match':first.etag,'Idempotency-Key':'tags','Content-Type':'application/json',
      'X-CSRF-Token':csrf},body:JSON.stringify({tagIds:[primary]})});
  const before=state();
  assert.equal((await put('')).status,403);
  assert.deepEqual(state(),before);
  const result=await put(token);
  assert.equal(result.status,200);
  assert.deepEqual((await result.json()).tagIds,[primary]);
});

test('a suppressed tag insert cannot commit a partial settings change',async t=>{
  const {api,db,patch,state}=fixture(t);
  const {id,etag}=await api.createLink({destinationUrl,folderId:primary,tagIds:[primary]},'create');
  const before=state();
  db.exec('CREATE TRIGGER suppress_tag BEFORE INSERT ON link_tags BEGIN SELECT RAISE(IGNORE); END');
  const result=await patch(id,{folderId:secondary,tagIds:[secondary]},{'If-Match':etag});
  assert.equal(result.status,500);
  assert.deepEqual(state(),before);
});

test('the bounded full tag set can be read and cleared without changing the folder or period',async t=>{
  const {api,db,state,put}=fixture(t);
  const tagIds=Array.from({length:51},(_,n)=>'00000000-0000-7000-8000-'+String(n+100).padStart(12,'0'));
  const add=db.prepare('INSERT INTO tags VALUES (?,?,?,NULL,1)');
  for(const id of tagIds) add.run(id,id,id);
  const first=await api.createLink({destinationUrl,folderId:primary,tagIds:tagIds.slice(0,50)},'create');
  const edited=await api.updateLink(first.id,{startsAt:'2027-01-01T00:00:00.000Z',expiresAt:'2028-01-01T00:00:00.000Z'},write(first.etag,'period'));
  assert.deepEqual(edited.tagIds,tagIds.slice(0,50));
  const before=state();
  assert.equal((await put(first.id,{tagIds},{'If-Match':edited.etag})).status,422);
  assert.deepEqual(state(),before);
  const cleared=await api.replaceLinkTags(first.id,[],write(edited.etag,'clear'));
  assert.deepEqual(cleared,{...edited,tagIds:[],revision:3,etag:'"sl-'+first.id+'-v3"'});
});
