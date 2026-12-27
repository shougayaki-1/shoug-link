import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createAdminClient, compareLinkVersions } from '@shoug-link/admin-sdk';
import { createExternalAdminApi, createInternalAdminApi, openapi } from '../dist/index.js';
import redirect from '../../redirect-worker/dist/index.js';
import { form } from '../../redirect-worker/test/usage-fixture.mjs';
import { setup, config, getKey, assertion, hostname, secondary } from './fixture.mjs';

const permissions = ['links:read','links:create','links:update','links:delete','links:restore'];
const destinationUrl = 'https://destination.test/article';
const single = { maxCount: 1, requiresConfirmation: true };
const several = { maxCount: 5, requiresConfirmation: false };
const write = (row, idempotencyKey) => ({ ifMatch: row.etag, idempotencyKey });
const failed = (status, code) => err => err.failure?.problem?.status === status &&
  (!code || err.failure.problem.code === code);
const reset = expectedUsedCount => ({ expectedUsedCount, confirmReset: true });

function fixture(t, options = {}) {
  const source = setup(t, { permissions, ...options });
  const { db, binding } = source;
  const app = createExternalAdminApi({ ...config, strictLimitsEnabled: true }, binding, getKey);
  const api = createAdminClient({
    origin: config.origin, accessToken: async () => 'synthetic',
    transport(request) {
      request.headers.set('cf-access-jwt-assertion', assertion);
      return app.fetch(request);
    },
  });
  const env = { CORE_DB: binding, STRICT_LIMITS_ENABLED: 'true', CONFIRMATION_SECRET: randomBytes(32).toString('hex') };
  const visit = (url, init) => redirect.fetch(new Request(url, init), env);
  const effects = () => ['links','public_urls','link_usage_limits','link_versions','audit_logs','outbox_events','idempotency_keys']
    .map(table => db.prepare('SELECT count(*) n FROM ' + table).get().n);
  return { ...source, api, visit, effects, enabled: app };
}

test('initial restriction is atomic with reservation and safe under duplicate create, retries and disabled feature', async t => {
  const { api, db, effects, visit, post, get } = fixture(t);
  const input = { destinationUrl, usageLimit: single };
  assert.equal((await post(input)).status, 503);
  const create = () => api.createLink(input, 'atomic');
  db.exec('CREATE TRIGGER skip_count BEFORE INSERT ON link_usage_limits BEGIN SELECT RAISE(IGNORE); END');
  await assert.rejects(create(), failed(500));
  assert.deepEqual(effects(), [0,0,0,0,0,0,0]);
  db.exec('DROP TRIGGER skip_count');
  const [link, replay] = await Promise.all([create(), create()]);
  assert.deepEqual(link, replay);
  assert.deepEqual(link.usageLimit, single);
  assert.deepEqual((await api.getLinkVersion(link.id, 1)).snapshot.usageLimit, single);
  assert.deepEqual(effects(), [1,1,1,1,1,1,1]);
  assert.equal((await get('/links/' + link.id + '/usage-limit')).status, 503);
  await assert.rejects(api.createLink({ destinationUrl }, 'atomic'), failed(409));
  await assert.rejects(api.duplicateLink(link.id, write(link, 'copy')), failed(409, 'usage_limit_restricted'));
  assert.deepEqual(effects(), [1,1,1,1,1,1,1]);
  const init = await form(await visit(link.shortUrl));
  const submit = 'https://short.test/_/continue/' + link.slug;
  assert.equal((await visit(submit, init)).status, 303);
  assert.equal((await visit(link.shortUrl)).status, 410);
  const state = await api.getUsageLimit(link.id);
  assert.equal(state.usedCount, 1);
  assert.equal(state.etag, link.etag);
  const cleared = await api.resetUsageLimit(link.id, reset(1), write(state, 'reset'));
  assert.equal((await visit(submit, init)).status, 400);
  assert.equal((await api.getUsageLimit(link.id)).usedCount, 0);
  assert.equal(cleared.revision, 2);
});

