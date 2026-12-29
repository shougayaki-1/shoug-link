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

test('link analytics binds a daily-only GET to the selected identity, exact dates and observation quality',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2025-01-01T15:00:00Z')});
  const period={from:'2024-12-31',through:'2025-01-01'};
  const first={date:period.from,status:'complete',sampled:false,clicks:0,botClicks:0,uniqueEstimate:null};
  const last={...first,date:period.through,status:'missing',sampled:null,clicks:null,botClicks:null};
  const report={link:{id,slug:link.slug},timeZone:'Asia/Tokyo',daily:[first,last],hourly:null,dimension:null};
  let body=report;
  const calls=[];
  const api=createAdminClient({...defaults,transport:async req=>{calls.push(req);return Response.json(body);}});
  for (const args of [
    ['../links',link.slug,period],[id,'wrong/path',period],[id,'ABC',period],
    [id,link.slug,{...period,dimension:'country'}],[id,link.slug,{...period,through:'2024-12-30'}],
    [id,link.slug,{...period,through:'2025-01-03'}],[id,link.slug,{...period,from:'2024-02-30'}],
    [id,link.slug,{...period,from:'2024-01-01'}],[id,link.slug,{from:'1970-01-01',through:'1970-01-01'}],
  ]) await assert.rejects(api.getLinkAnalytics(...args),isFailure('invalid-input'));
  assert.equal(calls.length,0);
  const read=()=>api.getLinkAnalytics(id,link.slug,period);
  assert.deepEqual(await read(),report);
  const [request]=calls;
  assert.equal(request.method,'GET');
  assert.equal(request.url,origin+'/api/v1/links/'+id+'/analytics?from=2024-12-31&through=2025-01-01');
  assert.equal(request.cache,'no-store');
  assert.equal(request.headers.get('Idempotency-Key'),null);
  assert.equal(request.body,null);
  for (const change of [
    {link:null},{link:{...report.link,id:id.slice(0,-1)+'2'}},{link:{id,slug:'other'}},
    {timeZone:'UTC'},{hourly:[]},{dimension:{name:'os',truncated:false,values:[]}},
    {daily:[first]},{daily:[last,first]},{daily:[first,first]},{daily:[first,{...last,date:'2025-01-02'}]},
    {daily:[first,{...last,clicks:0,botClicks:0}]},{daily:[first,{...last,sampled:false}]},
    ...[{status:'partial'},{sampled:true},{sampled:null},{botClicks:1},{clicks:null},{clicks:null,botClicks:null},
      {clicks:-1},{clicks:0.5},{uniqueEstimate:0}].map(delta=>({daily:[{...first,...delta},last]})),
    {daily:[{...first,clicks:Number.MAX_SAFE_INTEGER},{...first,date:last.date,clicks:1}]},
  ]) {
    body={...report,...change};
    await assert.rejects(read(),isFailure('invalid-response'));
  }
});

test('forwards one opaque Managed OAuth token verbatim and rejects malformed credentials before transport', async () => {
  let token = 'oauth:synthetic_+/-~=';
  let sends = 0;
  const api = createAdminClient({
    origin, accessToken: async () => token,
    async transport(request) {
      sends++;
      assert.equal(request.headers.get('Authorization'), 'Bearer oauth:synthetic_+/-~=');
      return Response.json(link, {headers:{ETag:'"v1"'}});
    },
  });
  assert.equal((await api.getLink(id)).id, id);
  for (token of ['oauth:', 'other:abc', 'oauth:abc:xyz', 'a=b', 'oauth:abc, xyz', 'a\r\nX-Test: 1',
    'oauth:'+'a'.repeat(8187), 'oauth: abc', 'a\n']) {
    await assert.rejects(api.getLink(id), isFailure('authentication'));
  }
  assert.equal(sends, 1);
});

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
    ...['https://short.test/wrong','https://short.test/abc?value=private','https://short.test/abc#fragment',
      'https://short.test:444/abc','https://short.test/abc/','https://short.test./abc','https://example@short.test/abc']
      .map(shortUrl=>Response.json({...link,shortUrl},{headers:{ETag:'"1"'}})),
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

