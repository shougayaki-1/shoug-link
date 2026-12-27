import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createVerifier, normalizedPassword, verifyPassword } from '@shoug-link/core-db/password';
import worker from '../dist/index.js';
import { alias, destination, form, primary, seed, submit } from './usage-fixture.mjs';

const input = randomBytes(18).toString('hex') + ' +&=用';
const stored = await createVerifier(input);
const unlock = 'https://short.test/_/unlock/sample';
const unlockAlias = 'https://alias.test/_/unlock/other';

function setup(t, limit = null, confirm = limit === 1) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const migrations = new URL('../../../packages/core-db/migrations/', import.meta.url);
  for (const file of readdirSync(migrations).sort()) db.exec(readFileSync(new URL(file, migrations), 'utf8'));
  for (const sql of seed) db.exec(sql);
  if (!limit) db.exec('DELETE FROM link_usage_limits');
  else db.prepare('UPDATE link_usage_limits SET max_count=?,requires_confirmation=?').run(limit, Number(confirm));
  const protect = () => db.prepare(`INSERT INTO link_credentials
    (link_id,credential_revision,hash_version,salt,password_hash,updated_at) VALUES ('link',1,1,?,?,1)`)
    .run(stored.salt, stored.password_hash);
  protect();
  const attempts = () => db.prepare('SELECT json_array_length(attempts_json) n FROM link_credentials').get().n;
  const used = () => db.prepare('SELECT used_count FROM link_usage_limits').get()?.used_count;
  const hooks = {};
  const env = { STRICT_LIMITS_ENABLED: 'true', PASSWORD_PROTECTION_ENABLED: 'true',
    CONFIRMATION_SECRET: randomBytes(32).toString('hex'),
    CORE_DB: { prepare(sql) {
      hooks.before?.(sql);
      return { bind: (...args) => ({ async first() { return db.prepare(sql).get(...args) ?? null; } }) };
    } },
  };
  const visit = (url = primary, init) => worker.fetch(new Request(url, init), env);
  const challenge = async (url = primary, password = input) => {
    const response = await visit(url);
    const html = await response.clone().text();
    assert.match(html, /<input type="password"/);
    assert.ok(!html.includes(input) && !html.includes(stored.salt) && !html.includes(stored.password_hash));
    assert.equal(html.includes('name="confirm"'), confirm);
    const init = await form(response);
    init.headers.Origin = new URL(url).origin;
    init.body += '&password=' + encodeURIComponent(password) + (confirm ? '&confirm=yes' : '');
    return init;
  };
  return { db, env, visit, challenge, protect, attempts, used, hooks };
}

async function check(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Location'), status === 303 ? destination : null);
  assert.equal(response.headers.get('Set-Cookie'), null);
  assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.doesNotMatch(await response.text(), /away\.test|Private title|grant|credential/i);
}

test('independent salts, NFC input, fixed parameters and version checks', async () => {
  const other = await createVerifier(input);
  assert.notEqual(stored.salt, other.salt);
  assert.notEqual(stored.password_hash, other.password_hash);
  assert.equal(await verifyPassword(input, other), true);
  assert.equal(normalizedPassword(input + 'e\u0301'), input + 'é');
  for (const invalid of ['', ' '.repeat(16), 'x'.repeat(14), 'x'.repeat(129), input + '\n', input + '\u0085', input + '\ud800']) {
    assert.equal(normalizedPassword(invalid), null);
  }
  await assert.rejects(verifyPassword(input, { ...stored, hash_version: 0 }), /Unsupported/);
});

test('bounded forms accept long decomposed Japanese input up to the normalized limit', async t => {
  const { db, challenge, visit } = setup(t);
  const decomposed = randomBytes(8).toString('hex') + 'か\u3099'.repeat(112);
  const canonical = decomposed.normalize('NFC');
  assert.equal(Array.from(canonical).length, 128);
  const verifier = await createVerifier(canonical);
  db.exec('UPDATE links SET revision=2');
  db.prepare('UPDATE link_credentials SET credential_revision=2,salt=?,password_hash=?')
    .run(verifier.salt, verifier.password_hash);
  const init = await challenge(primary, decomposed);
  assert.ok(init.body.length > 2048);
  await check(await visit(unlock, init), 303);
});

test('access is closed by default, HEAD has no Location, and aliases require their own challenge', async t => {
  const { env, db, visit, challenge, attempts } = setup(t);
  env.PASSWORD_PROTECTION_ENABLED = undefined;
  await check(await visit(), 503);
  await check(await visit(alias, { method: 'HEAD' }), 503);
  await check(await visit(unlock, { method: 'POST' }), 405);
  env.PASSWORD_PROTECTION_ENABLED = 'true';
  db.exec('PRAGMA query_only = ON');
  const head = await visit(alias, { method: 'HEAD' });
  assert.equal(head.body, null);
  await check(head, 200);
  const init = await challenge();
  assert.equal(attempts(), 0);
  await check(await visit(unlock, init), 503);
  db.exec('PRAGMA query_only = OFF');
  await check(await visit(submit, init), 400);
  await check(await visit(unlockAlias, { ...init, headers: { ...init.headers, Origin: 'https://alias.test' } }), 400);
  assert.equal(attempts(), 0);
  const aliasForm = await challenge(alias);
  await check(await visit(unlockAlias, aliasForm), 303);
  await check(await visit(unlockAlias, aliasForm), 429);
  assert.equal(attempts(), 1);
  await challenge();
});