test('limit changes, release and reapplication preserve all grants and do not alter earlier receipts', async t => {
  const { api, visit, effects, db } = fixture(t);
  const link = await api.createLink({ destinationUrl }, 'create');
  const { id } = link;
  const alias = await api.createLinkAlias(id, { domainId: secondary, slug: 'alternative' }, write(link, 'alias'));
  const initial = await api.getUsageLimit(id);
  assert.deepEqual(initial, { linkId: id, revision: 2, etag: alias.etag, usageLimit: null, usedCount: 0 });
  const save = () => api.setUsageLimit(id, several, write(initial, 'set'));
  const [limited, other] = await Promise.all([save(), save()]);
  assert.deepEqual(limited, other);
  assert.equal((await visit(link.shortUrl)).status, 302);
  assert.equal((await visit(alias.alias.shortUrl)).status, 302);
  assert.equal((await api.getUsageLimit(id)).usedCount, 2);
  await assert.rejects(api.setUsageLimit(id, single, write(initial, 'set')), failed(409, 'idempotency_conflict'));
  await assert.rejects(api.setUsageLimit(id, single, write(initial, 'stale')), failed(412));
  const before = effects();
  await assert.rejects(api.setUsageLimit(id, single, write(limited, 'lower')), failed(409, 'confirm_exhausted'));
  assert.deepEqual(effects(), before);
  const exhausted = await api.setUsageLimit(id, { ...single, confirmExhausted: true }, write(limited, 'exhaust'));
  assert.equal((await visit(link.shortUrl)).status, 410);
  const released = await api.deleteUsageLimit(id, write(exhausted, 'release'));
  assert.equal(released.usageLimit, null);
  assert.equal((await visit(alias.alias.shortUrl)).status, 302);
  assert.equal((await api.getUsageLimit(id)).usedCount, 2);
  await assert.rejects(api.resetUsageLimit(id, reset(2), write(released, 'empty')), failed(404));
  await assert.rejects(api.setUsageLimit(id, single, write(released, 'reapply')), failed(409, 'confirm_exhausted'));
  const reapplied = await api.setUsageLimit(id, several, write(released, 'reapply-higher'));
  assert.equal((await api.getUsageLimit(id)).usedCount, 2);
  assert.deepEqual(await save(), limited);
  const clear = () => api.resetUsageLimit(id, reset(2), write(reapplied, 'clear'));
  const receipt = await clear();
  assert.equal((await visit(link.shortUrl)).status, 302);
  assert.deepEqual(await clear(), receipt);
  assert.equal((await api.getUsageLimit(id)).usedCount, 1);
  assert.deepEqual(effects(), [1,2,1,7,7,7,7]);
  for (const { snapshot_json } of db.prepare('SELECT snapshot_json FROM link_versions').all()) {
    assert.doesNotMatch(snapshot_json, /usedCount|used_count|retained/i);
  }
  assert.deepEqual(db.prepare("SELECT action FROM audit_logs WHERE action LIKE 'link.usage.%' ORDER BY rowid").all()
    .map(row => row.action), ['link.usage.put','link.usage.put','link.usage.delete','link.usage.put','link.usage.reset']);
});

