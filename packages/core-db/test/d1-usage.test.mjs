import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkD1Usage } from '../scripts/check-d1-usage.mjs';

const checker = fileURLToPath(new URL('../scripts/check-d1-usage.mjs', import.meta.url));
const run = input => spawnSync(process.execPath, [checker], { input:JSON.stringify(input), encoding:'utf8' });
const active = ['clickNotifications', 'metadata', 'linkHealth', 'detailRollups', 'noncriticalWebhooks'];
const sample = (used, limit = 10000) => ({ used, limit });

test('each daily threshold includes the exact boundary and excludes the preceding row', () => {
  const read = used => checkD1Usage({ dailyRowsRead:sample(used), active }).dailyRowsRead;
  let previous = 0;
  for (const [at, level, count] of [
    [60,'warning',0], [75,'warning',1], [80,'P2',2], [85,'P2',3], [90,'P2',4], [95,'P1',5], [100,'P1',5],
  ]) {
    assert.equal(read(at*100 - 1).threshold, previous);
    assert.deepEqual(read(at*100), { level, percent:at, threshold:at, review:active.slice(0, count) });
    previous = at;
  }
  assert.equal(read(11000).percent, 110);
  const near = checkD1Usage({ dailyRowsWritten:sample(8_550_000_000_000_000, 9_000_000_000_000_001) });
  assert.equal(near.dailyRowsWritten.percent, 94.99);
  assert.equal(near.dailyRowsWritten.level, 'P2');
});

test('storage considers only the affected database and explicitly active work', () => {
  const result = checkD1Usage({
    dailyRowsRead:sample(0), dailyRowsWritten:sample(6000), accountBytes:sample(19500, 20000),
    coreBytes:sample(9500), analyticsBytes:sample(10000), active:active.slice(1),
  });
  assert.equal(result.dailyRowsRead.level, 'below-warning');
  assert.equal(result.dailyRowsWritten.level, 'warning');
  assert.deepEqual(result.accountBytes.review, active.slice(1));
  assert.deepEqual(result.coreBytes.review, ['metadata', 'linkHealth', 'noncriticalWebhooks']);
  assert.deepEqual(result.analyticsBytes.review, ['detailRollups']);
  assert.deepEqual(checkD1Usage({ coreBytes:sample(10000) }).coreBytes.review, []);
});

test('the command distinguishes measured zero from missing data while keeping independent alerts', () => {
  const zeros = { dailyRowsRead:sample(0), dailyRowsWritten:sample(0), accountBytes:sample(0),
    coreBytes:sample(0), analyticsBytes:sample(0) };
  assert.equal(run(zeros).status, 0);
  assert.equal(run({ ...zeros, dailyRowsRead:sample(6000) }).status, 1);
  const result = run({ dailyRowsRead:null, dailyRowsWritten:sample(9500), coreBytes:{used:0}, analyticsBytes:{limit:1} });
  assert.equal(result.status, 1);
  const report = JSON.parse(result.stdout);
  for (const field of ['dailyRowsRead', 'accountBytes', 'coreBytes', 'analyticsBytes']) {
    assert.deepEqual(report[field], { level:'unknown' });
  }
  assert.equal(report.dailyRowsWritten.level, 'P1');
  assert.equal(run({}).status, 1);
});

test('reject invalid counts, limits and unrecognized fields without exposing input', () => {
  for (const reading of [sample(-1), sample(1, 0), sample(1.5), sample(1, 2**53), {used:1, url:'private-marker'}]) {
    assert.throws(() => checkD1Usage({ dailyRowsRead:reading }));
  }
  for (const input of [{ active:['private-marker'] }, { other:'private-marker' }]) {
    const result = run(input);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private-marker/);
  }
  const oversized = spawnSync(process.execPath, [checker], { input:' '.repeat(1024 * 1024) + '{}' });
  assert.equal(oversized.status, 2);
});

test('duplicate resource or measurement names cannot hide a high reading', () => {
  for (const input of [
    '{"dailyRowsRead":{"used":97,"limit":100},"dailyRows\\u0052ead":{"used":0,"limit":100}}',
    '{"dailyRowsWritten":{"used":97000,"used":12000,"limit":100000}}',
    '{"coreBytes":{"used":"private-marker","\\u0075sed":0,"limit":100}}',
    '{"active":["metadata"],"active":[]}',
  ]) {
    const result = spawnSync(process.execPath, [checker], { input, encoding:'utf8' });
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private-marker|97000|dailyRows|coreBytes|metadata/);
  }
});

