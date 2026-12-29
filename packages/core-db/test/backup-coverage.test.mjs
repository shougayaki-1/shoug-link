import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { backupCoverage } from '../scripts/check-backup-coverage.mjs';

const checker = fileURLToPath(new URL('../scripts/check-backup-coverage.mjs', import.meta.url));
const day = 86400000;
const entry = time => ({
  capturedAt:new Date(time).toISOString(), pairVerified:true, keyVerified:true, externalVerified:true,
});
const history = last => Array.from({ length:370 }, (_, i) => entry(last - i * day));

test('the latest verified day anchors the UTC calendar until the 24-hour interval elapses', () => {
  const now = Date.parse('2024-03-01T01:00:00Z');
  const snapshots = history(now - day).reverse();
  const result = backupCoverage(snapshots, now);
  assert.equal(result.complete, true);
  assert.equal(result.throughUTC, '2024-02-29');
  assert.equal(result.latestVerifiedAt, '2024-02-29T01:00:00.000Z');
  assert.equal(result.nextDueAt, '2024-03-01T01:00:00.000Z');
  assert.equal(backupCoverage(snapshots, now + 1).within24h, false);
  assert.equal(backupCoverage(snapshots, now + 1).complete, false);
});

test('a newer unverified capture cannot extend the deadline or create a recovery point', () => {
  const now = Date.parse('2027-01-01T01:00:00.123Z');
  const pending = { ...entry(now), externalVerified:false };
  const latest = entry(now - 2*60*60*1000);
  const report = backupCoverage([pending, latest, entry(now - day)], now);
  assert.equal(report.latestVerifiedAt, '2026-12-31T23:00:00.123Z');
  assert.equal(report.nextDueAt, '2027-01-01T23:00:00.123Z');
  assert.equal(report.within24h, true);
  assert.equal(report.complete, false);
  const missing = backupCoverage([pending], now);
  assert.equal(missing.latestVerifiedAt, null);
  assert.equal(missing.nextDueAt, null);
  assert.equal(missing.within24h, false);
  const overdue = backupCoverage([entry(now - day - 1), pending], now);
  assert.equal(overdue.nextDueAt, '2027-01-01T01:00:00.122Z');
  assert.equal(overdue.within24h, false);
});

test('overlapping snapshots count once per day, Monday week and calendar month', () => {
  const now = Date.parse('2024-01-01T12:00:00Z');
  const points = [now, now - 1000, now - 2*day, now - 3*day, now - 21*day].map(entry);
  const result = backupCoverage(points, now);
  assert.equal(result.complete, false);
  assert.equal(result.within24h, true);
  assert.deepEqual(result.gaps.daily, ['2023-12-31','2023-12-28','2023-12-27','2023-12-26']);
  assert.deepEqual(result.gaps.weekly, ['2023-12-18']);
  assert.equal(result.gaps.monthly.length, 10);
  assert.equal(result.gaps.monthly[0], '2023-11');
  assert.equal(result.gaps.monthly.at(-1), '2023-02');
});

test('an incomplete pair, inaccessible key or missing external copy cannot cover a recovery point', () => {
  const now = Date.parse('2026-12-29T12:00:00Z');
  const points = history(now);
  points[0].externalVerified = false;
  points[1].keyVerified = false;
  points[2].pairVerified = false;
  const result = backupCoverage(points, now);
  assert.equal(result.complete, false);
  assert.equal(result.within24h, false);
  assert.deepEqual(result.unverified, {pair:1, key:1, external:1});
  assert.deepEqual(result.gaps.daily, ['2026-12-28','2026-12-27']);
});

