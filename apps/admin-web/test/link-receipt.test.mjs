import { test } from 'node:test';
import assert from 'node:assert/strict';
import { internalList } from '../src/features/links/internal-list.ts';
import { readLinkReceipt, InconsistentLinkReceipt, confirmLinkEdit } from '../src/features/links/link-receipt.ts';
import { restoreCommand } from '../src/features/links/history/restore.ts';

const id='00000000-0000-7000-8000-000000000001';
const second='00000000-0000-7000-8000-000000000002';
const item={
  id, slug:'example', shortUrl:'https://s.example.test/example', destinationUrl:'https://example.test/',
  title:'資料', description:null, revision:1, status:'active', createdAt:'2026-01-01T00:00:00.000Z',
  startsAt:null, expiresAt:null, folderId:null, tagIds:[second], isFavorite:false,
};
const etag=(id,revision)=>'"sl-'+id+'-v'+revision+'"';
const original={...item,etag:etag(id,1)};

test('the list never offers a newer write precondition, duplicate identity or incoherent page for selection',async t=>{
  let page={items:[original],nextCursor:null};
  t.mock.method(globalThis,'fetch',async()=>Response.json(page));
  assert.deepEqual(await internalList({}),page);
  assert.deepEqual(await internalList({tagIds:second}),page);
  const other={...original,id:second,etag:etag(second,1),slug:'other',shortUrl:'https://s.example.test/other'};
  for (const [items,filters={},nextCursor=null] of [
    [[{...original,etag:etag(id,3)}]],
    [[{...original,etag:etag(second,1)}]],
    [[original,{...other,id,etag:etag(id,1)}]],
    [[original,{...other,slug:item.slug,shortUrl:item.shortUrl}]],
    [[original,other],{limit:1}],
    [[original],{status:'deleted'}],
    [[original],{favorite:'true'}],
    [[original],{folderId:second}],
    [[original],{tagIds:second+','+id}],
    [[{...original,tagIds:undefined}],{tagIds:second}],
    [[{...original,status:'deleted'}]],
    [[],{},'unexpected'],
    [[original],{cursor:'page2'},'page2'],
  ]) {
    page={items,nextCursor};
    await assert.rejects(internalList(filters),/Invalid link page/);
  }
});

test('moving an item to and from trash preserves its visible settings',async()=>{
  const receipt=patch=>Response.json({...item,revision:2,...patch},{headers:{etag:etag(id,2)}});
  for (const kind of ['delete','restore']) {
    const before=kind==='delete' ? original : {...original,status:'deleted'};
    const status=kind==='delete' ? 'deleted' : 'paused';
    assert.equal((await readLinkReceipt(before,receipt({status}),{kind})).status,status);
    for (const change of [{destinationUrl:'https://other.test/'},{tagIds:[]},{title:'別資料'},
      {isFavorite:true},{folderId:second},{expiresAt:'2032-01-01T00:30:00.000Z'}]) {
      await assert.rejects(readLinkReceipt(before,receipt({status,...change}),{kind}));
    }
  }
});

test('version restore checks the chosen snapshot and preserves settings absent from an older schema', async()=>{
  const {title,description,destinationUrl,slug,status,startsAt,expiresAt,isFavorite} = item;
  const snapshot={title,description,destinationUrl,slug,status,startsAt,expiresAt,isFavorite,domainId:second};
  const current={linkId:id,version:2,snapshot};
  const previous={linkId:id,version:1,snapshot:{...snapshot,title:'旧版',status:'paused',
    startsAt:'2032-01-01T00:30:00.001Z',expiresAt:'2032-01-01T00:30:00.002Z'}};
  const intent = restoreCommand(previous,current,item.shortUrl);
  assert.ok(intent);
  const selected = {...item,title:'旧版',status:'paused',revision:3,
    startsAt:previous.snapshot.startsAt,expiresAt:previous.snapshot.expiresAt};
  const receipt=patch=>Response.json({...selected,...patch},{headers:{etag:etag(id,3)}});
  const latest={...original,revision:2,etag:etag(id,2)};
  assert.equal((await readLinkReceipt(latest,receipt({}),intent)).title,'旧版');
  for (const wrong of [
    {status:'active'}, {destinationUrl:'https://different.test/'}, {title:'別の版'}, {description:'別の説明'},
    {isFavorite:true}, {startsAt:null}, {expiresAt:'2032-01-01T00:30:00.003Z'}, {tagIds:[]}, {folderId:second},
  ]) await assert.rejects(readLinkReceipt(latest,receipt(wrong),intent));
  const withAssignment=restoreCommand({...previous,snapshot:{...previous.snapshot,tagIds:[],folderId:second}},current,item.shortUrl);
  assert.ok(withAssignment);
  await assert.rejects(readLinkReceipt(latest,receipt({}),withAssignment));
  assert.deepEqual((await readLinkReceipt(latest,receipt({tagIds:[],folderId:second}),withAssignment)).tagIds,[]);
  for (const invalid of [
    {domainId:id}, {slug:'another'}, {destinationUrl:'file:///missing'}, {status:'deleted'},
    {startsAt:undefined}, {expiresAt:undefined}, {expiresAt:previous.snapshot.startsAt}, {isFavorite:undefined},
  ]) assert.equal(restoreCommand({...previous,snapshot:{...previous.snapshot,...invalid}},current,item.shortUrl),undefined);
  assert.equal(restoreCommand(previous,current,'https://s.example.test/other'),undefined);
  assert.equal(restoreCommand(previous,{...current,linkId:second},item.shortUrl),undefined);
  assert.equal(restoreCommand(previous,previous,item.shortUrl),undefined);
});


