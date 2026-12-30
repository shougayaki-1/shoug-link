import assert from 'node:assert/strict';
import test from 'node:test';
import {japanDate,invalidPeriod,readFilters,preceding,query,series,summarize,pairedSeries,periodBreakdown,
  loadAnalytics,loadShortUrl,searchLinks} from '../src/features/analytics/model.ts';

test('Japan date boundaries, leap year comparison, retention and URL filters',()=>{
  const midnight=Date.parse('2024-02-29T15:00:00Z');
  assert.equal(japanDate(0,midnight-1),'2024-02-29');
  assert.equal(japanDate(0,midnight),'2024-03-01');
  const filters=readFilters('?from=2024-03-01&through=2024-03-03&dimension=country&compare=true&token=secret');
  assert.deepEqual(preceding(filters),{
    from:'2024-02-27',through:'2024-02-29',dimension:'country',compare:false,hourly:false,
  });
  assert.equal(invalidPeriod(filters),'');
  assert.match(invalidPeriod({...filters,hourly:true}),/90/);
  assert.match(invalidPeriod({...filters,from:'2024-02-30'}),/日付/);
  assert.match(invalidPeriod({...filters,from:'2023-01-01'}),/366/);
  assert.doesNotMatch(query(filters),/token|secret/);
  assert.deepEqual(readFilters(query(filters)),filters);
});

test('a zero recorded during partial coverage survives, but never fills an unobserved day',()=>{
  const recorded={date:'2026-01-07',status:'partial',sampled:false,clicks:7,botClicks:0,uniqueEstimate:null};
  const empty={...recorded,date:'2026-01-08',status:'complete',clicks:0};
  const absent={...empty,clicks:null,botClicks:null,sampled:true};
  assert.deepEqual(summarize([recorded,empty]),{clicks:7,botClicks:0,sampled:0,incomplete:1});
  assert.equal(series([recorded],'day')[0].botClicks,0);
  assert.equal(series([recorded,empty],'week')[0].botClicks,0);
  for (const status of ['complete','partial','missing','unrecorded']) {
    const partial=summarize([recorded,{...absent,status}]);
    assert.equal(partial.clicks,7);
    assert.equal(partial.botClicks,null);
  }
});

test('rollups preserve unknown totals and quality, weeks start Monday and use only displayed dates',()=>{
  const day=(date,clicks,status='complete',sampled=false)=>({date,clicks,botClicks:clicks===null?null:0,
    status,sampled,uniqueEstimate:null});
  const rows=[day('2024-03-31',0),day('2024-04-01',null,'missing',null),day('2024-04-02',3,'partial',true)];
  assert.equal(summarize(rows.slice(0,2)).clicks,null);
  assert.equal(summarize(rows.slice(0,1)).clicks,0);
  assert.equal(summarize([rows[0]]).sampled,0);
  assert.equal(summarize([rows[1]]).sampled,null);
  assert.deepEqual(summarize(rows),{clicks:3,botClicks:null,sampled:1,incomplete:2});
  const weekly=series(rows,'week');
  assert.deepEqual(weekly.map(r=>r.label),['2024-03-31','2024-04-01 〜 2024-04-02']);
  assert.match(weekly[1].quality,/サンプリング/);
  assert.deepEqual(series(rows,'month').map(r=>r.clicks),[0,3]);
  assert.deepEqual(series(rows,'year').map(r=>r.clicks),[3]);
});

test('prior-period groups follow current elapsed-day spans across month and ISO-week boundaries',()=>{
  const days=(start,values)=>values.map((n,i)=>({
    date:new Date(Date.parse(start)+i*86400000).toISOString().slice(0,10),
    status:n===null?'missing':'complete',clicks:n,botClicks:n===null?null:0,sampled:false,uniqueEstimate:null,
  }));
  // May 31 is a Sunday. Independently grouping the preceding five days
  // into weeks or months would produce one row, versus two in the current period.
  const current=days('2026-05-31',[0,1,2,3,4]);
  const prior=days('2026-05-26',[null,4,3,2,1]);
  for (const group of ['month','week']) {
    const rows=pairedSeries(current,prior,group);
    assert.deepEqual(rows.map(r=>[r.start,r.end,r.current.clicks,r.previous.clicks,r.previous.observed]),[
      [1,1,0,null,0],[2,5,10,10,4],
    ]);
    assert.equal(rows[1].current.label,'2026-06-01 〜 2026-06-04');
    assert.equal(rows[1].previous.label,'2026-05-27 〜 2026-05-30');
  }
  assert.equal(pairedSeries(current,prior,'day').length,5);
  const year=pairedSeries(current,prior,'year')[0];
  assert.equal(year.previous.days,5);
  assert.equal(year.previous.observed,4);
  assert.match(year.previous.quality,/未完了 1日/);
  assert.deepEqual(pairedSeries(current,prior.slice(1),'day'),[]);
});

