import test from 'node:test';
import assert from 'node:assert/strict';
import { incrementRedirect,readAnalytics } from '../dist/index.js';
import { fixture } from './fixture.mjs';

test('UTC cap crossing a JST date marks both dates, not a fake zero, then recording resumes at reset',async t=>{
  const {db,sql}=fixture(t);
  const id='00000000-0000-7000-8000-000000000001';
  const hit=async when=>incrementRedirect(db,{timestampMs:Date.parse(when),sampleInterval:1,indexes:[id],
    blobs:[id,id,'unknown','unknown','unknown','unknown','unknown','other','unknown','unknown','unknown','1'],
    doubles:[1,0,302,1]});
  await hit('2025-05-01T14:00:00Z'); // May 1, 23:00 in Japan
  sql.exec('UPDATE analytics_direct_budget SET accepted=999');
  await hit('2025-05-01T14:00:01Z');
  await hit('2025-05-01T16:00:00Z'); // May 2 in Japan; UTC quota still exhausted
  const read=()=>readAnalytics(db,{from:'2025-05-01',through:'2025-05-03'});
  let days=(await read()).daily;
  assert.deepEqual(days.map(d=>[d.directCapReached,d.clicks]),[[true,2],[true,null],[undefined,null]]);
  assert.equal(days[1].status,'unrecorded');
  await hit('2025-05-02T00:00:00Z');
  days=(await read()).daily;
  assert.deepEqual(days.map(d=>[d.directCapReached,d.clicks]),[[true,2],[true,1],[undefined,null]]);
});
