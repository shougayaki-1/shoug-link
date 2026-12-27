import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from '../dist/index.js';
import { CoreLinks } from '../../../packages/core-db/dist/index.js';

const migrations = new URL('../../../packages/core-db/migrations/', import.meta.url);
const originalTarget = 'https://target.test/article?keep=1#section';

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const file of readdirSync(migrations).sort()) {
    db.exec(readFileSync(new URL(file, migrations), 'utf8'));
  }
  db.exec(`
    INSERT INTO domains VALUES
      ('primary','short.test','active',1,1,1,1),
      ('alternate','alt.test','active',0,1,1,1),
      ('pending','pending.test','pending',0,NULL,1,1);
    INSERT INTO principals VALUES ('fake-owner','owner',NULL,NULL,'Fixture owner',1,1,NULL);
    INSERT INTO links
      (id,destination_url,title,status,redirect_status,is_favorite,query_policy,revision,created_at,updated_at)
    VALUES
      ('link','${originalTarget}','Fixture','active',302,0,'discard',1,1,1),
      ('other','http://other-target.test/','Other fixture','active',302,0,'discard',1,1,1);
    INSERT INTO public_urls VALUES
      ('url','link','primary','test-id',1,1,1,NULL),
      ('other-url','other','alternate','test-id',1,1,1,NULL),
      ('pending-url','link','pending','test-id',0,1,1,NULL);
  `);

  class Statement {
    constructor(sql, values = []) { this.sql = sql; this.values = values; }
    bind(...values) { return new Statement(this.sql, values); }
    async first() { return db.prepare(this.sql).get(...this.values) ?? null; }
  }

  const env = {
    CORE_DB: {
      prepare: sql => new Statement(sql),
      async batch(statements) {
        db.exec('BEGIN');
        try {
          const results = statements.map(({ sql, values }) => ({
            success: true,
            meta: { changes: db.prepare(sql).run(...values).changes },
          }));
          db.exec('COMMIT');
          return results;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      },
    },
  };
  const core = new CoreLinks(env.CORE_DB);

  function request(path = '/test-id', init, origin = 'https://short.test') {
    return worker.fetch(new Request(origin + path, init), env);
  }

  return { core, db, env, request };
}

async function expectResponse(response, status, location = null) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Content-Security-Policy'), "frame-ancestors 'none'");
  assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
  assert.equal(response.headers.get('Location'), location);
  return response;
}

test('GET uses the verified host and normalized slug, preserving only destination query and fragment', async t => {
  const { request } = fixture(t);
  await expectResponse(await request('/TEST-id?keep=2&target=ignored'), 302, originalTarget);
  await expectResponse(await request('/test-id', {}, 'https://alt.test'), 302, 'http://other-target.test/');
});

test('HEAD returns the same redirect headers without a body or database writes', async t => {
  const { db, request } = fixture(t);
  db.exec('PRAGMA query_only = ON');
  const get = await expectResponse(await request(), 302, originalTarget);
  for (let i = 0; i < 2; i++) {
    const head = await expectResponse(await request('/test-id', { method: 'HEAD' }), 302, originalTarget);
    assert.deepEqual([...head.headers], [...get.headers]);
    assert.equal(head.body, null);
  }
});

test('unknown and reserved paths return 404 while unsupported methods return 405', async t => {
  const { request } = fixture(t);
  for (const path of ['/robots.txt/', '/_/unlock/test-id', '/missing', '/test-id/', '/test%2Did', '/test-id%2Frest']) {
    await expectResponse(await request(path), 404);
  }
  const head = await expectResponse(await request('/missing', { method: 'HEAD' }), 404);
  assert.equal(head.body, null);
  const post = await expectResponse(await request('/test-id', { method: 'POST' }), 405);
  assert.equal(post.headers.get('Allow'), 'GET, HEAD');
});

