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
