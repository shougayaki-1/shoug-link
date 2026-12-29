import assert from 'node:assert/strict';
import test from 'node:test';
import { isPublicShortUrl } from '@shoug-link/admin-contract/links';
import { findPrimary, primarySearch } from '../src/features/links/list/primary-search.ts';
import { validSearch } from '../src/features/links/list/model.ts';

const target = 'https://short.test/ref-2';
const other = { shortUrl:'https://other-short.test/ref-2', status:'active' };
const match = { shortUrl:target, status:'paused' };

test('only public primary addresses can exceed the free text limit or trigger the extra lookup', () => {
  const max = 'https://'+[63,63,63,56].map(n=>'a'.repeat(n)).join('.')+'.test/'+'a-b_'.repeat(16);
  assert.equal(max.length,326);
  assert.ok(validSearch(max));
  assert.ok(validSearch(max.toUpperCase()));
  assert.deepEqual(primarySearch(max.toUpperCase()),primarySearch(max));
  assert.equal(primarySearch(max).textAllowed,false);
  assert.equal(primarySearch(target).textAllowed,true);
  assert.ok(validSearch('あ'.repeat(256)));
  assert.ok(!validSearch('あ'.repeat(257)));
  for (const value of [max+'b', max+' ', max.slice(0,-2)+'?', 'a'.repeat(256)+'\n']) {
    assert.ok(!validSearch(value));
  }
  for (const value of ['ref-2', 'https://destination.test/x/y', target+'/', target+'?secret=value',
    target+'#note', target+'?', target+'#', 'https://short.test/Key', 'https://Key.test/ref-2',
    'https://short.test/%52ef-2', 'https://user@short.test/ref-2',
    'http://short.test/ref-2', 'https://short.test:443/ref-2', 'https://short.test/a/../ref-2']) {
    assert.equal(primarySearch(value),undefined);
  }
});

test('only the pasted ASCII address is folded, never the response or a normal search',async () => {
  const q = 'HtTPs://ShOrT.TEST/Ref-2';
  assert.deepEqual(primarySearch(q),{shortUrl:target,slug:'ref-2',textAllowed:true});
  assert.equal(isPublicShortUrl({shortUrl:q,slug:'ref-2'}),false);
  assert.equal(isPublicShortUrl({shortUrl:target.replace('ref-2','Ref-2'),slug:'Ref-2'}),false);
  const filters = {q};
  const page = await findPrimary(async query=>{
    assert.deepEqual(query,{q:'ref-2',limit:200});
    return {items:[other,match],nextCursor:null};
  },filters,new AbortController().signal);
  assert.deepEqual(page.items,[match]);
  assert.equal(filters.q,q);
});

test('candidate pages keep all filters and never double as ordinary export pages',async () => {
  const filters = {q:target, favorite:'true', status:'paused', folderId:'folder', tagIds:'tags', sort:'oldest'};
  const reads = [];
  const read = async query=>{
    reads.push(query);
    return reads.length===3 ? {items:[other,match],nextCursor:'unused'} :
      {items:[other],nextCursor:'cursor'+reads.length};
  };
  const {signal} = new AbortController();
  const first = await findPrimary(read,filters,signal);
  assert.deepEqual(first,{items:[],nextCursor:null,searchAfter:{
    cursor:'cursor2',checked:2,visited:new Set(['cursor1','cursor2']),
  }});
  assert.deepEqual(await findPrimary(read,filters,signal,first.searchAfter),{items:[match],nextCursor:null});
  const expected = {...filters,q:'ref-2',limit:200};
  assert.deepEqual(reads,[expected,{...expected,cursor:'cursor1'},{...expected,cursor:'cursor2'}]);
});

test('a continuation cannot circle back to a page from a previous click or consume its retry cursor',async()=>{
  const {signal}=new AbortController();
  const pages = ['first','second','third','first'];
  const read=async()=>({items:[other],nextCursor:pages.shift()});
  const first=await findPrimary(read,{q:target},signal);
  await assert.rejects(findPrimary(read,{q:target},signal,first.searchAfter),/Invalid search cursor/);
  assert.deepEqual([...first.searchAfter.visited],['first','second']);
  const retry=async query=>query.cursor==='second'
    ? {items:[other],nextCursor:'third'} : {items:[match],nextCursor:null};
  assert.deepEqual(await findPrimary(retry,{q:target},signal,first.searchAfter),{items:[match],nextCursor:null});
});

test('incomplete, ambiguous, aborted or wrong-scope reads do not become an empty search',async () => {
  const controller = new AbortController();
  const run = read=>findPrimary(read,{q:target},controller.signal);
  for (const page of [{items:[match,match],nextCursor:null},
    {items:[{...match,status:'deleted'}],nextCursor:null},{items:[],nextCursor:'cursor'},
    {items:[other],nextCursor:'repeating'}]) await assert.rejects(run(async()=>page));
  await assert.rejects(run(async()=>{ throw Object.assign(Error(),{status:403}); }),{status:403});
  let calls = 0;
  await assert.rejects(run(async()=>{
    calls++;
    controller.abort();
    return {items:[other],nextCursor:'cursor'};
  }), {name:'AbortError'});
  assert.equal(calls,1);
});