const summary = { version: 1, changeType: 'create', createdAt: link.createdAt, restoredFromVersion: null };
const snapshot = { ...values, title: '', description: null, domainId: id, slug: 'abc', status: 'active' };

test('version paths and filters reject invalid input before credential access', async () => {
  let reads = 0;
  const api = createAdminClient({ ...defaults, accessToken: async () => { reads++; return ''; } });
  for (const version of [0, -1, 1.5, '1/restore', Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(api.getLinkVersion(id, version), isFailure('invalid-input'));
  }
  await assert.rejects(api.getLinkVersion('../', 1), isFailure('invalid-input'));
  for (const query of [{ limit: 0 }, { limit: 201 }, { cursor: '' }, { q: 'private' }]) {
    await assert.rejects(api.listLinkVersions(id, query), isFailure('invalid-input'));
  }
  assert.equal(reads, 0);
});

test('timeline refuses snapshots, non-descending versions and invalid continuation', async () => {
  for (const page of [
    { items: [{ ...summary, snapshot }], nextCursor: null },
    { items: [summary, summary], nextCursor: null },
    { items: [summary, { ...summary, version: 2 }], nextCursor: null },
    { items: [summary], nextCursor: 'same' },
    { items: [], nextCursor: 'more' },
  ]) {
    const api = createAdminClient({ ...defaults, transport: async () => Response.json(page) });
    await assert.rejects(api.listLinkVersions(id, { cursor: 'same' }), isFailure('invalid-response'));
  }
});

test('snapshot rejects wrong version and invalid URLs; secret fields never reach comparison', async () => {
  const { compareLinkVersions } = await import('../dist/index.js');
  const api = createAdminClient({ ...defaults, transport: async () =>
    Response.json({ ...summary, snapshot: { ...snapshot, passwordHash: 'synthetic', usedCount: 3 } }) });
  await assert.rejects(api.getLinkVersion(id, 2), isFailure('invalid-response'));
  const before = await api.getLinkVersion(id, 1);
  assert.deepEqual(before, { linkId: id, ...summary, snapshot });
  const malformed = createAdminClient({ ...defaults, transport: async () =>
    Response.json({ ...summary, snapshot: { ...snapshot, destinationUrl: 'javascript:void(0)' } }) });
  await assert.rejects(malformed.getLinkVersion(id, 1), isFailure('invalid-response'));
  const after = { ...before, version: 2, snapshot: { ...snapshot, description: '', usedCount: 9, analytics: {} } };
  assert.deepEqual(compareLinkVersions(before, after), [{ field: 'description', before: null, after: '' }]);
  assert.deepEqual(compareLinkVersions(after, before), [{ field: 'description', before: '', after: null }]);
  assert.deepEqual(compareLinkVersions(before, before), []);
  assert.throws(() => compareLinkVersions(before, { ...after, linkId: id.slice(0, -1) + '2' }), TypeError);
});

test('an operation waiting for refresh can renew the token it actually used', async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let generation = 0;
  const seen = [];
  const api = createAdminClient({
    origin,
    accessToken: async () => 'token' + generation,
    async refresh() {
      if (!generation) {
        entered.resolve();
        await release.promise;
      }
      generation++;
    },
    async transport(request) {
      const isWaitingCall = request.url.includes('limit=2');
      const token = request.headers.get('Authorization');
      if (isWaitingCall) seen.push(token);
      if (token === 'Bearer token0' || (isWaitingCall && token === 'Bearer token1')) {
        return new Response(null,{status:401});
      }
      return Response.json({items:[],nextCursor:null});
    },
  });
  const first = api.listLinks({limit:1});
  await entered.promise;
  const second = api.listLinks({limit:2});
  release.resolve();
  await Promise.all([first,second]);
  assert.deepEqual(seen,['Bearer token1','Bearer token2']);
  assert.equal(generation,2);
});
