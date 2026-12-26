import assert from 'node:assert/strict';
import test from 'node:test';
import {japanDate,invalidPeriod,readFilters,preceding,query,series,summarize} from '../src/features/analytics/model.ts';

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

test('rollups preserve unknown totals and quality, weeks start Monday and use only displayed dates',()=>{
  const day=(date,clicks,status='complete',sampled=false)=>({date,clicks,botClicks:clicks===null?null:0,
    status,sampled,uniqueEstimate:null});
  const rows=[day('2024-03-31',0),day('2024-04-01',null,'missing',null),day('2024-04-02',3,'partial',true)];
  assert.equal(summarize(rows.slice(0,2)).clicks,null);
  assert.equal(summarize(rows.slice(0,1)).clicks,0);
  assert.deepEqual(summarize(rows),{clicks:3,botClicks:null,sampled:1,incomplete:2});
  const weekly=series(rows,'week');
  assert.deepEqual(weekly.map(r=>r.label),['2024-03-31','2024-04-01 〜 2024-04-02']);
  assert.match(weekly[1].quality,/サンプリング/);
  assert.deepEqual(series(rows,'month').map(r=>r.clicks),[0,3]);
  assert.deepEqual(series(rows,'year').map(r=>r.clicks),[3]);
});
