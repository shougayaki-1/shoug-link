// Opt in only with an independently verified, installed Miniflare and isolated loopback.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { alias, form, primary, race, seed, submit } from './usage-fixture.mjs';

const entry = process.argv[2];
if (!entry?.startsWith('/')) throw new Error('Pass the absolute path of the installed Miniflare entry');
const { Miniflare } = await import(pathToFileURL(entry));
const migrations = new URL('../../../packages/core-db/migrations/', import.meta.url);
const mf = new Miniflare({
  host: '127.0.0.1', port: 0, cf: false, d1Persist: false, compatibilityDate: '2026-02-05',
  d1Databases: { CORE_DB: '00000000-0000-4000-8000-000000000001' },
  bindings: { STRICT_LIMITS_ENABLED: 'true', CONFIRMATION_SECRET: randomBytes(32).toString('hex') },
  modules: true, modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }],
  // The local transport sets Host to its ephemeral 127.0.0.1 port even
  // when the URL is HTTPS. Model the two synthetic edge hosts explicitly.
  scriptPath: fileURLToPath(new URL('../dist/test-entry.js', import.meta.url)),
  script: `import redirect from './index.js';
    export default { fetch(request, env) {
      const host = new URL(request.url).host;
      if (!['short.test', 'alias.test'].includes(host)) return new Response(null, { status: 404 });
      const input = new Request(request);
      input.headers.set('Host', host);
      return redirect.fetch(input, env);
    }};`,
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
  console.log(JSON.stringify({ scope: 'loopback workerd + Miniflare D1', nonConsumingHeadAndForm: true,
    grantsFrom100MixedGets: 10, grantsFrom100IdenticalPosts: 1, exhaustedAlias: 410 }));
} finally {
  await mf.dispose();
}
