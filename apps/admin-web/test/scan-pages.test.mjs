import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readMatchingLinks, serializePageExport } from '../src/features/links/list/page-export.ts';
import { ScanError, scanPages } from '../src/features/links/list/scan-pages.ts';

const row = n => {
  const id = '019c181a-0000-7000-8000-' + String(n).padStart(12,'0');
  return {
    id, etag:'"sl-' + id + '-v2"', revision:2, status:'paused', isFavorite:true,
    title:'資料' + n, description:null, destinationUrl:'https://target.test/' + n + '?q=test#part',
    shortUrl:'https://short.test/s' + n, tagIds:['a','b'], folderId:'archive', extra:'internal',
  };
};
const signal = () => new AbortController().signal;
const filters = { status:'paused', favorite:'true', q:'資料', sort:'updated', folderId:'archive', tagIds:'b,a' };

test('an explicit full export starts from the first page with every filter and only retains the export fields',async()=>{
  const requests = [], counts = [];
  const used = signal();
  const list = async (query,token) => {
    requests.push(query);
    assert.equal(token,used);
    return query.cursor ? {items:[row(2)],nextCursor:null} : {items:[row(1)],nextCursor:'second'};
  };
  const rows = await readMatchingLinks(list,{...filters,cursor:'old',limit:1},used,n=>counts.push(n));
  assert.deepEqual(requests,[{...filters,limit:200},{...filters,limit:200,cursor:'second'}]);
  assert.deepEqual(counts,[1,2]);
  assert.equal(rows[1].destinationUrl,row(2).destinationUrl);
  assert.doesNotMatch(JSON.stringify(rows),/internal|archive|etag|tagIds|019c181a/);
  const file = serializePageExport(rows,'json','matching');
  assert.equal(file.filename,'shoug-link-matching.json');
  assert.equal(JSON.parse(file.text).scope,'matching');
  assert.deepEqual(JSON.parse(file.text).items,rows);
  assert.equal(serializePageExport(rows,'csv','matching').filename,'shoug-link-matching.csv');
});

test('overlapping pages, changed criteria, wrong revisions and repeated cursors never produce an export',async()=>{
  for (const patch of [
    {status:'deleted'}, {isFavorite:false}, {folderId:null}, {tagIds:['b']},
    {etag:row(1).etag}, {shortUrl:row(1).shortUrl}, {id:row(1).id,etag:row(1).etag},
  ]) {
    const list = async ({cursor}) => cursor
      ? {items:[{...row(2),...patch}],nextCursor:null} : {items:[row(1)],nextCursor:'more'};
    await assert.rejects(readMatchingLinks(list,filters,signal(),()=>{}),ScanError);
  }
  for (const nextCursor of ['', 'x'.repeat(141), 'page2']) {
    let n = 0;
    const list = async () => ({items:[row(++n)],nextCursor:n===1?'page2':n===2?'page3':nextCursor});
    await assert.rejects(readMatchingLinks(list,filters,signal(),()=>{}),ScanError);
    assert.equal(n,3);
  }
  const empty = async () => ({items:[],nextCursor:'next'});
  await assert.rejects(readMatchingLinks(empty,filters,signal(),()=>{}),ScanError);
});

test('logout, cancellation after an ignored signal and late network failure never return a partial file',async()=>{
  for (const status of [401,403,429,503]) {
    const list = async ({cursor}) => {
      if (cursor) throw Object.assign(new Error(),{status});
      return {items:[row(1)],nextCursor:'next'};
    };
    await assert.rejects(readMatchingLinks(list,filters,signal(),()=>{}),{status});
  }
  const controller = new AbortController();
  const list = async () => {
    controller.abort();
    return {items:[row(1)],nextCursor:null};
  };
  await assert.rejects(scanPages(list,filters,controller.signal,()=>assert.fail('unexpected progress')),{name:'AbortError'});
});

test('ten thousand links fit the scan budget and an extra page or excess bytes fail before saving',async()=>{
  for (const overflow of [false,true]) {
    let calls = 0;
    const list = async () => {
      const items = Array.from({length:200},(_,n)=>row(calls*200+n));
      calls++;
      return {items,nextCursor:calls===50 && !overflow ? null : 'page'+calls};
    };
    const result = readMatchingLinks(list,filters,signal(),()=>{});
    if (overflow) await assert.rejects(result,/10,000件/);
    else assert.equal((await result).length,10_000);
    assert.equal(calls,50);
  }
  let n = 0;
  const description = '記'.repeat(4096);
  const heavy = async () => ({
    items:Array.from({length:200},()=>({...row(++n),description})),nextCursor:'next'+n,
  });
  await assert.rejects(readMatchingLinks(heavy,filters,signal(),()=>{}),/16 MiB/);
  assert.ok(n < 10_000);
});
