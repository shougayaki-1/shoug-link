import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import worker from '../dist/index.js';
import { alias, destination, form, primary, race, seed, submit } from './usage-fixture.mjs';

function fixture(t, max = 10, confirm = max === 1) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const migrations = new URL('../../../packages/core-db/migrations/', import.meta.url);
  for (const file of readdirSync(migrations).sort()) db.exec(readFileSync(new URL(file, migrations), 'utf8'));
  for (const sql of seed) db.exec(sql);
  db.prepare('UPDATE link_usage_limits SET max_count = ?, requires_confirmation = ?').run(max, Number(confirm));
  const hooks = {};
  const env = {
    STRICT_LIMITS_ENABLED: 'true',
    CONFIRMATION_SECRET: randomBytes(32).toString('hex'),
    CORE_DB: {
      prepare: sql => ({ bind: (...values) => ({ async first() {
        hooks.before?.(sql);
        const result = db.prepare(sql).get(...values) ?? null;
        hooks.after?.(sql, result);
        return result;
      } }) }),
    },
  };
  const request = (url = primary, init) => worker.fetch(new Request(url, init), env);
  const used = () => db.prepare('SELECT used_count FROM link_usage_limits').get().used_count;
  return { db, env, request, used, hooks };
}

async function expect(response, status, location = null) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Location'), location);
  assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(response.headers.get('Set-Cookie'), null);
  assert.doesNotMatch(await response.text(), /away\.test|Private title|grant|database|limit/i);
}

test('schema rejects unsafe counters, missing confirmations for one-use, and missing links', t => {
  const { db } = fixture(t);
  for (const update of [
    'max_count = 0', 'max_count = 1', 'max_count = 2.5', 'max_count = 9007199254740992',
    'used_count = -1', 'used_count = 0.25', 'used_count = 9007199254740992',
    'requires_confirmation = 2', 'updated_at = -1', "link_id = 'unknown'",
  ]) assert.throws(() => db.exec('UPDATE link_usage_limits SET ' + update), /constraint failed/);
});

test('limits remain closed by default, even for aliases and a missing or invalid confirmation key', async t => {
  const { request, env, db, used } = fixture(t, 1);
  for (const flag of [undefined, 'false', '1', 'True']) {
    env.STRICT_LIMITS_ENABLED = flag;
    await expect(await request(), 503);
    await expect(await request(alias, { method: 'HEAD' }), 503);
    await expect(await request(submit, { method: 'POST' }), 405);
  }
  env.STRICT_LIMITS_ENABLED = 'true';
  for (const key of [undefined, '', 'f'.repeat(63), 'x'.repeat(64)]) {
    env.CONFIRMATION_SECRET = key;
    await expect(await request(alias), 503);
    await expect(await request(submit, { method: 'POST' }), 503);
  }
  assert.equal(used(), 0);
  db.exec('DELETE FROM link_usage_limits');
  await expect(await request(), 302, destination);
  await expect(await request(submit, { method: 'POST' }), 400);
  db.exec('DROP TABLE link_usage_limits');
  await expect(await request(), 503);
});

test('100 primary and alias GETs share 10 grants, with non-consuming HEAD and no unlimited fallthrough', async t => {
  const { request, db, used } = fixture(t);
  db.exec('PRAGMA query_only = ON');
  for (const url of [primary, alias]) {
    const head = await request(url, { method: 'HEAD' });
    assert.equal(head.body, null);
    await expect(head, 200);
  }
  await expect(await request(submit, { method: 'POST' }), 400);
  await expect(await request(), 503);
  db.exec('PRAGMA query_only = OFF');
  assert.equal(used(), 0);
  await race(i => request(i % 2 ? primary + '?drop=1' : alias), 302, 10);
  assert.equal(used(), 10);
  assert.equal(db.prepare('SELECT revision FROM links').get().revision, 1);
  db.exec('UPDATE link_usage_limits SET max_count = 5');
  await expect(await request(), 410);
  await expect(await request(alias, { method: 'HEAD' }), 410);
  assert.equal(used(), 10);
});

test('one-use form, reload and HEAD are read-only, and 100 identical POSTs issue exactly one 303', async t => {
  const { request, db, used } = fixture(t, 1);
  db.exec('PRAGMA query_only = ON');
  const head = await request(primary, { method: 'HEAD' });
  assert.equal(head.body, null);
  await expect(head, 200);
  const response = await request('https://short.test/SAMPLE?drop=1');
  assert.equal(response.headers.get('Referrer-Policy'), 'strict-origin');
  assert.match(response.headers.get('Content-Security-Policy'), /default-src 'none'; base-uri 'none'; frame-ancestors 'none'/);
  const init = await form(response);
  const reload = await form(await request(primary, { headers: { Cookie: init.headers.Cookie } }));
  assert.notEqual(reload.body, init.body);
  assert.equal(reload.headers.Cookie, init.headers.Cookie);
  assert.equal(used(), 0);
  db.exec('PRAGMA query_only = OFF');
  await race(() => request(submit, init), 303, 1);
  assert.equal(used(), 1);
  await expect(await request(submit, reload), 410);
  await expect(await request(alias), 410);
  await expect(await request(primary, { method: 'HEAD' }), 410);
});