test('version and trash restores leave current protection and its usage intact, including older snapshots', async t => {
  const { api, db, visit } = fixture(t);
  const article = await api.createLink({ destinationUrl, title: 'Original' }, 'new');
  const { id } = article;
  const limit = await api.setUsageLimit(id, several, write(article, 'set'));
  const a = await api.getLinkVersion(id, 1);
  const b = await api.getLinkVersion(id, 2);
  assert.deepEqual(compareLinkVersions(a, b).map(item => item.field), ['usageLimit']);
  assert.equal((await visit(article.shortUrl)).status, 302);
  const edited = await api.updateLink(id, { title: 'Updated' }, write(limit, 'edit'));
  const restored = await api.restoreLinkVersion(id, 1, write(edited, 'restore'));
  assert.equal(restored.title, 'Original');
  assert.deepEqual((await api.getUsageLimit(id)).usageLimit, several);
  assert.equal((await api.getUsageLimit(id)).usedCount, 1);
  const deleted = await api.deleteLink(id, write(restored, 'delete'));
  await assert.rejects(api.deleteUsageLimit(id, write(deleted, 'deny')), failed(409));
  const live = await api.restoreLink(id, write(deleted, 'recover'));
  assert.equal((await api.getUsageLimit(id)).usedCount, 1);
  const released = await api.deleteUsageLimit(id, write(live, 'remove'));
  const old = await api.restoreLinkVersion(id, 2, write(released, 'earlier'));
  assert.equal((await api.getUsageLimit(id)).usageLimit, null);
  db.exec("UPDATE link_versions SET snapshot_json=json_remove(snapshot_json,'$.usageLimit') WHERE version=1");
  assert.deepEqual(compareLinkVersions(await api.getLinkVersion(id, 1), b), []);
  await api.restoreLinkVersion(id, 1, write(old, 'legacy'));
  assert.equal((await api.getUsageLimit(id)).usedCount, 1);
});

test('grants racing writes cannot be lost on release, accidental exhaustion or explicit reset', async t => {
  let grant = false;
  const { api, effects } = fixture(t, { beforeBatch(db) {
    if (grant) db.exec('UPDATE link_usage_limits SET used_count=used_count+1');
  } });
  const initial = await api.createLink({ destinationUrl, usageLimit: several }, 'create');
  const { id } = initial;
  const before = effects();
  grant = true;
  await assert.rejects(api.setUsageLimit(id, single, write(initial, 'reduce')), failed(409, 'confirm_exhausted'));
  await assert.rejects(api.resetUsageLimit(id, reset(1), write(initial, 'reset')), failed(409, 'usage_count_changed'));
  assert.deepEqual(effects(), before);
  assert.equal((await api.getUsageLimit(id)).usedCount, 2);
  const unrestricted = await api.deleteUsageLimit(id, write(initial, 'remove'));
  grant = false;
  assert.equal((await api.getUsageLimit(id)).usedCount, 3);
  await api.setUsageLimit(id, several, write(unrestricted, 'restore'));
  assert.equal((await api.getUsageLimit(id)).usedCount, 3);
});

test('guarded writes require live owner permissions on replay and in the batch', async t => {
  let revoke = false;
  const { api, db, effects } = fixture(t, { beforeBatch(db) {
    if (revoke) db.exec("DELETE FROM principal_permissions WHERE permission='links:update'");
  } });
  const link = await api.createLink({ destinationUrl }, 'create');
  const { id } = link;
  const set = () => api.setUsageLimit(id, single, write(link, 'set'));
  const saved = await set();
  const before = effects();
  revoke = true;
  await assert.rejects(api.deleteUsageLimit(id, write(saved, 'deny')), failed(403));
  await assert.rejects(set(), failed(403));
  assert.deepEqual((await api.getUsageLimit(id)).usageLimit, single);
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  await assert.rejects(api.getUsageLimit(id), failed(403));
  await assert.rejects(api.createLink({ destinationUrl, usageLimit: single }, 'deny-create'), failed(403));
  assert.deepEqual(effects(), before);
});

test('zero-row counter changes and a late outbox failure roll back link revision, settings and effects', async t => {
  const { api, db, effects, visit } = fixture(t);
  const link = await api.createLink({ destinationUrl, usageLimit: several }, 'create');
  assert.equal((await visit(link.shortUrl)).status, 302);
  const initial = await api.getUsageLimit(link.id);
  const before = effects();
  const change = () => api.deleteUsageLimit(link.id, write(link, 'remove'));
  for (const [action, table, error] of [
    ['DELETE','link_usage_limits','IGNORE'], ['INSERT','outbox_events',"ABORT,'late failure'"],
  ]) {
    db.exec(`CREATE TRIGGER stop_change BEFORE ${action} ON ${table} BEGIN SELECT RAISE(${error}); END`);
    await assert.rejects(change(), failed(500));
    assert.deepEqual(effects(), before);
    assert.deepEqual(await api.getUsageLimit(link.id), initial);
    assert.equal(db.prepare('SELECT retained_usage_count FROM links').get().retained_usage_count, 0);
    db.exec('DROP TRIGGER stop_change');
  }
  await change();
  assert.equal((await api.getUsageLimit(link.id)).usedCount, 1);
});