test('period dimensions align by key without turning missing top entries into zero',()=>{
  const now=[{value:'desktop',clicks:12},{value:'mobile',clicks:0}];
  const prior=[{value:'tablet',clicks:0},{value:'desktop',clicks:8}];
  assert.deepEqual(periodBreakdown(now,prior),[
    {value:'desktop',current:12,previous:8},{value:'mobile',current:0,previous:null},
    {value:'tablet',current:null,previous:0},
  ]);
  assert.deepEqual(periodBreakdown([],[]),[]);
});

test('a repeated category cannot overwrite a previous row in a two-link comparison',async t=>{
  const filters=readFilters('?from=2026-01-07&through=2026-01-07&dimension=device');
  const day={date:filters.from,status:'complete',sampled:false,clicks:3,botClicks:0,uniqueEstimate:null};
  const values=[{value:'mobile',clicks:1},{value:'mobile',clicks:2}];
  t.mock.method(globalThis,'fetch',async()=>Response.json({
    timeZone:'Asia/Tokyo',link:null,daily:[day],hourly:null,dimension:{name:'device',truncated:false,values},
  }));
  await assert.rejects(loadAnalytics(filters,undefined,AbortSignal.timeout(2000)),/Unexpected analytics/);
});

const id=n=>'019c181a-0000-7000-8000-'+String(n).padStart(12,'0');
const tag=n=>'"sl-'+id(n)+'-v1"';
const link=n=>({id:id(n),slug:'notes',revision:1,status:'active',createdAt:'2026-01-01T00:00:00.000Z',
  shortUrl:'https://event'+n+'.test/notes',destinationUrl:'https://private.test/secret'});
const row=n=>({...link(n),title:'資料 '+n,description:'private',etag:tag(n)});

test('analytics identities require the ID, slug, canonical URL and exact version',async t=>{
  let body=link(1), etag=tag(1);
  t.mock.method(globalThis,'fetch',async (path,options)=>{
    assert.equal(path,'/internal/api/links/'+id(1));
    assert.equal(options.cache,'no-store');
    assert.equal(options.mode,'same-origin');
    return Response.json(body,{headers:{ETag:etag}});
  });
  const load=()=>loadShortUrl({id:id(1),slug:'notes'},AbortSignal.timeout(2000));
  assert.equal(await load(),link(1).shortUrl);
  for (const change of [link(2),{slug:'other',shortUrl:'https://event1.test/other'},
    {shortUrl:'https://event1.test/notes?param=1'},{revision:2}]) {
    body={...link(1),...change};
    await assert.rejects(load());
  }
  body=link(1);
  etag=tag(2);
  await assert.rejects(load());
});

test('analytics search keeps public identifiers only and rejects mixed pages and cursor cycles',async t=>{
  let response;
  t.mock.method(globalThis,'fetch',async ()=>Response.json(response));
  const pages=[];
  async function load(items,nextCursor=null) {
    response={items,nextCursor};
    return searchLinks('資料',pages,AbortSignal.timeout(2000));
  }
  const first=await load([row(1)],'first');
  assert.deepEqual(first.items,[{id:id(1),shortUrl:link(1).shortUrl,title:'資料 1'}]);
  pages.push(first);
  const second=await load([{...row(2),title:link(2).destinationUrl}],'second');
  assert.equal(second.items[0].title,'');
  pages.push(second);
  await assert.rejects(load([row(3)],'first'));
  await assert.rejects(load([]));
  for (const invalid of [row(1),{...row(3),shortUrl:row(2).shortUrl},{...row(3),etag:tag(2)},
    {...row(3),status:'deleted'}]) await assert.rejects(load([invalid]));
});