test('a complete inventory can still show a past delay in its continuous history', () => {
  const now = Date.parse('2026-12-29T10:00:00.123Z');
  const records = history(now);
  records[1] = entry(now - day - 3600000);
  const allCapturesSince = records[3].capturedAt;
  // Keep older monthly/weekly samples outside the declared history.
  records.splice(9, 3);
  const baseline = backupCoverage(records, now);
  assert.equal(baseline.complete, true);
  assert.equal('review' in baseline, false);
  const { review, ...coverage } = backupCoverage({allCapturesSince, records:records.toReversed()}, now);
  assert.deepEqual(coverage, baseline);
  assert.deepEqual(review, {
    allCapturesSince, firstVerifiedAt:allCapturesSince, verifiedCount:4,
    initialInterval:{through:allCapturesSince, firstCaptureAt:allCapturesSince, unverifiedCaptures:0, elapsedMs:0, overdueMs:0},
    latestCapture:{capturedAt:records[0].capturedAt, unverified:[]},
    intervalsOver24h:[{from:records[1].capturedAt, through:records[0].capturedAt, overdueMs:3600000}],
  });
  const newer = backupCoverage({allCapturesSince:entry(now - day).capturedAt, records}, now);
  assert.equal(newer.review.verifiedCount, 1);
  assert.deepEqual(newer.review.intervalsOver24h, []);
});

test('a long lead-in is visible even when every retention period is covered', () => {
  const now = Date.parse('2026-12-29T10:00:00Z');
  const allCapturesSince = '2026-12-17T00:00:00Z';
  const records = [
    ...history(now).slice(0,7),
    entry(Date.UTC(2026,11,7)), entry(Date.UTC(2026,11,14)),
    ...Array.from({length:11}, (_, month)=>entry(Date.UTC(2026,month,1))),
  ];
  const result = backupCoverage({allCapturesSince,records},now);
  assert.equal(result.complete,true);
  assert.deepEqual(result.review.intervalsOver24h,[]);
  const through = '2026-12-23T10:00:00.000Z';
  assert.deepEqual(result.review.initialInterval,{
    through, firstCaptureAt:through, unverifiedCaptures:0, elapsedMs:154*3600000, overdueMs:130*3600000,
  });
  const earlier = {...entry(Date.UTC(2026,11,17,1)),pairVerified:false,externalVerified:false};
  const pending = backupCoverage({allCapturesSince, records:[
    {...entry(now-1),keyVerified:false}, ...records, earlier,
  ]},now);
  assert.equal(pending.complete,false);
  assert.deepEqual(pending.review.initialInterval,{
    ...result.review.initialInterval, firstCaptureAt:earlier.capturedAt, unverifiedCaptures:1,
  });
});

test('the initial interval ends at inspection if none of the recent captures are verified', () => {
  const now = Date.parse('2026-12-29T00:00:00Z');
  for (const elapsedMs of [0, day, day+1]) {
    const start=now-elapsedMs;
    const allCapturesSince=entry(start).capturedAt;
    for (const pending of [false,true]) {
      const records=[entry(start-1)];
      if (pending) records.push({...entry(now),keyVerified:false});
      const {review}=backupCoverage({allCapturesSince,records},now);
      assert.equal(review.firstVerifiedAt,null);
      assert.deepEqual(review.initialInterval,{
        through:entry(now).capturedAt, firstCaptureAt:pending?entry(now).capturedAt:null,
        unverifiedCaptures:pending?1:0, elapsedMs, overdueMs:Math.max(0,elapsedMs-day),
      });
    }
  }
});

