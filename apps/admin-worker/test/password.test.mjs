import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { createAdminClient } from '@shoug-link/admin-sdk';
import { createExternalAdminApi, createInternalAdminApi, openapi } from '../dist/index.js';
import redirect from '../../redirect-worker/dist/index.js';
import { form } from '../../redirect-worker/test/usage-fixture.mjs';
import { setup, config, getKey, assertion, hostname, secondary } from './fixture.mjs';

const permissions = ['links:read','links:create','links:update','links:delete','links:restore','links:password'];
const destinationUrl = 'https://destination.test/article';
const once = { maxCount: 1, requiresConfirmation: true };
const write = (row, idempotencyKey) => ({ ifMatch: row.etag, idempotencyKey });
const secret = () => randomBytes(32).toString('hex');
const failed = (status, code) => err => err.failure?.problem?.status === status &&
  (!code || err.failure.problem.code === code);
const externalHeaders = { authorization: 'Bearer synthetic', 'cf-access-jwt-assertion': assertion };

function fixture(t, options = {}) {
  const source = setup(t, { permissions, ...options });
  const { db, binding } = source;
  const enabled = { ...config, strictLimitsEnabled: true, passwordProtectionEnabled: true, passwordIntentSecret: secret() };
  const app = createExternalAdminApi(enabled, binding, getKey);
  const api = createAdminClient({
    origin: config.origin, accessToken: async () => 'synthetic',
    transport(request) {
      request.headers.set('cf-access-jwt-assertion', assertion);
      return app.fetch(request);
    },
  });
  const env = { CORE_DB: binding, STRICT_LIMITS_ENABLED: 'true', PASSWORD_PROTECTION_ENABLED: 'true', CONFIRMATION_SECRET: secret() };
  const visit = (url, init) => redirect.fetch(new Request(url, init), env);
  const tables = ['links','public_urls','link_usage_limits','link_versions','audit_logs','outbox_events','idempotency_keys'];
  const serialized = () => JSON.stringify(tables.map(table => db.prepare('SELECT * FROM ' + table).all()));
  const credential = () => db.prepare('SELECT * FROM link_credentials').get();
  return { ...source, api, visit, serialized, credential, enabled, app };
}

test('protected creation is atomic with a one-use URL, replay-safe and secret-free outside its verifier', async t => {
  const { api, db, visit, serialized, credential, enabled } = fixture(t);
  const input = { destinationUrl, password: secret(), usageLimit: once };
  const create = () => api.createLink(input, 'create');
  const before = serialized();
  db.exec('CREATE TRIGGER skip_protection BEFORE INSERT ON link_credentials BEGIN SELECT RAISE(IGNORE); END');
  await assert.rejects(create(), failed(500));
  assert.equal(serialized(), before);
  assert.equal(credential(), undefined);
  db.exec('DROP TRIGGER skip_protection');
  const [link, replay] = await Promise.all([create(), create()]);
  assert.deepEqual(link, replay);
  assert.equal(link.passwordProtected, true);
  const status = await api.getLinkPasswordStatus(link.id);
  assert.deepEqual(status, { linkId: link.id, revision: 1, etag: link.etag, passwordProtected: true });
  const stored = credential();
  assert.equal(stored.credential_revision, 1);
  assert.equal(stored.hash_version, 1);
  const copies = serialized() + JSON.stringify([link, await api.getLink(link.id), await api.getLinkVersion(link.id, 1)]);
  for (const sensitive of [input.password, stored.salt, stored.password_hash, enabled.passwordIntentSecret,
    createHash('sha256').update(input.password).digest('hex')]) assert.ok(!copies.includes(sensitive));
  assert.ok(!JSON.stringify(stored).includes(input.password));
  await assert.rejects(api.createLink({ ...input, password: secret() }, 'create'), failed(409, 'idempotency_conflict'));
  await assert.rejects(api.createLink({ destinationUrl, usageLimit: once }, 'create'), failed(409));
  await assert.rejects(api.duplicateLink(link.id, write(link, 'copy')), failed(409, 'password_restricted'));
  const init = await form(await visit(link.shortUrl));
  const path = 'https://short.test/_/unlock/' + link.slug;
  init.body += '&password=' + encodeURIComponent(input.password) + '&confirm=yes';
  assert.equal((await visit(path, init)).status, 303);
  assert.equal((await api.getUsageLimit(link.id)).usedCount, 1);
  assert.equal((await visit(link.shortUrl)).status, 410);
});

