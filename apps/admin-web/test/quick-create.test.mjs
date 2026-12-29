import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canRetryCreate, parseDestination, parseShortUrl, requestIntent } from '../src/features/links/quick-create/model.ts';
import { withinRetryWindow } from '../src/features/links/retry-window.ts';

test('create retries stop before Core expires the receipt and reject a clock rollback', () => {
  const start = 1_800_000_000_000;
  assert.equal(canRetryCreate(start, start), true);
  assert.equal(canRetryCreate(start, start + 82_799_999), true);
  assert.equal(canRetryCreate(start, start + 82_800_000), false);
  assert.equal(canRetryCreate(start, start + 86_400_001), false);
  assert.equal(canRetryCreate(start, start - 1), false);
});

test('neither clock can extend the mutation window when the other stalls or moves back', () => {
  const first = { epoch:1_800_000_000_000, elapsed:231.75 };
  const limit = 23 * 3600_000;
  for (const clock of ['epoch','elapsed']) {
    const at = delta => ({...first, [clock]:first[clock] + delta});
    assert.ok(withinRetryWindow(first, at(limit - 1)));
    for (const age of [-1, limit, limit + 1, NaN]) assert.equal(withinRetryWindow(first, at(age)), false);
  }
});

test('the pasted destination keeps its exact query and fragment after trimming', () => {
  const link = 'https://target.test/a?order=first&order=last#part';
  assert.equal(parseDestination(' ' + link + '\n'), link);
  assert.equal(parseDestination('http://target.test/a'), 'http://target.test/a');
});

test('bad input is rejected before creating an operation key', () => {
  for (const input of ['', '//target.test/', 'ftp://target.test/', 'https:///target.test/', 'https://',
    'https://@target.test/', 'https://fixture:secret@target.test/', 'https://target.test/with space',
    'https://target.test/a\nb', 'https://target.test\\foo', 'https://target.test/' + 'a'.repeat(4096)]) {
    assert.equal(parseDestination(input), null, JSON.stringify(input.slice(0, 80)));
  }
});

test('display accepts only canonical credential-free HTTPS short URLs', () => {
  assert.equal(parseShortUrl('https://short.test/test-id'), 'https://short.test/test-id');
  for (const input of ['https://short.test', 'https://SHORT.test/test-id', 'https://short.test.:443/test-id',
    'https://short.test/test-id?session=fixture', 'https://short.test/test-id#private',
    'https://short.test/test-id/', 'https://short.test/a/b', 'https://short.test/a%2Fb',
    'https://user:example@short.test/test-id', 'https://short.test:8443/test-id',
    'http://short.test/test-id', 'javascript:void(0)']) {
    assert.equal(parseShortUrl(input), null, input);
  }
});

test('retrying the same operation keeps the key and a different destination gets a new key', () => {
  let keys = 0;
  const nextKey = () => String(++keys);
  const first = requestIntent('https://target.test/a', null, nextKey);
  assert.equal(requestIntent('https://target.test/a', first, nextKey), first);
  assert.deepEqual(requestIntent('https://target.test/b', first, nextKey), {
    destinationUrl: 'https://target.test/b', idempotencyKey: '2',
  });
  assert.equal(keys, 2);
});

test('one-use choice belongs to the pending intent, including after a lost response', () => {
  let keys = 0;
  const nextKey = () => String(++keys);
  const url = 'https://target.test/same';
  const normal = requestIntent(url, null, nextKey);
  const once = requestIntent(url, normal, nextKey, { oneUse: true });
  assert.deepEqual(once, { destinationUrl: url, idempotencyKey: '2', oneUse: true });
  assert.equal(requestIntent(url, once, nextKey, { oneUse: true }), once);
  assert.deepEqual(requestIntent(url, once, nextKey), { destinationUrl: url, idempotencyKey: '3' });
});