test('unregistered, noncanonical and inactive hosts cannot resolve a reservation', async t => {
  const { db, request } = fixture(t);
  for (const origin of ['http://short.test', 'https://unknown.test', 'https://short.test.', 'https://short.test:8443', 'https://pending.test']) {
    await expectResponse(await request('/test-id', {}, origin), 404);
  }
  await expectResponse(await request('/test-id', { headers: { Host: 'alt.test' } }), 404);
  await expectResponse(
    await request('/test-id', { headers: { 'X-Forwarded-Host': 'short.test' } }, 'https://unknown.test'),
    404,
  );
  db.exec("UPDATE domains SET status = 'disabled' WHERE id = 'primary'");
  await expectResponse(await request(), 404);
});

test('edits and genuine Core deletion/restoration are visible; a paused link stays paused when restored', async t => {
  const { core, db, request } = fixture(t);
  const transition = (op, revision) => core.transition({
    actorId: 'fake-owner', idempotencyKey: `${op}-${revision}`,
  }, op, 'link', revision);

  await expectResponse(await request(), 302, originalTarget);
  const changedTarget = 'https://new-target.test/edited';
  db.prepare("UPDATE links SET destination_url = ?, revision = 2 WHERE id = 'link'").run(changedTarget);
  await expectResponse(await request(), 302, changedTarget);

  assert.equal((await transition('delete', 2)).status, 'deleted');
  await expectResponse(await request(), 410);
  assert.equal((await transition('restore', 3)).status, 'active');
  await expectResponse(await request(), 302, changedTarget);

  // The Admin pause route is not implemented yet; use a synthetic DB edit.
  db.exec("UPDATE links SET status = 'paused', revision = 5 WHERE id = 'link'");
  const pausedHead = await expectResponse(await request('/test-id', { method: 'HEAD' }), 410);
  assert.equal(pausedHead.body, null);
  assert.equal((await transition('delete', 5)).status, 'deleted');
  await expectResponse(await request(), 410);
  assert.equal((await transition('restore', 6)).status, 'paused');
  await expectResponse(await request(), 410);

  db.exec("UPDATE links SET status = 'active', revision = 8 WHERE id = 'link'");
  db.exec("UPDATE public_urls SET enabled = 0 WHERE id = 'url'");
  await expectResponse(await request(), 410);
});

test('a pause or destination edit between reads does not emit a stale Location', async t => {
  const { db, env, request } = fixture(t);
  const prepare = env.CORE_DB.prepare;
  let betweenReads = () => db.exec("UPDATE links SET status = 'paused', revision = 2 WHERE id = 'link'");
  env.CORE_DB.prepare = sql => {
    if (sql.includes('NOT EXISTS (SELECT 1 FROM domains')) {
      const change = betweenReads;
      betweenReads = null;
      change?.();
    }
    return prepare(sql);
  };
  await expectResponse(await request(), 503);
  await expectResponse(await request(), 410);

  db.exec("UPDATE links SET status = 'active', revision = 3 WHERE id = 'link'");
  const changedTarget = 'https://new-target.test/race';
  betweenReads = () => db.prepare("UPDATE links SET destination_url = ?, revision = 4 WHERE id = 'link'")
    .run(changedTarget);
  const head = await expectResponse(await request('/test-id', { method: 'HEAD' }), 503);
  assert.equal(head.body, null);
  await expectResponse(await request(), 302, changedTarget);
});

test('start is inclusive and expiry is exclusive, including for HEAD', async t => {
  const { db, request } = fixture(t);
  const start = 1000;
  const expiry = 2000;
  db.prepare("UPDATE links SET starts_at = ?, expires_at = ?, fallback_url = ? WHERE id = 'link'")
    .run(start, expiry, 'https://fallback.test/');
  t.mock.method(Date, 'now', () => start - 1);
  await expectResponse(await request(), 410);
  Date.now.mock.mockImplementation(() => start);
  await expectResponse(await request(), 302, originalTarget);
  Date.now.mock.mockImplementation(() => expiry - 1);
  await expectResponse(await request('/test-id', { method: 'HEAD' }), 302, originalTarget);
  Date.now.mock.mockImplementation(() => expiry);
  const expired = await expectResponse(await request('/test-id', { method: 'HEAD' }), 410);
  assert.equal(expired.body, null);
});