test('rotation invalidates open forms, aliases share protection, trash and version restore never change credentials', async t => {
  const { api, credential, serialized, visit } = fixture(t);
  const link = await api.createLink({ destinationUrl }, 'create');
  const { id } = link;
  const alias = await api.createLinkAlias(id, { domainId: secondary, slug: 'alternate' }, write(link, 'alias'));
  assert.equal((await api.getLinkPasswordStatus(id)).passwordProtected, false);
  const password = secret();
  const set = () => api.setLinkPassword(id, { password }, write(alias, 'enroll'));
  const [a, b] = await Promise.all([set(), set()]);
  assert.deepEqual(a, b);
  assert.equal(a.passwordProtected, true);
  const first = credential();
  const original = await form(await visit(link.shortUrl));
  original.body += '&password=' + password;
  const challengeUrl = 'https://short.test/_/unlock/' + link.slug;
  const update = await api.setLinkPassword(id, { password }, write(a, 'rotate'));
  assert.equal(credential().credential_revision, update.revision);
  assert.ok(credential().salt !== first.salt && credential().password_hash !== first.password_hash);
  assert.equal((await visit(challengeUrl, original)).status, 400);
  assert.equal(credential().attempts_json, '[]');
  await assert.rejects(api.setLinkPassword(id, { password: secret() }, write(alias, 'enroll')), failed(409));
  await assert.rejects(api.removeLinkPassword(id, write(a, 'stale')), failed(412));
  await assert.rejects(api.duplicateLink(id, write(update, 'copy')), failed(409, 'password_restricted'));
  const restored = await api.restoreLinkVersion(id, 1, write(update, 'initial'));
  const deleted = await api.deleteLink(id, write(restored, 'trash'));
  await assert.rejects(api.removeLinkPassword(id, write(deleted, 'blocked')), failed(409));
  const live = await api.restoreLink(id, write(deleted, 'recover'));
  assert.equal(credential().credential_revision, update.revision);
  assert.equal((await visit(alias.alias.shortUrl)).status, 200);
  const remove = () => api.removeLinkPassword(id, write(live, 'release'));
  const released = await remove();
  assert.equal(released.passwordProtected, false);
  assert.deepEqual(await remove(), released);
  assert.equal(credential(), undefined);
  await assert.rejects(api.removeLinkPassword(id, write(released, 'missing')), failed(404));
  await api.restoreLinkVersion(id, update.revision, write(released, 'historical'));
  assert.deepEqual(await set(), a);
  assert.equal((await api.getLinkPasswordStatus(id)).passwordProtected, false);
  assert.equal((await visit(alias.alias.shortUrl)).status, 302);
  assert.ok(!serialized().includes(password));
});

test('disabled and incomplete configurations refuse password writes, reads and replay without public fallback', async t => {
  const { api, binding, post, get, enabled, serialized } = fixture(t);
  const input = { destinationUrl, password: secret() };
  assert.equal((await post(input)).status, 503);
  const link = await api.createLink(input, 'new');
  const path = '/links/' + link.id + '/password';
  assert.equal((await get(path)).status, 503);
  const before = serialized();
  for (const passwordIntentSecret of [undefined, 'bad']) {
    const app = createExternalAdminApi({ ...enabled, passwordIntentSecret }, binding, getKey);
    assert.equal((await app.request(hostname + path, { headers: externalHeaders, method: 'DELETE' })).status, 503);
  }
  const rotated = createExternalAdminApi({ ...enabled, passwordIntentSecret: secret() }, binding, getKey);
  const response = await rotated.request(hostname + '/links', { method: 'POST', body: JSON.stringify(input),
    headers: { ...externalHeaders, 'Content-Type': 'application/json', 'Idempotency-Key': 'new' } });
  assert.equal(response.status, 409);
  const unavailable = await redirect.fetch(new Request(link.shortUrl), { CORE_DB: binding });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('Location'), null);
  assert.equal(serialized(), before);
});