test('an account total below known database usage needs remeasurement and preserves warnings', () => {
  const pair = {
    dailyRowsRead:sample(0), dailyRowsWritten:sample(0), accountBytes:sample(1000),
    coreBytes:sample(600), analyticsBytes:sample(400),
  };
  assert.equal(run(pair).status, 0);
  const result = run({ ...pair, accountBytes:sample(999) });
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout).accountBytes, { level:'unknown', inconsistent:true });

  const partial = checkD1Usage({ accountBytes:sample(1000), coreBytes:{used:1001} });
  assert.equal(partial.accountBytes.inconsistent, true);
  assert.equal(partial.coreBytes.level, 'unknown');
  assert.equal(partial.analyticsBytes.level, 'unknown');
  const high = checkD1Usage({ ...pair, accountBytes:sample(9500), coreBytes:sample(9600), active });
  assert.deepEqual(high.accountBytes, { level:'P1', percent:95, threshold:95, review:active, inconsistent:true });
  assert.equal(high.coreBytes.level, 'P1');
  assert.equal(high.analyticsBytes.level, 'below-warning');
});

const now = Date.parse('2024-03-01T00:01:00.000Z');
const observation = (used, limit = 100, time = now) => ({ used, limit, observedAt:new Date(time).toISOString() });

test('daily quotas reset at UTC midnight even when capacity from that instant is still fresh', () => {
  const old = observation(97, 100, now - 60001);
  const result = checkD1Usage({
    maxAgeSeconds:120, dailyRowsRead:old, dailyRowsWritten:observation(0, 100, now - 60000),
    accountBytes:observation(101, 1000, now - 60001), coreBytes:old, analyticsBytes:observation(4, 100, now - 60001),
    active,
  }, now);
  assert.deepEqual(result.dailyRowsRead, { level:'unknown', reason:'previous-day', previousLevel:'P1' });
  assert.equal(result.dailyRowsWritten.level, 'below-warning');
  assert.equal(result.dailyRowsWritten.unit, 'rows');
  assert.equal(result.dailyRowsWritten.remaining, 100);
  assert.equal(result.accountBytes.remaining, 899);
  assert.equal(result.coreBytes.level, 'P1');
  assert.equal(result.coreBytes.unit, 'bytes');
  assert.equal(result.coreBytes.remaining, 3);
  assert.deepEqual(result.coreBytes.review, ['clickNotifications','metadata','linkHealth','noncriticalWebhooks']);
});

test('age accepts the exact boundary, rejects one millisecond more and does not infer missing times', () => {
  const result = checkD1Usage({
    maxAgeSeconds:30, dailyRowsRead:observation(0, 100, now - 30001),
    dailyRowsWritten:observation(103, 100, now - 30000), accountBytes:observation(20),
    coreBytes:observation(98, 100, now + 1), analyticsBytes:sample(0),
  }, now);
  assert.deepEqual(result.dailyRowsRead, { level:'unknown', reason:'stale' });
  assert.equal(result.dailyRowsWritten.level, 'P1');
  assert.equal(result.dailyRowsWritten.remaining, 0);
  assert.equal(result.dailyRowsWritten.overBy, 3);
  assert.equal(result.accountBytes.remaining, 80);
  assert.deepEqual(result.coreBytes, { level:'unknown', reason:'future' });
  assert.deepEqual(result.analyticsBytes, { level:'unknown', reason:'missing-time' });
});

test('a simultaneous known subtotal can establish a warning but never prove account headroom', () => {
  const base = { maxAgeSeconds:60, accountBytes:observation(null, 1000), coreBytes:observation(600, null), active };
  const check = analyticsBytes => checkD1Usage({ ...base, analyticsBytes }, now);
  const result = check(observation(350, 500));
  assert.deepEqual(result.accountBytes, {
    level:'unknown', reason:'missing-used', lowerBound:{ level:'P1', percent:95, threshold:95 },
  });
  assert.equal(result.coreBytes.reason, 'missing-limit');
  assert.equal(result.dailyRowsRead.reason, 'missing-reading');
  assert.equal(check(observation(349, 500)).accountBytes.lowerBound.percent, 94.9);
  for (const db of [null, observation(350, 500, now - 1), observation(350, 500, now - 60001)]) {
    assert.deepEqual(check(db).accountBytes.lowerBound, { level:'warning', percent:60, threshold:60 });
  }
  const small = checkD1Usage({ ...base, coreBytes:observation(599, 700) }, now);
  assert.deepEqual(small.accountBytes, { level:'unknown', reason:'missing-used' });
});

