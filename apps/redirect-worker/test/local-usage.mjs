// Opt in only with an independently verified, installed Miniflare and isolated loopback.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { alias, form, primary, race, seed, submit } from './usage-fixture.mjs';

const entry = process.argv[2];
if (!entry?.startsWith('/')) throw new Error('Pass the absolute path of the installed Miniflare entry');
const { Miniflare } = await import(pathToFileURL(entry));
const migrations = new URL('../../../packages/core-db/migrations/', import.meta.url);
const dist = new URL('../dist/', import.meta.url);
const verifier = new URL('../../../packages/core-db/dist/password.js', import.meta.url);
const { createVerifier } = await import(verifier);
const workerModules = await Promise.all((await readdir(dist)).filter(path => path.endsWith('.js')).map(async path =>
  ({ type: 'ESModule', path, contents: await readFile(new URL(path, dist), 'utf8') })));
const mf = new Miniflare({
  host: '127.0.0.1', port: 0, cf: false, d1Persist: false, compatibilityDate: '2026-02-05',
  d1Databases: { CORE_DB: '00000000-0000-4000-8000-000000000001' },
  bindings: { PASSWORD_PROTECTION_ENABLED: 'true', STRICT_LIMITS_ENABLED: 'true', CONFIRMATION_SECRET: randomBytes(32).toString('hex') },
  // The local transport sets Host to its ephemeral 127.0.0.1 port even
  // when the URL is HTTPS. Model the two synthetic edge hosts explicitly.
  modules: [{ type: 'ESModule', path: 'test-entry.js', contents: `import redirect from './index.js';
    export default { fetch(request, env) {
      const host = new URL(request.url).host;
      if (!['short.test', 'alias.test'].includes(host)) return new Response(null, { status: 404 });
      const input = new Request(request);
      input.headers.set('Host', host);
      return redirect.fetch(input, env);
    }};` }, ...workerModules,
    { type: 'ESModule', path: '@shoug-link/core-db/password', contents: await readFile(verifier, 'utf8') }],
});
try {
  const db = await mf.getD1Database('CORE_DB');
  for (const file of (await readdir(migrations)).sort()) {
    const sql = (await readFile(new URL(file, migrations), 'utf8')).replace(/^--.*$/gm, '').trim();
    await db.batch(sql.split(/\n(?=CREATE |ALTER TABLE )/).map(q => db.prepare(q)));
  }
  await db.batch(seed.map(q => db.prepare(q)));
  const request = (url, init) => mf.dispatchFetch(url, { ...init, redirect: 'manual' });
  const used = async () => (await db.prepare('SELECT used_count FROM link_usage_limits').first()).used_count;
  assert.equal((await request(primary, { method: 'HEAD' })).status, 200);
  assert.equal(await used(), 0);
  await race(i => request(i % 2 ? primary : alias), 302, 10);
  assert.equal(await used(), 10);
  await db.batch([
    db.prepare('UPDATE links SET revision = revision + 1'),
    db.prepare('UPDATE link_usage_limits SET max_count = 1, used_count = 0, requires_confirmation = 1'),
  ]);
  const init = await form(await request(primary));
  assert.equal(await used(), 0);
  await race(() => request(submit, init), 303, 1);
  assert.equal(await used(), 1);
  assert.equal((await request(alias)).status, 410);
  const password = randomBytes(32).toString('hex');
  const record = await createVerifier(password);
  await db.batch([
    db.prepare('UPDATE links SET revision = revision + 1'),
    db.prepare('UPDATE link_usage_limits SET used_count = 0'),
    db.prepare(`INSERT INTO link_credentials (link_id,credential_revision,hash_version,salt,password_hash,updated_at)
      VALUES ('link',3,1,?,?,1)`).bind(record.salt, record.password_hash),
  ]);
  const gatedHead = await request(alias, { method: 'HEAD' });
  assert.equal(gatedHead.status, 200);
  assert.equal(gatedHead.headers.get('Location'), null);
  const gate = await form(await request(primary));
  assert.equal(await used(), 0);
  gate.body += '&password=' + password + '&confirm=yes';
  const result = await request('https://short.test/_/unlock/sample', gate);
  assert.equal(result.status, 303);
  assert.equal(await used(), 1);
  assert.equal((await request(alias)).status, 410);
  // One shared slot remains across both aliases. Reserve it with two
  // independently issued forms containing the same valid synthetic password.
  const reservations = Array.from({ length: 4 }, () => ({ at: Date.now(), nonce: randomBytes(32).toString('hex') }));
  await db.batch([
    db.prepare('UPDATE links SET revision = revision + 1'),
    db.prepare('UPDATE link_usage_limits SET max_count=3,used_count=0,requires_confirmation=0'),
    db.prepare('UPDATE link_credentials SET attempts_json=?').bind(JSON.stringify(reservations)),
  ]);
  const first = await form(await request(primary)), second = await form(await request(alias));
  second.headers.Origin = new URL(alias).origin;
  for (const candidate of [first, second]) candidate.body += '&password=' + password;
  const replies = await Promise.all([
    request('https://short.test/_/unlock/sample', first), request('https://alias.test/_/unlock/other', second),
  ]);
  assert.deepEqual(replies.map(r => r.status).sort(), [303, 429]);
  assert.equal(replies.find(r => r.status === 429).headers.get('Location'), null);
  assert.equal(await used(), 1);
  assert.equal((await db.prepare('SELECT json_array_length(attempts_json) n FROM link_credentials').first()).n, 5);
  console.log(JSON.stringify({ scope: 'loopback workerd + Miniflare D1', nonConsumingHeadAndForm: true,
    grantsFrom100MixedGets: 10, grantsFrom100IdenticalPosts: 1, exhaustedAlias: 410, protectedConfirmation: 303, sharedBudget: [303, 429] }));
} finally {
  await mf.dispose();
}
