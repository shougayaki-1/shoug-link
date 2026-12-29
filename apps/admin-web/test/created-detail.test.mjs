import { test } from 'node:test';
import assert from 'node:assert/strict';
import { internalCreate } from '../src/features/links/quick-create/internal.ts';
import { findCreatedLink } from '../src/features/links/quick-create/created-detail.ts';
import { observedPublication } from '../src/features/links/quick-create/useCreatedPublication.ts';

const id = '019c181a-0000-7000-8000-000000000099';
const second = '019c181a-0000-7000-8000-000000000098';
const etag = '"sl-' + id + '-v1"';
const receipt = { id, revision: 1, etag, slug: 'abc123', shortUrl: 'https://s.example.test/abc123' };
const input = { destinationUrl: 'HTTPS://Example.test:443/?draft=a#b', idempotencyKey: 'synthetic' };
const body = {
  id, slug: receipt.slug, shortUrl: receipt.shortUrl, revision: 1, destinationUrl: 'https://example.test/?draft=a#b',
  status: 'active', createdAt: '2026-01-01T00:00:00.000Z', folderId: null, tagIds: [],
};
const row = { ...body, etag, title: '作成後', description: null };

test('a created result only follows the same ID and primary URL forward, retaining no editor data', () => {
  const one = { ...receipt, status:'active', startsAt:null, expiresAt:null };
  const next = { ...row, revision:2, status:'deleted', etag:'"sl-'+id+'-v2"', startsAt:null, expiresAt:null };
  for (const page of [[], [row], [{ ...next, id:second, etag:'"sl-'+second+'-v2"' }],
    [{ ...next, shortUrl:'https://other.test/abc123' }], [{ ...next, etag }]]) {
    assert.equal(observedPublication(one,page),one);
  }
  const deleted = observedPublication(one,[next]);
  assert.deepEqual(deleted,{...one, revision:2, etag:next.etag, status:'deleted'});
  assert.equal(observedPublication(deleted,[row]),deleted);
  assert.equal(observedPublication(deleted,[{...next,status:'active'}]),deleted);
  const restored = {...next, revision:3, etag:'"sl-'+id+'-v3"', status:'paused'};
  assert.equal(observedPublication(deleted,[restored]).status,'paused');
  assert.equal(observedPublication(undefined,[restored]),undefined);
});

test('only a complete matching 201 yields a minimal receipt, including optional protection settings', async t => {
  let reply;
  t.mock.method(globalThis, 'fetch', async path => {
    if (path === '/internal/api/csrf') return Response.json({ token: '1800000000.' + 'a'.repeat(64) });
    assert.equal(path, '/internal/api/links');
    return reply;
  });
  const create = (changes, headers = { etag }, options = {}) => {
    reply = Response.json({ ...body, ...changes }, { status: 201, headers });
    return internalCreate({ ...input, ...options });
  };
  assert.deepEqual(await create({}), { kind: 'created', ...receipt });
  assert.deepEqual(await create({}, { etag, location: '/internal/api/links/' + id }), { kind: 'created', ...receipt });
  const custom = { slug: 'weekly-news', shortUrl: 'https://s.example.test/weekly-news' };
  const protectedBody = { ...custom, passwordProtected: true, usageLimit: { maxCount: 1, requiresConfirmation: true } };
  const options = { slug: custom.slug, password: 'only a synthetic phrase', oneUse: true };
  assert.deepEqual(await create(protectedBody, { etag }, options), { kind: 'created', ...receipt, ...custom });
  for (const [changes, headers, request] of [
    [{}, {}], [{}, { etag: '"sl-' + second + '-v1"' }], [{}, { etag: '"sl-' + id + '-v2"' }],
    [{}, { etag, location: '/internal/api/links/' + second }],
    [{ id: 'invalid' }, { etag: '"sl-invalid-v1"' }], [{ revision: 2 }, { etag: '"sl-' + id + '-v2"' }],
    [{ shortUrl: receipt.shortUrl + '?extra' }], [{ shortUrl: receipt.shortUrl + ' ' }],
    [{ shortUrl: 'https://s.123test/abc123' }], [{ slug: 'def456' }], [custom],
    [{ destinationUrl: 'https://example.test/?draft=a' }], [{ status: 'paused' }],
    [{ folderId: second }], [{ tagIds: [second] }], [{ password: 'unexpected' }], [{ passwordProtected: true }],
    [{ usageLimit: protectedBody.usageLimit }], [custom, { etag }, options],
    [protectedBody, { etag }, { ...options, slug: 'other' }],
  ]) assert.deepEqual(await create(changes, headers, request), { kind: 'unknown' });
});

test('created lookup rejects split identities, inconsistent write versions, deleted rows and ambiguous candidates', async () => {
  const signal = new AbortController().signal;
  const lookup = items => findCreatedLink(receipt, async () => ({ items, nextCursor: null }), signal);
  assert.deepEqual(await lookup([row]), row);
  for (const items of [
    [{ ...row, id: second, etag: '"sl-' + second + '-v1"' }],
    [{ ...row, shortUrl: 'https://other.example.test/abc123' }],
    [{ ...row, revision: 2 }], [{ ...row, etag: '"invalid"' }],
    [{ ...row, status: 'deleted' }], [row, row],
  ]) await assert.rejects(lookup(items), /Conflicting/);
  assert.match(await lookup([]), /見つかりません/);
});

test('detail lookup stops at four 50-row pages, rejects cursor loops and ignores canceled reads', async () => {
  const controller = new AbortController();
  const lookup = read => findCreatedLink(receipt, read, controller.signal);
  let count = 0;
  const other = { ...row, id: second, etag: '"sl-' + second + '-v1"', shortUrl: 'https://other.example.test/abc123' };
  assert.match(await lookup(async query => {
    assert.deepEqual(query, { q: receipt.slug, limit: 50, ...(count && { cursor: String(count) }) });
    return { items: [other], nextCursor: String(++count) };
  }), /候補が多い/);
  assert.equal(count, 4);
  await assert.rejects(lookup(async () => ({ items: Array(51).fill(other), nextCursor: null })), /Oversized/);
  await assert.rejects(lookup(async () => ({ items: [other], nextCursor: 'cycle' })), /cursor/);
  await assert.rejects(lookup(async () => {
    controller.abort();
    return { items: [row], nextCursor: null };
  }), { name: 'AbortError' });
});
