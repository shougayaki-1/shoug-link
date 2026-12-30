import assert from 'node:assert/strict';
import test from 'node:test';
import { currentCountPresentation, proposedCountPresentation } from '../src/features/links/usage/usagePresentation.ts';
import { periodBoundaryText, periodFieldHint } from '../src/features/links/publicationPresentation.ts';

test('reported used count and limit give display-only remaining counts without treating unlimited as zero', () => {
  assert.deepEqual(currentCountPresentation(2, { maxCount: 3, requiresConfirmation: false }), { remaining: 1, confirmation: 'なし' });
  assert.deepEqual(currentCountPresentation(3, { maxCount: 3, requiresConfirmation: false }), { remaining: 0, confirmation: 'なし' });
  assert.deepEqual(currentCountPresentation(3, { maxCount: 1, requiresConfirmation: true }), { remaining: 0, confirmation: 'あり' });
  assert.deepEqual(currentCountPresentation(2, null), { remaining: null, confirmation: null });
  assert.deepEqual(currentCountPresentation(Number.MAX_SAFE_INTEGER, { maxCount: Number.MAX_SAFE_INTEGER, requiresConfirmation: true }),
    { remaining: 0, confirmation: 'あり' });
});

test('editing the cumulative limit describes the proposed remaining count based on the observed usage, including a fully-used limit', () => {
  assert.match(proposedCountPresentation(2, 4).text, /残り 2 回（取得時点/);
  assert.match(proposedCountPresentation(2, 1).text, /残り 0 回（取得時点/);
  assert.equal(proposedCountPresentation(2, 2).remaining, 0);
});

test('period presentation preserves precise JST civil dates, and separates absent boundaries from omitted values', () => {
  assert.equal(periodBoundaryText('2032-02-29T14:59:59.987Z', 'start'), '2032-02-29 23:59:59.987');
  assert.equal(periodBoundaryText('2032-02-29T15:00:00.003Z', 'end'), '2032-03-01 00:00:00.003');
  assert.equal(periodBoundaryText(null, 'start'), '開始指定なし');
  assert.equal(periodBoundaryText(null, 'end'), '期限なし');
  assert.equal(periodBoundaryText(undefined, 'start'), '未確認');
  assert.equal(periodBoundaryText(undefined, 'end'), '未確認');
  assert.equal(periodBoundaryText('unknown', 'end'), '日時未確認');
  assert.match(periodFieldHint.startsAt, /この時刻から公開期間に入ります/);
  assert.match(periodFieldHint.expiresAt, /この時刻から期間外/);
});