test('a protected one-use link requires password and explicit consent in a single submission', async t => {
  const { env, visit, challenge, used, attempts } = setup(t, 1);
  env.STRICT_LIMITS_ENABLED = undefined;
  await check(await visit(), 503);
  env.STRICT_LIMITS_ENABLED = 'true';
  const init = await challenge();
  await check(await visit(unlock, { ...init, body: init.body.replace('&confirm=yes', '') }), 400);
  await check(await visit(unlock, { ...init, body: init.body + '&password=duplicate' }), 400);
  await check(await visit(unlock, { ...init, body: init.body + 'x'.repeat(4801) }), 400);
  await check(await visit(unlock, { ...init, headers: { ...init.headers, Origin: 'null' } }), 400);
  await check(await visit(unlock, { ...init, headers: { ...init.headers, Cookie: '' } }), 400);
  assert.equal(attempts(), 0);
  await check(await visit(unlock, await challenge(primary, randomBytes(24).toString('hex'))), 400);
  assert.equal(attempts(), 1);
  assert.equal(used(), 0);
  const [first, replay] = await Promise.all([visit(unlock, init), visit(unlock, init)]);
  assert.deepEqual([first.status, replay.status].sort(), [303, 429]);
  assert.equal(used(), 1);
  assert.equal(attempts(), 2);
  await check(await visit(alias), 410);
  await check(await visit(alias, { method: 'HEAD' }), 410);
  await check(await visit(unlock, init), 410);
});

test('only explicit consent is invalidated by another grant below the limit', async t => {
  for (const consent of [true, false]) {
    const { visit, challenge, used, attempts } = setup(t, 3, consent);
    const first = await challenge(), second = await challenge(alias);
    await check(await visit(unlock, first), 303);
    await check(await visit(unlockAlias, second), consent ? 400 : 303);
    assert.equal(used(), consent ? 1 : 2);
    assert.equal(attempts(), consent ? 1 : 2);
    if (!consent) await check(await visit(unlockAlias, second), 429);
  }
});

test('the rolling D1 budget applies across aliases and locations before hashing, with bounded replay records', async t => {
  const { db, visit, challenge, used, attempts } = setup(t, 6);
  const now = Date.now();
  // Preload synthetic reservations rather than sending guesses. Only one
  // budget slot remains across two different, correctly authenticated forms.
  const prior = Array.from({ length: 4 }, () => ({ at: now, nonce: randomBytes(32).toString('hex') }));
  const write = db.prepare('UPDATE link_credentials SET attempts_json=?');
  write.run(JSON.stringify(prior));
  const primaryForm = await challenge(), aliasForm = await challenge(alias);
  const responses = await Promise.all([visit(unlock, primaryForm), visit(unlockAlias, aliasForm)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [303, 429]);
  const denied = responses.find(r => r.status === 429);
  assert.equal(denied.headers.get('Retry-After'), '60');
  assert.equal(denied.headers.get('Location'), null);
  assert.equal(used(), 1);
  assert.equal(attempts(), 5);
  const expired = prior.map(attempt => ({ ...attempt, at: now - 310000 }));
  write.run(JSON.stringify(expired));
  await check(await visit(unlock, await challenge()), 303);
  assert.equal(used(), 2);
  assert.equal(attempts(), 1);
  const saved = JSON.parse(db.prepare('SELECT attempts_json FROM link_credentials').get().attempts_json);
  assert.deepEqual(Object.keys(saved[0]).sort(), ['at', 'nonce']);
});

test('ordinary redirects cannot bypass a credential installed after lookup, including a limited grant', async t => {
  for (const limit of [null, 3]) {
    const { db, visit, hooks, protect, used } = setup(t, limit);
    db.exec('DELETE FROM link_credentials');
    hooks.before = sql => {
      if (sql.includes('AS confirmed') || sql.includes('UPDATE link_usage_limits')) protect();
    };
    await check(await visit(), limit ? 410 : 503);
    if (limit) assert.equal(used(), 0);
  }
});

test('a credential change during verification prevents stale redirect and does not consume a limited visit', async t => {
  for (const limit of [null, 3]) {
    const { db, visit, hooks, challenge, used } = setup(t, limit);
    const init = await challenge();
    hooks.before = sql => {
      if (sql.includes('AS confirmed') || sql.includes('UPDATE link_usage_limits')) {
        db.exec('UPDATE link_credentials SET credential_revision=2');
      }
    };
    await check(await visit(unlock, init), limit ? 410 : 503);
    if (limit) assert.equal(used(), 0);
  }
});

test('expired challenges, removed protection, missing keys and unsupported stored settings stay closed', async t => {
  const { db, env, visit, challenge, attempts, used } = setup(t, 1);
  const init = await challenge();
  const later = Date.now() + 301000;
  t.mock.method(Date, 'now', () => later);
  await check(await visit(unlock, init), 400);
  Date.now.mock.restore();
  const key = env.CONFIRMATION_SECRET;
  env.CONFIRMATION_SECRET = undefined;
  await check(await visit(), 503);
  await check(await visit(unlock, init), 503);
  env.CONFIRMATION_SECRET = key;
  assert.throws(() => db.exec("UPDATE link_credentials SET salt=lower(hex(randomblob(16)))"), /revision must advance/);
  db.exec('PRAGMA ignore_check_constraints=ON; UPDATE link_credentials SET hash_version=2, credential_revision=2; UPDATE links SET revision=2');
  await check(await visit(), 503);
  assert.equal(attempts(), 0);
  db.exec('DELETE FROM link_credentials');
  await check(await visit(unlock, init), 400);
  assert.equal(used(), 0);
});
