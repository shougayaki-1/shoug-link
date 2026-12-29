import { test } from 'node:test';
import assert from 'node:assert/strict';
import { internalCreate } from '../src/features/links/quick-create/internal.ts';
import { requestIntent } from '../src/features/links/quick-create/model.ts';

const id = '019c181a-0000-7000-8000-000000000077';
const domainId = '019c181a-0000-7000-8000-000000000088';
const etag = '"sl-' + id + '-v1"';
const destinationUrl = 'https://example.test/item#view';
const slug = 'week12';
const sent = { destinationUrl, title: '週報', description: '  1行目\n2行目', idempotencyKey: 'synthetic' };
const created = {
  id, slug, destinationUrl, shortUrl: 'https://short.test/' + slug, createdAt: '2026-01-01T00:00:00.000Z',
  revision: 1, status: 'active', folderId: null, tagIds: [],
};
const version = {
  version: 1, changeType: 'create', createdAt: created.createdAt, restoredFromVersion: null,
  snapshot: { destinationUrl, slug, title: sent.title, description: sent.description, status: 'active',
    folderId: null, tagIds: [], domainId },
};

function mockCreate(t, reply, history) {
  const posts = [];
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    if (path === '/internal/api/csrf') return Response.json({ token: '1800000000.' + 'a'.repeat(64) });
    if (path === '/internal/api/links') {
      posts.push(JSON.parse(options.body));
      return Response.json(reply(), { status: 201, headers: { etag } });
    }
    reads.push({ path, options });
    return history();
  });
  return { posts, reads };
}

test('descriptions are optional, preserve line breaks and never become part of a success receipt', async t => {
  const { posts, reads } = mockCreate(t, () => created, () => Response.json(version));
  let count = 0;
  const next = () => String(++count);
  const simple = requestIntent(destinationUrl, null, next, { description: '   ' });
  assert.equal((await internalCreate(simple)).kind, 'created');
  assert.equal(reads.length, 0);
  assert.deepEqual(posts, [{ destinationUrl }]);
  const detailed = requestIntent(destinationUrl, simple, next, sent);
  assert.equal(requestIntent(destinationUrl, detailed, next, sent), detailed);
  assert.equal(requestIntent(destinationUrl, detailed, next, { ...sent, description: '変更' }).idempotencyKey, '3');
  const result = await internalCreate(detailed);
  assert.deepEqual(result, { kind: 'created', id, etag, revision: 1, slug, shortUrl: created.shortUrl });
  assert.deepEqual(posts.at(-1), { title: sent.title, description: sent.description, destinationUrl });
  assert.equal(reads.length, 1);
  assert.equal(reads[0].path, '/internal/api/links/' + id + '/versions/1');
  assert.equal(reads[0].options.body, undefined);
  assert.equal(reads[0].options.cache, 'no-store');
  assert.deepEqual(reads[0].options.headers, { 'X-Shoug-Web': '1' });
});

test('a mismatched or unreadable creation snapshot leaves the submitted operation unverified', async t => {
  let response;
  mockCreate(t, () => created, () => response);
  const changed = fields => ({ ...version, snapshot: { ...version.snapshot, ...fields } });
  for (const body of [
    { ...version, version: 2 }, { ...version, changeType: 'edit' }, { ...version, restoredFromVersion: 1 },
    { ...version, createdAt: '2026-01-02T00:00:00.000Z' }, changed({ description: '別の説明' }),
    changed({ title: '別の名前' }), changed({ slug: 'other' }), changed({ destinationUrl: 'https://other.test/' }),
    changed({ status: 'paused' }),
  ]) {
    response = Response.json(body);
    assert.deepEqual(await internalCreate(sent), { kind: 'unknown', settings: true });
  }
  for (response of [new Response(null, { status: 403 }), new Response('{', { headers: { 'content-type': 'application/json' } })]) {
    assert.deepEqual(await internalCreate(sent), { kind: 'unknown', settings: true });
  }
});

test('requested folder and complete tag set must match the receipt and any creation snapshot', async t => {
  const folderId = '019c181a-0000-7000-8000-000000000101';
  const a = '019c181a-0000-7000-8000-000000000102';
  const b = '019c181a-0000-7000-8000-000000000103';
  const settings = { folderId, tagIds: [b, a], folderName: '合成データ' };
  let count = 0;
  const intent = (prior, options) => requestIntent(destinationUrl, prior, () => String(++count), options);
  const first = intent(null, settings);
  assert.equal(intent(first, { ...settings, tagIds: [a, b], folderName: '改名' }), first);
  assert.notEqual(intent(first, { ...settings, folderId: undefined }).idempotencyKey, first.idempotencyKey);
  assert.notEqual(intent(first, { ...settings, tagIds: [a] }).idempotencyKey, first.idempotencyKey);
  const good = { ...created, folderId, tagIds: [a, b] };
  let result = good;
  const { posts, reads } = mockCreate(t, () => result, () => Response.json(version));
  assert.equal((await internalCreate(first)).kind, 'created');
  assert.deepEqual(posts[0], { destinationUrl, folderId, tagIds: [a, b] });
  assert.deepEqual(reads, []);
  assert.deepEqual(await internalCreate({ ...first, title: sent.title, description: sent.description }),
    { kind: 'unknown', settings: true });
  assert.equal(reads.length, 1);
  for (const change of [{ folderId: null }, { folderId: b }, { tagIds: [] }, { tagIds: [a] },
    { tagIds: [a, folderId] }, { tagIds: [a, a] }, { tagIds: undefined }]) {
    result = { ...good, ...change };
    assert.deepEqual(await internalCreate(first), { kind: 'unknown', settings: true });
  }
});