test('API and SDK reject invalid settings, unconfirmed resets and bad receipts', async t => {
  const { api, enabled, effects } = fixture(t);
  const link = await api.createLink({ destinationUrl, usageLimit: several }, 'create');
  const base = hostname + '/links/' + link.id + '/usage-limit';
  const headers = { authorization: 'Bearer synthetic', 'cf-access-jwt-assertion': assertion,
    'Content-Type': 'application/json', 'Idempotency-Key': 'invalid', 'If-Match': link.etag };
  const call = (method, body, extra = {}, suffix = '') => enabled.request(base + suffix,
    { method, headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  const before = effects();
  assert.equal((await enabled.request(base)).status, 401);
  assert.equal((await enabled.request(base, { method: 'PUT', headers: {
    authorization: 'Bearer synthetic', 'cf-access-jwt-assertion': assertion } })).status, 428);
  assert.equal((await call('PUT', single, { 'Idempotency-Key': '' })).status, 400);
  assert.equal((await call('DELETE', {})).status, 400);
  assert.equal((await call('POST', { expectedUsedCount: 0 }, {}, '/reset')).status, 422);
  for (const input of [{ maxCount: 1, requiresConfirmation: false }, { ...single, maxCount: 0 },
    { ...single, maxCount: 3.5 }, { ...single, usedCount: 0 }, { ...single, maxCount: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.equal((await call('PUT', input)).status, 422);
    await assert.rejects(api.setUsageLimit(link.id, input, write(link, 'bad')), e => e.failure.kind === 'invalid-input');
  }
  const fake = createAdminClient({ origin: config.origin, accessToken: async () => 'synthetic',
    transport: async () => Response.json({ linkId: link.id, revision: 2, usageLimit: several }, {
      headers: { ETag: '"sl-' + link.id + '-v2"' },
    }) });
  await assert.rejects(fake.setUsageLimit(link.id, single, write(link, 'bad')), e => e.failure.kind === 'invalid-response');
  await assert.rejects(fake.deleteUsageLimit(link.id, write(link, 'bad')), e => e.failure.kind === 'invalid-response');
  assert.equal(openapi.paths['/links/{id}/usage-limit/reset'].post.operationId, 'resetUsageLimit');
  assert.deepEqual(effects(), before);
});

test('web usage settings share the signed session, same-origin and per-session CSRF checks', async t => {
  const { api, binding, effects } = fixture(t);
  const link = await api.createLink({ destinationUrl, usageLimit: several }, 'create');
  const web = createInternalAdminApi({ ...config, strictLimitsEnabled: true }, binding, randomBytes(32).toString('hex'), getKey);
  const url = config.origin + '/internal/api/links/' + link.id + '/usage-limit';
  const headers = { Cookie: 'CF_Authorization=' + assertion, 'cf-access-jwt-assertion': assertion,
    Origin: config.origin, 'Sec-Fetch-Site': 'same-origin', 'X-Shoug-Web': '1' };
  const original = effects();
  assert.equal((await web.request(url, { headers })).status, 200);
  for (const [method, suffix, body] of [['PUT','',single], ['DELETE','',undefined], ['POST','/reset',reset(0)]]) {
    const res = await web.request(url + suffix, { method, body: JSON.stringify(body), headers: {
      ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': 'no-csrf', 'If-Match': link.etag,
    } });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, 'csrf_required');
  }
  assert.equal((await web.request(url, { headers: { ...headers, 'Sec-Fetch-Site': 'same-site' } })).status, 403);
  assert.deepEqual(effects(), original);
});