test('malformed or unsupported stored destinations never reach Location', async t => {
  const { db, request } = fixture(t);
  const setDestination = db.prepare("UPDATE links SET destination_url = ? WHERE id = 'link'");
  for (const target of [
    'ftp://target.test/', 'javascript:void(0)', '//target.test/', 'https://',
    'https:///target.test/', 'https://[broken', 'https://@target.test/',
    'https://user:example@target.test/', 'https://target.test/\r\n',
    'https://target.test\\path', 'https://target.test/' + 'a'.repeat(4096),
  ]) {
    setDestination.run(target);
    await expectResponse(await request(), 503);
  }
});

test('same-host and cross-host redirects are rejected, including newly registered hosts', async t => {
  const { db, request } = fixture(t);
  const setDestination = db.prepare("UPDATE links SET destination_url = ? WHERE id = 'link'");
  for (const target of [
    'https://short.test/test-id', 'http://SHORT.test.:8080/other',
    'https://alt.test/test-id', 'https://pending.test/test-id',
  ]) {
    setDestination.run(target);
    await expectResponse(await request(), 503);
  }
  setDestination.run('https://new-short.test/');
  await expectResponse(await request(), 302, 'https://new-short.test/');
  db.exec("INSERT INTO domains VALUES ('new','new-short.test','pending',0,NULL,1,1)");
  await expectResponse(await request(), 503);
});

test('unsupported query policy fails closed without Location', async t => {
  const { db, request } = fixture(t);
  db.exec("UPDATE links SET query_policy = 'merge' WHERE id = 'link'");
  const head = await expectResponse(await request('/test-id', { method: 'HEAD' }), 503);
  assert.equal(head.body, null);
});

test('source and destination-domain lookup failures produce generic 503 responses', async t => {
  const { env, request } = fixture(t);
  const originalPrepare = env.CORE_DB.prepare;
  env.CORE_DB.prepare = sql => {
    if (sql.includes('NOT EXISTS (SELECT 1 FROM domains')) throw new Error('fixture detail');
    return originalPrepare(sql);
  };
  const get = await expectResponse(await request(), 503);
  assert.doesNotMatch(await get.text(), /fixture detail|target\.test/);
  env.CORE_DB.prepare = () => ({ bind: () => ({ first: async () => { throw new Error('fixture detail'); } }) });
  const head = await expectResponse(await request('/test-id', { method: 'HEAD' }), 503);
  assert.equal(head.body, null);
});

test('service paths use only verified HTTPS domains and never expose link data', async t => {
  const { db, env, request } = fixture(t);
  db.exec('PRAGMA query_only = ON');
  for (const path of ['/', '/robots.txt']) {
    const get = await expectResponse(await request(path + '?private=query'), 200);
    const body = await get.text();
    assert.doesNotMatch(body, /target\.test|private|query/);
    if (path === '/') assert.match(body, /shoug-link/i);
    else assert.equal(body, 'User-agent: *\nDisallow: /\n');
    const head = await expectResponse(await request(path, { method: 'HEAD' }), 200);
    assert.equal(head.body, null);
    assert.deepEqual([...head.headers], [...get.headers]);
    for (const origin of ['https://unknown.test', 'https://pending.test', 'http://short.test']) {
      await expectResponse(await request(path, {}, origin), 404);
    }
    await expectResponse(await request(path, { method: 'POST' }), 405);
  }
  env.CORE_DB.prepare = () => { throw new Error('offline'); };
  await expectResponse(await request('/robots.txt'), 503);
});

test('expiry during the final read suppresses Location for GET and HEAD', async t => {
  const { db, env, request } = fixture(t);
  db.exec("UPDATE links SET expires_at = 2000 WHERE id = 'link'");
  let now = 1999;
  t.mock.method(Date, 'now', () => now);
  const prepare = env.CORE_DB.prepare;
  env.CORE_DB.prepare = sql => {
    if (sql.includes('NOT EXISTS (SELECT 1 FROM domains')) now = 2000;
    return prepare(sql);
  };
  for (const method of ['GET', 'HEAD']) {
    now = 1999;
    await expectResponse(await request('/test-id', { method }), 410);
  }
});