test('the UTF-8 body limit includes JSON escaping and optional fields, before any request', async t => {
  const description = 'あ'.repeat(4094) + '\n"';
  const fixed = Buffer.byteLength(JSON.stringify({ destinationUrl: '', description }));
  const url = 'https://large.test/'.padEnd(16_384 - fixed, 'a');
  const input = { idempotencyKey: 'synthetic', destinationUrl: url, description };
  assert.ok(url.length <= 4096 && description.length === 4096);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push(path);
    if (path === '/internal/api/csrf') return Response.json({ token: '1800000000.' + 'a'.repeat(64) });
    assert.equal(Buffer.byteLength(options.body), 16_384);
    return Response.json({ code: 'body_too_large' }, { status: 413 });
  });
  const size = { kind: 'rejected', reason: 'size' };
  assert.deepEqual(await internalCreate({ ...input, destinationUrl: url + 'a' }), size);
  assert.deepEqual(await internalCreate({ ...input, title: '追加' }), size);
  assert.deepEqual(calls, []);
  assert.deepEqual(await internalCreate(input), size);
  assert.deepEqual(calls, ['/internal/api/csrf', '/internal/api/links']);
});

test('pinning a short domain sends only its ID and checks both hostname and first-version domain identity', async t => {
  const domain = { id: domainId, hostname: 'short.test' };
  let count = 0;
  const next = () => String(++count);
  const automatic = requestIntent(destinationUrl, null, next);
  const choice = requestIntent(destinationUrl, automatic, next, { domain });
  assert.notEqual(choice.idempotencyKey, automatic.idempotencyKey);
  const replacement = { ...domain, hostname: 'changed.test' };
  const retry = requestIntent(destinationUrl, choice, next, { domain: replacement });
  assert.equal(retry.idempotencyKey, choice.idempotencyKey);
  assert.equal(count, 2);
  assert.deepEqual(retry.domain, replacement);
  assert.equal(choice.domain.hostname, 'short.test');
  assert.notEqual(requestIntent(destinationUrl, choice, next, { domain: { ...domain, id } }).idempotencyKey, choice.idempotencyKey);
  const original = { ...version, snapshot: { ...version.snapshot, title: '', description: null } };
  let result = created;
  let record = original;
  const { posts, reads } = mockCreate(t, () => result, () => Response.json(record));
  const unconfirmed = { kind: 'unknown', settings: true };
  result = { ...created, shortUrl: 'https://other.test/' + slug };
  assert.deepEqual(await internalCreate(choice), unconfirmed);
  assert.equal(reads.length, 0);
  result = created;
  record = { ...original, snapshot: { ...original.snapshot, domainId: id } };
  assert.deepEqual(await internalCreate(choice), unconfirmed);
  record = original;
  assert.equal((await internalCreate(choice)).kind, 'created');
  assert.equal(reads.length, 2);
  assert.deepEqual(await internalCreate(retry), unconfirmed);
  assert.equal(reads.length, 2);
  result = { ...created, shortUrl: 'https://changed.test/' + slug };
  assert.equal((await internalCreate(retry)).kind, 'created');
  assert.equal(reads.length, 3);
  assert.deepEqual(posts, Array(5).fill({ destinationUrl, domainId }));
});

test('rejected classifications and domains point to options instead of changing the destination', async t => {
  let code;
  t.mock.method(globalThis, 'fetch', async path => path === '/internal/api/csrf'
    ? Response.json({ token: '1800000000.' + 'a'.repeat(64) })
    : Response.json({ code }, { status: 422, headers: { 'content-type': 'application/problem+json' } }));
  for (const [problem, reason] of [['invalid_classification', 'classification'], ['domain_unavailable', 'domain'], ['invalid_link', 'invalid']]) {
    code = problem;
    assert.deepEqual(await internalCreate(sent), { kind: 'rejected', reason });
  }
});

test('protected creation verifies the selected settings without passing protection inputs to the history read', async t => {
  const usageLimit = { maxCount: 1, requiresConfirmation: true };
  const domain = { id: domainId, hostname: 'short.test' };
  const options = { ...sent, oneUse: true, domain, protect: true, password: 'synthetic option test' };
  const intent = requestIntent(destinationUrl, null, () => sent.idempotencyKey, options);
  assert.ok(!('password' in intent) && !('protect' in intent));
  const proof = { ...version, snapshot: { ...version.snapshot, usageLimit } };
  const { reads } = mockCreate(t, () => ({ ...created, usageLimit, passwordProtected: true }), () => Response.json(proof));
  const issue = () => internalCreate({ ...intent, password: options.password });
  assert.equal((await issue()).kind, 'created');
  assert.equal(reads[0].path, '/internal/api/links/' + id + '/versions/1');
  assert.doesNotMatch(JSON.stringify(reads[0]), /synthetic option test|password|idempotency|usageLimit/i);
  proof.snapshot.usageLimit = null;
  assert.deepEqual(await issue(), { kind: 'unknown', settings: true });
});