test('only consecutive verified captures count, including one millisecond beyond the deadline', () => {
  const now = Date.parse('2026-12-29T10:00:00Z');
  const first = entry(now - 3*day - 2);
  const delayed = entry(now - 2*day - 1);
  const onTime = entry(now - day - 1);
  const between = { ...entry(now - 1000), pairVerified:false };
  const pending = { ...entry(now), pairVerified:false, keyVerified:false };
  const allCapturesSince = first.capturedAt;
  const records = [delayed, pending, first, onTime, between];
  const report = backupCoverage({allCapturesSince, records}, now);
  assert.deepEqual(report.review.latestCapture, {capturedAt:pending.capturedAt, unverified:['pair','key']});
  assert.equal(report.review.verifiedCount, 3);
  assert.equal(report.latestVerifiedAt, onTime.capturedAt);
  assert.equal(report.within24h, false);
  assert.equal(report.nextDueAt, entry(now - 1).capturedAt);
  assert.deepEqual(report.review.intervalsOver24h, [
    {from:first.capturedAt, through:delayed.capturedAt, overdueMs:1},
  ]);
  const finished = backupCoverage({allCapturesSince, records:[...records.slice(2), delayed, entry(now)]}, now);
  assert.deepEqual(finished.review.intervalsOver24h, [
    {from:first.capturedAt, through:delayed.capturedAt, overdueMs:1},
    {from:onTime.capturedAt, through:pending.capturedAt, overdueMs:1},
  ]);
  for (const sample of [[], [pending], [first]]) {
    const result = backupCoverage({allCapturesSince:'2026-12-29T09:00:00Z', records:sample}, now);
    assert.equal(result.review.verifiedCount, 0);
    assert.equal(result.review.firstVerifiedAt, null);
    assert.equal(result.review.latestCapture?.capturedAt, sample[0]?.capturedAt);
    if (!sample.length) assert.equal(result.review.latestCapture, null);
    assert.deepEqual(result.review.intervalsOver24h, []);
  }
});

test('the optional review accepts only a redacted inventory and a past UTC boundary', () => {
  const run = input => spawnSync(process.execPath, [checker], {input, encoding:'utf8'});
  const now = Date.now();
  const data = {allCapturesSince:entry(now - 2*day).capturedAt, records:history(now)};
  const passed = run(JSON.stringify(data));
  assert.equal(passed.status, 0);
  assert.equal(JSON.parse(passed.stdout).review.verifiedCount, 3);
  const partial = run(JSON.stringify({...data, records:[]}));
  assert.equal(partial.status, 1);
  assert.equal(JSON.parse(partial.stdout).review.latestCapture, null);
  const empty = {allCapturesSince:'2026-01-01T00:00:00Z', records:[]};
  for (const invalid of [
    {records:[]}, {allCapturesSince:empty.allCapturesSince}, {...empty, records:{}},
    {...empty, allCapturesSince:entry(now + day).capturedAt},
    {...empty, allCapturesSince:'2025-02-29T00:00:00Z'},
    {...empty, allCapturesSince:'private-marker'}, {...empty, location:'private-marker'},
    {...empty, records:[{...entry(now), other:'private-marker'}]},
    '{"allCapturesSince":"private-marker","allCaptures\\u0053ince":"2026-01-01T00:00:00Z","records":[]}',
  ]) {
    const result = run(typeof invalid === 'string' ? invalid : JSON.stringify(invalid));
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private-marker|allCapturesSince|capturedAt/);
  }
});

test('the offline command distinguishes gaps from malformed or private input without echoing it', () => {
  const run = input => spawnSync(process.execPath,[checker],{input:JSON.stringify(input), encoding:'utf8'});
  assert.equal(run(history(Date.now())).status, 0);
  const empty = run([]);
  assert.equal(empty.status, 1);
  assert.equal(JSON.parse(empty.stdout).gaps.monthly.length, 12);
  const item = entry(Date.parse('2024-01-01T00:00:00Z'));
  for (const invalid of [
    [item,{...item,capturedAt:'2024-01-01T00:00:00Z'}],
    [{...item,capturedAt:'2025-02-29T00:00:00.000Z'}],
    [entry(Date.now()+day)], [{...item,pairVerified:'true'}], [{...item,other:'private-marker'}],
  ]) {
    const result = run(invalid);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private-marker|capturedAt/);
  }
});

test('the inventory rejects duplicate verification flags, including escaped names', () => {
  const valid = JSON.stringify(history(Date.now()));
  const flag = '"externalVerified":true';
  const escaped = '"external\\u0056erified":true';
  const run = input => spawnSync(process.execPath, [checker], { input, encoding:'utf8' });
  assert.equal(run(valid.replace(flag, escaped)).status, 0);
  for (const duplicate of [flag, escaped]) {
    const result = run(valid.replace(flag, '"externalVerified":false,' + duplicate));
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /external|capturedAt/);
  }
});