async function analyticsFixture(t) {
  const { db, env, core } = fixture(t);
  const domainId = '01234567-89ab-7abc-8abc-123456789abc';
  db.prepare("INSERT INTO domains VALUES (?, 'link.test', 'active',0,1,1,1)").run(domainId);
  const created = await core.create({ actorId: 'fake-owner', idempotencyKey: 'analytics' }, {
    domainId, slug: 'abc123', destinationUrl: originalTarget,
  });
  const points = [];
  env.REDIRECT_ANALYTICS = { writeDataPoint(point) { points.push(point); } };
  const fetch = (path = '/abc123', init, cf) => {
    const request = new Request('https://link.test' + path, init);
    if (cf) Object.defineProperty(request, 'cf', { value: cf });
    return worker.fetch(request, env);
  };
  return { db, env, fetch, points, created, domainId };
}

test('only opted-in, successful GETs on confirmed reservations produce events', async t => {
  const { db, env, fetch, points, created } = await analyticsFixture(t);
  for (const enabled of [undefined, false, 'false', '1', true]) {
    env.ANALYTICS_ENABLED = enabled;
    await expectResponse(await fetch(), 302, originalTarget);
  }
  env.ANALYTICS_ENABLED = 'true';
  await expectResponse(await fetch('/'), 200);
  await expectResponse(await fetch('/robots.txt'), 200);
  await expectResponse(await fetch('/missing'), 404);
  await expectResponse(await fetch('/abc123', {method:'HEAD'}), 302, originalTarget);
  await expectResponse(await fetch('/abc123', {method:'POST'}), 405);
  db.prepare("UPDATE links SET status='paused' WHERE id=?").run(created.id);
  await expectResponse(await fetch(), 410);
  db.prepare("UPDATE links SET status='active' WHERE id=?").run(created.id);
  const prepare = env.CORE_DB.prepare;
  env.CORE_DB.prepare = sql => {
    if (sql.includes('NOT EXISTS (SELECT 1 FROM domains')) {
      db.prepare('UPDATE links SET revision=revision+1 WHERE id=?').run(created.id);
    }
    return prepare(sql);
  };
  await expectResponse(await fetch(), 503);
  assert.deepEqual(points, []);
  env.CORE_DB.prepare = prepare;
  db.exec('PRAGMA query_only=ON');
  await expectResponse(await fetch(), 302, originalTarget);
  assert.equal(points.length, 1);
  assert.deepEqual(points[0].indexes, [created.id]);
  assert.equal(points[0].doubles[3], 2);
});

test('v1 sends stable IDs, coarse classifications and provider dimensions only; aliases stay distinct', async t => {
  const { db, env, fetch, points, created, domainId } = await analyticsFixture(t);
  env.ANALYTICS_ENABLED = 'true';
  env.ANALYTICS_REFERRER_DOMAINS = 'site.test, news.site.test';
  const aliasId = '01234567-89ab-7abc-8abc-123456789abd';
  db.prepare("INSERT INTO public_urls VALUES (?,?,?,'qr',0,1,1,NULL)").run(aliasId,created.id,domainId);
  const headers = {
    Referer:'https://private.news.site.test/content?private=1#fragment',
    'User-Agent':'Mozilla/5.0 (iPhone; private) Version/17.2 Mobile Safari/604.1',
    'CF-Connecting-IP':'192.0.2.123', 'CF-IPCountry':'US', Cookie:'private=value',
    Authorization:'Bearer private',
  };
  const cf = {country:'JP', regionCode:'13', city:'private', latitude:'1.12345'};
  for (const [path, id] of [['/abc123?private=1',created.publicUrlId], ['/qr',aliasId]]) {
    await expectResponse(await fetch(path, {headers}, cf), 302, originalTarget);
    const point = points.at(-1);
    assert.ok(Number.isFinite(point.doubles[1]) && point.doubles[1] >= 0);
    assert.deepEqual(point, {
      indexes:[created.id],
      blobs:[domainId,id,'JP','JP-13','ios','safari','mobile','news.site.test','unknown','unknown','unknown','1'],
      doubles:[1,point.doubles[1],302,1],
    });
  }
  assert.equal(points.length, 2);
});

