import assert from 'node:assert/strict';
import test from 'node:test';
import { displayJapanTime, editFields, editPatch } from '../src/features/links/editModel.ts';
import { publicationAt } from '../src/features/links/list/publication-period.ts';

const item = {
  status: 'paused', destinationUrl: 'https://example.test/', title: '発表会', description: null,
  startsAt: '2032-02-29T14:59:59.987Z', expiresAt: '2032-02-29T15:00:00.003Z',
};
const patch = (row, fields) => editPatch(row, { ...editFields(row), ...fields }, {});

test('a publication preview distinguishes missing dates, open boundaries and the exact last millisecond', () => {
  const published = { ...item, status: 'active' };
  const start = Date.parse(item.startsAt), end = Date.parse(item.expiresAt);
  assert.deepEqual(publicationAt(published, start - 1), { state: 'scheduled', boundary: start });
  assert.deepEqual(publicationAt(published, start), { state: 'active', boundary: end });
  assert.equal(publicationAt(published, end - 1).state, 'active');
  assert.equal(publicationAt(published, end).state, 'expired');
  assert.equal(publicationAt(item, end).state, 'paused');
  assert.equal(publicationAt({ ...published, expiresAt: item.startsAt }, start).state, 'invalid');
  assert.equal(publicationAt({ ...published, startsAt: undefined }, end).state, 'unknown');
  assert.equal(publicationAt({ ...published, expiresAt: undefined }, start).state, 'unknown');
  assert.equal(publicationAt({ ...published, startsAt: null, expiresAt: null }, end).state, 'active');
});

test('a resumed link preserves precise UTC instants; only an explicit clear removes the expiry', () => {
  assert.equal(displayJapanTime(item.expiresAt), '2032-03-01 00:00:00.003');
  assert.deepEqual(patch(item, { status: 'active' }).changes, { status: 'active' });
  assert.deepEqual(patch(item, { startsAt: '2032-02-29T23:59:59.987' }).changes, {});
  assert.equal(patch(item, { expiresAt: '2032-02-29T23:59:59.987' }).field, 'expiresAt');
  assert.equal(patch(item, { startsAt: '2032-03-01T00:00:00.003' }).field, 'startsAt');
  assert.deepEqual(patch(item, { expiresAt: '2032-03-01T00:00:01.9' }).changes,
    { expiresAt: '2032-02-29T15:00:01.900Z' });
  assert.deepEqual(patch(item, { expiresAt: '' }).changes, { expiresAt: null });
});

test('an omitted bound blocks resume and date edits but still allows unrelated changes and pausing', () => {
  for (const field of ['startsAt', 'expiresAt']) {
    const missing = { ...item, [field]: undefined };
    assert.ok(patch(missing, { status: 'active' }).error);
    assert.ok(patch(missing, { [field]: '2032-03-01T00:00' }).error);
    assert.deepEqual(patch(missing, { title: '配信' }).changes, { title: '配信' });
    assert.deepEqual(patch({ ...missing, status: 'active' }, { status: 'paused' }).changes, { status: 'paused' });
  }
});
