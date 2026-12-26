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