test('untrusted or malformed referrers and metadata cannot inject dimensions', async t => {
  const { env, fetch, points } = await analyticsFixture(t);
  env.ANALYTICS_ENABLED = 'true';
  env.ANALYTICS_REFERRER_DOMAINS = 'news.test,192.0.2.9,localhost';
  for (const [Referer, expected] of [
    ['https://fakenews.test/?secret','other'],
    ['https://news.test.example.test/secret','other'],
    ['https://192.0.2.9/secret','unknown'],
    ['https://[2001:db8::1]/secret','unknown'],
    ['https://user:secret@news.test/','unknown'],
    ['file:///private','unknown'],
    ['https://news.test/?'+'a'.repeat(4096),'unknown'],
    ['not a URL','unknown'],
  ]) {
    const headers = {Referer, 'User-Agent':'secret', 'CF-IPCountry':'US'};
    await expectResponse(await fetch('/abc123', {headers}, {country:'private',regionCode:'secret'}),302,originalTarget);
    assert.deepEqual(points.at(-1).blobs.slice(2, 11), [
      'unknown','unknown','unknown','unknown','unknown',expected,'unknown','unknown','unknown',
    ]);
  }
  await fetch('/abc123', {headers:{'User-Agent':'ExampleBot/1.0'}});
  assert.equal(points.at(-1).blobs[10], 'likely');
  await fetch('/abc123', {}, {verifiedBotCategory:'private category'});
  assert.equal(points.at(-1).blobs[10], 'verified');
});

test('analytics missing, unavailable, rejecting, or never settling cannot change the response', {timeout:2000}, async t=>{
  const { env, fetch } = await analyticsFixture(t);
  env.ANALYTICS_ENABLED = 'true';
  let attempts = 0;
  const fail = () => {throw new Error('private provider information');};
  for (const binding of [
    undefined, {}, {writeDataPoint(){ attempts++; fail(); }},
    {async writeDataPoint(){ attempts++; fail(); }},
    {writeDataPoint(){ attempts++; return new Promise(()=>{}); }},
  ]) {
    env.REDIRECT_ANALYTICS = binding;
    const response = await expectResponse(await fetch(),302,originalTarget);
    assert.equal(await response.text(),'');
  }
  assert.equal(attempts, 3);
  Object.defineProperty(env, 'REDIRECT_ANALYTICS', {get:fail});
  await expectResponse(await fetch(),302,originalTarget);
});

test('limited analytics count successful grants only, with no confirmation form secrets or internal referral', async t=>{
  const {db,env,fetch,created,points}=await analyticsFixture(t);
  env.ANALYTICS_ENABLED='true';
  env.STRICT_LIMITS_ENABLED='true';
  env.CONFIRMATION_SECRET='11'.repeat(32);
  env.ANALYTICS_REFERRER_DOMAINS='link.test';
  db.prepare('INSERT INTO link_usage_limits VALUES (?,2,0,0,1)').run(created.id);
  assert.equal((await fetch('/abc123',{method:'HEAD'})).status,200);
  assert.equal(points.length,0);
  await expectResponse(await fetch(),302,originalTarget);
  assert.equal(points.length,1);
  assert.equal(points[0].doubles[2],302);
  db.prepare('UPDATE link_usage_limits SET requires_confirmation=1 WHERE link_id=?').run(created.id);
  const page=await fetch();
  assert.equal(page.status,200);
  const grant=/name="grant" value="([^"]+)"/.exec(await page.text())[1];
  const cookie=page.headers.get('set-cookie').split(';')[0];
  assert.equal(points.length,1);
  const send=()=>fetch('/_/continue/abc123',{method:'POST',body:'grant='+grant,headers:{
    Cookie:cookie, Origin:'https://link.test', Referer:'https://link.test/abc123',
    'Sec-Fetch-Site':'same-origin','Content-Type':'application/x-www-form-urlencoded',
  }});
  const attempts=await Promise.all([send(),send()]);
  assert.deepEqual(attempts.map(r=>r.status).sort(),[303,410]);
  assert.equal(points.length,2);
  assert.equal(points[1].doubles[2],303);
  assert.equal(points[1].blobs[7],'unknown');
  for (const secret of [cookie,grant,'abc123','link.test']) assert.ok(!JSON.stringify(points).includes(secret));
});