test('permission checked again inside batch and on replay, including initial protection', async t => {
  let revoke = false;
  const { api, serialized, credential } = fixture(t, { beforeBatch(db) {
    if (revoke) db.exec("DELETE FROM principal_permissions WHERE permission='links:password'");
  } });
  const input = { destinationUrl, password: secret() };
  const link = await api.createLink(input, 'new');
  const before = serialized();
  revoke = true;
  await assert.rejects(api.removeLinkPassword(link.id, write(link, 'deny')), failed(403));
  await assert.rejects(api.createLink(input, 'new'), failed(403));
  await assert.rejects(api.createLink(input, 'another'), failed(403));
  await assert.rejects(api.setLinkPassword(link.id, { password: secret() }, write(link, 'set')), failed(403));
  assert.equal((await api.getLinkPasswordStatus(link.id)).passwordProtected, true);
  assert.equal(credential().credential_revision, 1);
  assert.equal(serialized(), before);
});

test('suppressed credential mutation or late outbox failure rolls back every effect and CAS', async t => {
  const { api, db, serialized, credential } = fixture(t);
  const link = await api.createLink({ destinationUrl, password: secret() }, 'new');
  const original = credential();
  const before = serialized();
  for (const [action, table, error] of [
    ['UPDATE','link_credentials','IGNORE'], ['DELETE','link_credentials','IGNORE'], ['INSERT','outbox_events',"ABORT,'late failure'"],
  ]) {
    db.exec(`CREATE TRIGGER stop_change BEFORE ${action} ON ${table} BEGIN SELECT RAISE(${error}); END`);
    const attempt = action === 'DELETE' ? api.removeLinkPassword(link.id, write(link, 'remove'))
      : api.setLinkPassword(link.id, { password: secret() }, write(link, 'rotate'));
    await assert.rejects(attempt, failed(500));
    assert.ok(JSON.stringify(credential()) === JSON.stringify(original));
    assert.equal(serialized(), before);
    db.exec('DROP TRIGGER stop_change');
  }
  assert.throws(() => db.exec('UPDATE link_credentials SET password_hash=password_hash'), /revision must advance/);
});

test('admin API, web CSRF and SDK keep secrets write-only and require the current parent ETag', async t => {
  const { api, app, binding, enabled, serialized } = fixture(t);
  const link = await api.createLink({ destinationUrl }, 'new');
  const path = '/links/' + link.id + '/password';
  const input = { password: secret() };
  const before = serialized();
  const headers = { ...externalHeaders, 'Content-Type': 'application/json', 'If-Match': link.etag, 'Idempotency-Key': 'change' };
  const call = (method, value) => app.request(hostname + path, { method, headers, body: JSON.stringify(value) });
  assert.equal((await app.request(hostname + path)).status, 401);
  assert.equal((await app.request(hostname + path, { method: 'DELETE', headers: externalHeaders })).status, 428);
  assert.equal((await call('DELETE', {})).status, 400);
  for (const invalid of [{ password: '' }, { password: ' '.repeat(20) }, { password: secret().repeat(3) },
    { ...input, verifier: true }, { password: input.password + '\u0000' }]) {
    const response = await call('PUT', invalid);
    assert.equal(response.status, 422);
    assert.ok(!(await response.text()).includes(input.password));
  }
  const web = createInternalAdminApi(enabled, binding, secret(), getKey);
  const session = { Cookie: 'CF_Authorization=' + assertion, 'cf-access-jwt-assertion': assertion,
    Origin: config.origin, 'Sec-Fetch-Site': 'same-origin', 'X-Shoug-Web': '1' };
  const webUrl = config.origin + '/internal/api' + path;
  for (const method of ['PUT','DELETE']) {
    const response = await web.request(webUrl, { method, headers: session });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, 'csrf_required');
  }
  const fake = createAdminClient({ origin: config.origin, accessToken: async () => 'synthetic',
    transport: async () => Response.json({ linkId: link.id, revision: 2, passwordProtected: false }, {
      headers: { ETag: '"sl-' + link.id + '-v2"' },
    }) });
  await assert.rejects(fake.setLinkPassword(link.id, input, write(link, 'change')), e => e.failure.kind === 'invalid-response');
  await assert.rejects(fake.setLinkPassword(link.id, { password: '' }, write(link, 'bad')), e => e.failure.kind === 'invalid-input');
  const spec = openapi.paths['/links/{id}/password'];
  assert.equal(spec.put.requestBody.content['application/json'].schema.properties.password.writeOnly, true);
  assert.ok(!('password' in spec.get.responses[200].content['application/json'].schema.properties));
  assert.equal(serialized(), before);
});
