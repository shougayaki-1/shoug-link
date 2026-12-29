import { test } from 'node:test';
import assert from 'node:assert/strict';
import { internalList } from '../src/features/links/internal-list.ts';
import { readLinkReceipt } from '../src/features/links/link-receipt.ts';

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

test('trash and restore preserve visible settings, while a historical version can change them',async()=>{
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
  assert.equal((await readLinkReceipt(original,receipt({title:'旧版'}),{kind:'version'})).title,'旧版');
});