test('attribute a confirmed rule by stable ID only; a conflicting usage gate issues no grants',async t=>{
  const {db,env,fetch,points,created}=await analyticsFixture(t);
  env.ANALYTICS_ENABLED='true';
  env.STRICT_LIMITS_ENABLED='true';
  env.REDIRECT_RULES_ENABLED='true';
  const id='01234567-89ab-7abc-8abc-123456789abe';
  const conditions={version:1,operator:'AND',conditions:[{field:'query',operator:'equals',key:'via',value:'private'}]};
  const put=()=>db.prepare("INSERT INTO redirect_rules VALUES (?,?,'Private campaign',0,1,?,'https://other.test/private',1,1)")
    .run(id,created.id,JSON.stringify(conditions));
  put();
  await expectResponse(await fetch('/abc123?via=private'),302,'https://other.test/private');
  await expectResponse(await fetch(),302,originalTarget);
  assert.deepEqual(points.map(point=>point.blobs[8]),[id,'unknown']);
  assert.doesNotMatch(JSON.stringify(points),/private|other\.test/i);
  db.prepare("INSERT INTO link_credentials VALUES (?,1,1,?,?,1,'[]')").run(created.id,'a'.repeat(32),'b'.repeat(64));
  for (const method of ['HEAD','GET']) await expectResponse(await fetch('/abc123?via=private',{method}),503);
  assert.equal(points.length,2);
  db.prepare('DELETE FROM link_credentials WHERE link_id=?').run(created.id);
  db.prepare('INSERT INTO link_usage_limits VALUES (?,2,0,0,1)').run(created.id);
  for (const method of ['HEAD','GET']) await expectResponse(await fetch('/abc123?via=private',{method}),503);
  db.prepare('DELETE FROM redirect_rules WHERE id=?').run(id);
  const prepare=env.CORE_DB.prepare;
  env.CORE_DB.prepare=sql=>{
    if (sql.includes('UPDATE link_usage_limits')) put();
    return prepare(sql);
  };
  await expectResponse(await fetch(),410);
  assert.equal(db.prepare('SELECT used_count FROM link_usage_limits WHERE link_id=?').get(created.id).used_count,0);
  assert.equal(points.length,2);
});

test('maintenance stops public routes before storage or grant processing and resumes explicitly', async t => {
  const { env, request } = fixture(t);
  let reads = 0;
  Object.assign(env, {
    STRICT_LIMITS_ENABLED: 'true',
    PASSWORD_PROTECTION_ENABLED: 'true',
  });
  const isolated = new Proxy(env, {
    get(target, key) {
      if (key === 'CORE_DB' || key === 'ANALYTICS_DB') reads++;
      return target[key];
    },
  });
  for (const value of ['true', 'invalid', '']) {
    env.REDIRECT_MAINTENANCE = value;
    for (const [method, path] of [
      ['GET', '/'], ['GET', '/robots.txt'], ['GET', '/test-id'], ['HEAD', '/test-id'],
      ['POST', '/_/continue/test-id'], ['POST', '/_/unlock/test-id'],
    ]) {
      const input = new Request('https://short.test' + path, {
        method, body: method === 'POST' ? 'synthetic' : undefined,
      });
      const response = await worker.fetch(input, isolated);
      assert.equal(input.bodyUsed, false);
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('location'), null);
      assert.equal(response.headers.get('set-cookie'), null);
      if (method === 'HEAD') assert.equal(response.body, null);
      assert.ok(!(await response.text()).includes(originalTarget));
    }
  }
  assert.equal(reads, 0);
  env.REDIRECT_MAINTENANCE = 'false';
  const resumed = await request();
  assert.equal(resumed.status, 302);
  assert.equal(resumed.headers.get('location'), originalTarget);
});