test('a transport-weakened or missing ETag remains ambiguous, a contradictory receipt remains invalid',async()=>{
  const change = {kind:'edit',patch:{title:'改名'}};
  const changed = {...item,revision:2,title:'改名'};
  const receipt = (tag,patch={}) => Response.json({...changed,...patch}, {headers:tag==null?{}:{etag:tag}});
  assert.deepEqual(await readLinkReceipt(original,receipt(etag(id,2)),change),{...changed,etag:etag(id,2)});
  for(const tag of [null,'W/'+etag(id,2)]) {
    await assert.rejects(readLinkReceipt(original,receipt(tag),change),error=>!(error instanceof InconsistentLinkReceipt));
  }
  for(const [tag, body] of [
    [etag(id,1),{}], ['W/'+etag(second,2),{}], [null,{id:second}], [null,{revision:3}],
    [null,{title:'他の編集'}],[null,{folderId:second}],[null,{destinationUrl:'https://other.example.test/'}],
  ]) await assert.rejects(readLinkReceipt(original,receipt(tag,body),change),InconsistentLinkReceipt);
});

test('confirm an ambiguous PATCH only by a new authorized list read with exact settings, identity, revision and actual strong ETag',async t=>{
  const patch={title:'日本語の新しい名前'};
  const changed={...original,...patch,revision:2,etag:etag(id,2)};
  const requests=[];
  let page={items:[changed],nextCursor:null};
  let status=200;
  t.mock.method(globalThis,'fetch',async(path,options)=>{
    requests.push([path,options]);
    assert.equal(options.method??'GET','GET');
    assert.equal(options.cache,'no-store');
    assert.equal(options.credentials,'same-origin');
    assert.equal(options.headers['X-Shoug-Web'],'1');
    assert.equal(options.signal.aborted,false);
    const url=new URL(path,'https://admin.example.test');
    assert.equal(url.pathname,'/internal/api/links');
    assert.deepEqual(Object.fromEntries(url.searchParams),{q:'example',limit:'200'});
    return Response.json(page,{status});
  });
  assert.deepEqual(await confirmLinkEdit(original,patch),changed);
  assert.equal(requests.length,1);
  for(const items of [
    [], [original], [{...changed,revision:3,etag:etag(id,3)}],
    [{...changed,shortUrl:'https://s.example.test/other',slug:'other'}],
    [{...changed,id:second,etag:etag(second,2)}], [{...changed,etag:'W/'+etag(id,2)}],
    [{...changed,title:'他の名前'}], [{...changed,status:'paused'}], [{...changed,startsAt:'2027-01-01T00:00:00.000Z'}],
    [{...changed,expiresAt:undefined}], [{...changed,tagIds:[]}], [{...changed,folderId:second}],
    [{...changed,isFavorite:true}], [{...changed,description:'他の説明'}], [{...changed,destinationUrl:'https://other.example.test/'}],
    [changed,{...changed,id:second,etag:etag(second,2)}],
  ]) {
    page={items,nextCursor:null};
    await assert.rejects(confirmLinkEdit(original,patch));
  }
  page={items:[changed],nextCursor:null};
  for (const failure of [401,403,503]) {
    status=failure;
    await assert.rejects(confirmLinkEdit(original,patch));
  }
  const prior=requests.length;
  await assert.rejects(confirmLinkEdit({...original,isFavorite:undefined},patch));
  assert.equal(requests.length,prior,'missing original fields must not be assumed');
});