test('confirmation requires a matching signed form, cookie, origin, request metadata and URL', async t => {
  const { request, env, used } = fixture(t, 1);
  const init = await form(await request());
  const other = await form(await request());
  const withHeaders = extras => ({ ...init, headers: { ...init.headers, ...extras } });
  for (const headers of [
    { Cookie: '' }, { Cookie: other.headers.Cookie }, { Cookie: init.headers.Cookie + '; ' + init.headers.Cookie },
    { Origin: 'null' }, { Origin: 'https://elsewhere.test' }, { 'Sec-Fetch-Site': 'same-site' },
    { 'Sec-Fetch-Site': '' }, { 'Content-Type': 'text/plain' }, { 'Content-Encoding': 'gzip' },
  ]) await expect(await request(submit, withHeaders(headers)), 400);
  for (const body of ['', 'grant=bad', init.body + '&' + init.body, init.body + '\n',
    init.body + 'a'.repeat(200), init.body.replace(/.$/, c => c === '0' ? '1' : '0')]) {
    await expect(await request(submit, { ...init, body }), 400);
  }
  await expect(await request(submit + '?drop=1', init), 400);
  await expect(await request('https://alias.test/_/continue/other', withHeaders({ Origin: 'https://alias.test' })), 400);
  await expect(await request(primary, init), 405);
  await expect(await request(submit), 404);
  env.CONFIRMATION_SECRET = randomBytes(32).toString('hex');
  await expect(await request(submit, init), 400);
  assert.equal(used(), 0);
});

test('signed forms expire in five minutes and become stale after edits or a successful grant', async t => {
  const { db, request, used } = fixture(t, 2, true);
  const before = Date.now();
  t.mock.method(Date, 'now', () => before);
  const stale = await form(await request());
  Date.now.mock.mockImplementation(() => before + 300000);
  await expect(await request(submit, stale), 400);
  Date.now.mock.mockImplementation(() => before);
  db.exec('UPDATE links SET revision = revision + 1');
  await expect(await request(submit, stale), 400);
  assert.equal(used(), 0);
  const init = await form(await request());
  await expect(await request(submit, init), 303, destination);
  await expect(await request(submit, init), 400);
  assert.equal(used(), 1);
  await expect(await request(submit, await form(await request())), 303, destination);
  assert.equal(used(), 2);
});

test('atomic grant rechecks domain, alias, revision, destination, time window and counter settings', async t => {
  const { db, request, hooks, used } = fixture(t);
  for (const sql of [
    "UPDATE domains SET status = 'disabled' WHERE id = 'two'",
    "UPDATE public_urls SET enabled = 0 WHERE id = 'second'",
    "UPDATE links SET status = 'paused'",
    "UPDATE links SET destination_url = 'https://different.test/'",
    "UPDATE links SET query_policy = 'merge'",
    'UPDATE links SET revision = 2',
    'UPDATE links SET starts_at = 9007199254740991',
    'UPDATE links SET expires_at = 1',
    'UPDATE link_usage_limits SET max_count = 9',
    'UPDATE link_usage_limits SET requires_confirmation = 1',
    "INSERT INTO domains VALUES ('new','away.test','pending',0,NULL,1,1)",
  ]) {
    db.exec('SAVEPOINT before_race');
    hooks.before = statement => {
      if (statement.includes('UPDATE link_usage_limits')) db.exec(sql);
    };
    await expect(await request(alias), 410);
    assert.equal(used(), 0);
    db.exec('ROLLBACK TO before_race; RELEASE before_race');
  }
  hooks.before = undefined;
  await expect(await request(alias), 302, destination);
  assert.equal(used(), 1);
});

test('normal redirects cannot skip a newly imposed limit between lookup and final read', async t => {
  const { db, request, hooks, used } = fixture(t);
  db.exec('DELETE FROM link_usage_limits');
  hooks.before = sql => {
    if (sql.includes('SELECT 1 AS confirmed')) db.exec(seed.at(-1));
  };
  await expect(await request(), 503);
  assert.equal(used(), 0);
  await expect(await request(), 302, destination);
  assert.equal(used(), 1);
});

test('paused, expired, future and malformed links never receive a grant or fallback', async t => {
  const { db, request, used } = fixture(t);
  db.exec("UPDATE links SET fallback_url = 'https://away.test/fallback'; PRAGMA ignore_check_constraints = ON");
  for (const [sql, status] of [
    ["UPDATE links SET status = 'paused'", 410],
    ['UPDATE links SET expires_at = 1', 410],
    ['UPDATE links SET starts_at = 9007199254740991', 410],
    ["UPDATE links SET destination_url = 'https://short.test./sample'", 410],
    ["UPDATE links SET destination_url = 'javascript:void(0)'", 503],
    ['UPDATE link_usage_limits SET requires_confirmation = 2', 503],
    ['UPDATE link_usage_limits SET max_count = 1, requires_confirmation = 0', 503],
  ]) {
    db.exec('SAVEPOINT unavailable');
    db.exec(sql);
    await expect(await request(alias), status);
    assert.equal(used(), 0);
    db.exec('ROLLBACK TO unavailable; RELEASE unavailable');
  }
});

test('lost D1 responses and expiry after the write never disclose Location or refund a grant', async t => {
  const { request, db, hooks, used } = fixture(t, 1);
  const init = await form(await request());
  hooks.after = sql => {
    if (sql.includes('UPDATE link_usage_limits')) throw new Error('database disconnected');
  };
  await expect(await request(submit, init), 503);
  assert.equal(used(), 1);
  await expect(await request(submit, init), 410);
  const now = Date.now();
  const expiry = now + 60000;
  db.prepare('UPDATE links SET revision = 2, expires_at = ?').run(expiry);
  db.exec('UPDATE link_usage_limits SET max_count = 2, requires_confirmation = 0');
  t.mock.method(Date, 'now', () => now);
  hooks.after = sql => {
    if (sql.includes('UPDATE link_usage_limits')) Date.now.mock.mockImplementation(() => expiry);
  };
  await expect(await request(), 410);
  assert.equal(used(), 2);
});
