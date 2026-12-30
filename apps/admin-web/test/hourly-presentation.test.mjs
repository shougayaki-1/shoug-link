import assert from 'node:assert/strict';
import test from 'node:test';
import {hourlyCoverage,hourlyNote} from '../src/features/analytics/hourly-presentation.ts';

const base={hour:'2026-12-29T00:00:00.000Z',status:'complete',sampled:false,clicks:0,botClicks:0};
test('recorded zero, missing observation and sampling kept distinct for hours',()=>{
  const sample={...base,sampled:true,clicks:9};
  const missing={...base,status:'missing',sampled:null,clicks:null,botClicks:null};
  const partial={...base,status:'partial'};
  const unknown={...base,sampled:null};
  assert.equal(hourlyNote(base),'集計済み');
  assert.equal(hourlyNote(sample),'集計済み・サンプリング');
  assert.equal(hourlyNote(missing),'欠測・未観測・サンプリング判定不明');
  assert.equal(hourlyNote(partial),'一部のみ');
  assert.equal(hourlyNote(unknown),'集計済み・サンプリング判定不明');
  assert.equal(hourlyNote({...missing,status:'unrecorded'}),'未集計・未観測・サンプリング判定不明');
  assert.deepEqual(hourlyCoverage([base,sample,missing,partial,unknown]),
    {observed:4,sampled:1,samplingUnknown:2,incomplete:2});
});
