import test from 'node:test';
import assert from 'node:assert/strict';
import { createAdminClient, AdminApiError } from '../dist/index.js';

const origin = 'https://admin.test';
const defaults = { origin, accessToken: async () => 'synthetic' };
const values = { destinationUrl: 'https://example.test/' };
const id = '00000000-0000-7000-8000-000000000001';
const link = { id, ...values, shortUrl: 'https://short.test/abc', slug: 'abc',
  revision: 1, createdAt: new Date(0).toISOString(), status: 'active' };
const isFailure = kind => error => error instanceof AdminApiError && error.failure.kind === kind;

test('rejects unsafe origins, paths, malformed operations before obtaining credentials', async () => {
  let reads = 0;
  const guard = { ...defaults, accessToken: async () => { reads++; return ''; } };
  for (const origin of ['http://admin.test', 'https://x@admin.test', 'https://admin.test/?x=1', 'https://admin.test#']) {
    assert.throws(() => createAdminClient({ ...guard, origin }), isFailure('invalid-input'));
  }
  const api = createAdminClient(guard);
  for (const request of [
    () => api.createLink({ destinationUrl: 'https://user@example.test/' }, 'k'),
    () => api.getLink('../other'), () => api.createLink(values, 'a\nb'), () => api.listLinks({ limit: 201 }),
    () => api.updateLink(id, { status: 'deleted' }, { idempotencyKey: 'key', ifMatch: '"1"' }),
    () => api.deleteLink(id, { idempotencyKey: 'key', ifMatch: '*' }), () => api.restoreLink(id, {}),
  ]) await assert.rejects(request(), isFailure('invalid-input'));
  assert.equal(reads, 0);
});

test('late concurrent 401s share a refresh and replay immutable bytes and keys exactly once', async () => {
  let refreshes = 0;
  let renewed;
  const done = new Promise(resolve => { renewed = resolve; });
  const calls = [];
  const api = createAdminClient({
    origin,
    accessToken: async () => refreshes ? 'fresh' : 'old',
    refresh: async () => { refreshes++; },
    async transport(r) {
      assert.equal(r.redirect, 'error');
      assert.equal(r.credentials, 'omit');
      assert.equal(r.cache, 'no-store');
      assert.equal(r.referrerPolicy, 'no-referrer');
      assert.equal(r.url, origin + '/api/v1/links');
      const key = r.headers.get('Idempotency-Key');
      const token = r.headers.get('Authorization');
      calls.push([key, token]);
      assert.equal(await r.text(), JSON.stringify(values));
      if (token === 'Bearer old') {
        if (key === 'second') await done;
        return new Response('login', { status: 401 });
      }
      renewed();
      return Response.json(link, { status: 201, headers: { ETag: '"1"' } });
    },
  });
  const results = await Promise.all(['first', 'second'].map(k => api.createLink(values, k)));
  assert.equal(refreshes, 1);
  assert.equal(results[1].etag, '"1"');
  for (const key of ['first', 'second']) {
    assert.deepEqual(calls.filter(([k]) => k === key), [[key, 'Bearer old'], [key, 'Bearer fresh']]);
  }
});

test('Access HTML, oversized Problem and transport failure never expose body or retry indefinitely', async () => {
  let refreshes = 0;
  for (const status of [401, 403, 503]) {
    const api = createAdminClient({ ...defaults, refresh: async () => { refreshes++; },
      transport: async () => new Response('synthetic-sensitive-content'.repeat(10000), { status,
        headers: { 'Content-Type': status === 503 ? 'application/problem+json' : 'text/html' } }) });
    await assert.rejects(api.getLink(id), e => {
      assert.deepEqual(e.failure, { kind: 'unstructured-http-error', status });
      return true;
    });
  }
  assert.equal(refreshes, 1);
  const failed = createAdminClient({ ...defaults, transport: async () => { throw Error('synthetic-sensitive-content'); } });
  await assert.rejects(failed.getLink(id), e => isFailure('transport')(e) && !e.stack.includes('synthetic-sensitive-content'));
});

test('malformed success, wrong resource and weak or missing ETags fail closed', async () => {
  for (const response of [
    new Response('<html>login</html>'), Response.json(link),
    Response.json(link, { headers: { ETag: 'W/"1"' } }),
    Response.json({ ...link, id: id.slice(0, -1) + '2' }, { headers: { ETag: '"1"' } }),
    Response.json({ ...link, shortUrl: 'javascript:void(0)' }, { headers: { ETag: '"1"' } }),
    Response.json({ ...link, destinationUrl: 'file:///tmp' }, { headers: { ETag: '"1"' } }),
    Response.json({ ...link, revision: -1 }, { headers: { ETag: '"1"' } }),
  ]) {
    const api = createAdminClient({ ...defaults, transport: async () => response });
    await assert.rejects(api.getLink(id), isFailure('invalid-response'));
  }
});

test('failed concurrent refresh rejects both requests and subsequent login can recover', async () => {
  let count = 0;
  let valid = false;
  const api = createAdminClient({ ...defaults,
    refresh: async () => { count++; throw Error('synthetic-sensitive-content'); },
    transport: async () => valid ? Response.json({ items: [], nextCursor: null }) : new Response(null, { status: 401 }),
  });
  await Promise.all([1, 2].map(() => assert.rejects(api.listLinks(), isFailure('authentication'))));
  assert.equal(count, 1);
  valid = true;
  assert.deepEqual(await api.listLinks(), { items: [], nextCursor: null });
});
