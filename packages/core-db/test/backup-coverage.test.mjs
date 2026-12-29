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