test('a disputed total keeps its own warning separate from an advisory on the simultaneous subtotal', () => {
  const base = { maxAgeSeconds:60, coreBytes:observation(500, 600), analyticsBytes:observation(450, 600), active };
  const check = used => checkD1Usage({ ...base, accountBytes:observation(used, 1000) }, now).accountBytes;
  const advisory = { level:'P1', percent:95, threshold:95 };
  assert.deepEqual(check(100), { level:'unknown', inconsistent:true, subtotalAdvisory:advisory });
  assert.deepEqual(check(799), {
    level:'warning', percent:79.9, threshold:75, review:['clickNotifications'],
    unit:'bytes', inconsistent:true, subtotalAdvisory:advisory,
  });
  assert.deepEqual(check(null), { level:'unknown', reason:'missing-used', lowerBound:advisory });
  assert.equal(check(950).subtotalAdvisory, undefined);
  assert.equal(check(950).remaining, 50);

  const time = Date.now();
  const result = run({ ...base, accountBytes:observation(100, 1000, time),
    coreBytes:observation(500, 600, time), analyticsBytes:observation(450, 600, time) });
  assert.equal(result.status, 1);
  assert.deepEqual(JSON.parse(result.stdout).accountBytes, check(100));
  assert.equal(result.stderr, '');
});

test('the advisory requires an aligned, fresh subtotal at the warning threshold and a known account limit', () => {
  const base = { maxAgeSeconds:60, accountBytes:observation(100, 1000), coreBytes:observation(599, 600) };
  const check = extra => checkD1Usage({ ...base, ...extra }, now).accountBytes;
  for (const db of [null, observation(1, 600, now - 1), observation(1, 600, now - 60001),
    observation(1, 600, now + 1), sample(1)]) {
    const result = check({ analyticsBytes:db });
    assert.equal(result.inconsistent, true);
    assert.equal(result.subtotalAdvisory, undefined);
  }
  assert.deepEqual(check({ analyticsBytes:observation(1) }).subtotalAdvisory,
    { level:'warning', percent:60, threshold:60 });
  assert.equal(check({ accountBytes:observation(100, null), analyticsBytes:observation(1) }).subtotalAdvisory, undefined);
  assert.equal(check({ accountBytes:observation(100, 1000, now - 60001) }).subtotalAdvisory, undefined);
  const high = check({ accountBytes:observation(950, 1000), analyticsBytes:observation(501, 600) });
  assert.equal(high.level, 'P1');
  assert.deepEqual(high.subtotalAdvisory, { level:'P1', percent:110, threshold:100 });
  assert.equal(high.remaining, undefined);
  assert.equal(high.overBy, undefined);
});

test('different capacity timestamps cannot falsely confirm or contradict an account total', () => {
  const base = { maxAgeSeconds:60, accountBytes:observation(20), coreBytes:observation(100, 100, now - 1) };
  const different = checkD1Usage(base, now);
  assert.deepEqual(different.accountBytes, { level:'unknown', reason:'different-times' });
  assert.equal(different.coreBytes.level, 'P1');
  const aligned = checkD1Usage({ ...base, accountBytes:{ ...observation(95), observedAt:'2024-03-01T00:00:59.999Z' } }, now);
  assert.equal(aligned.accountBytes.inconsistent, true);
  assert.equal(aligned.accountBytes.level, 'P1');
  assert.equal(aligned.accountBytes.remaining, undefined);
});

test('the CLI requires an explicit age for timestamps and keeps invalid input private', () => {
  const old = run({ maxAgeSeconds:60, dailyRowsRead:observation(0), coreBytes:observation(95) });
  assert.equal(old.status, 1);
  const report = JSON.parse(old.stdout);
  assert.equal(report.dailyRowsRead.level, 'unknown');
  assert.deepEqual(report.coreBytes, { level:'unknown', reason:'stale', previousLevel:'P1' });
  assert.doesNotMatch(old.stdout, /2024|observedAt/);
  for (const input of [
    { coreBytes:observation(1) }, { maxAgeSeconds:null }, { maxAgeSeconds:0 }, { maxAgeSeconds:1.5 },
    { maxAgeSeconds:Number.MAX_SAFE_INTEGER }, { maxAgeSeconds:60, now },
    ...['private-marker','2025-02-29T00:00:00Z','2024-02-29T23:59:00+00:00',123].map(observedAt =>
      ({ maxAgeSeconds:60, dailyRowsRead:{ used:0, limit:100, observedAt } })),
  ]) {
    const result = run(input);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.doesNotMatch(result.stderr, /private-marker|2024|2025|observedAt|dailyRowsRead/);
  }
});
