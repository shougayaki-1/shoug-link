import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../dist/index.js';
import { alternate, assertion, config, getKey, owner, signed } from './fixture.mjs';

const origin = 'https://link-dev.shoug.org';
const webAudience = 'b'.repeat(64);
const env = {
  STAGING_IDENTITY_CHECK_ENABLED: 'true', ADMIN_API_ENABLED: 'false', WEB_API_ENABLED: 'false',
  ADMIN_ORIGIN: origin, ACCESS_ISSUER: config.issuer, ACCESS_OWNER_SUBJECT: owner,
  ACCESS_AUDIENCE: config.audience, WEB_ACCESS_AUDIENCE: webAudience,
};
const external = { path: '/api/v1/identity-check', aud: config.audience, jwt: assertion };
const web = { path: '/internal/api/identity-check', aud: webAudience, jwt: await signed({ audience: webAudience }) };

function fakeCertificates(t) {
  return t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(String(url), config.issuer + '/cdn-cgi/access/certs');
    return Response.json(getKey.jwks());
  });
}

async function check(channel, expected, options = {}) {
  const jwt = options.jwt ?? channel.jwt;
  const headers = new Headers({ 'cf-access-jwt-assertion': jwt, ...(channel === web
    ? { cookie: 'CF_Authorization=' + jwt, 'sec-fetch-site': 'same-origin', 'x-shoug-web': '1' }
    : { authorization: 'Bearer synthetic.token' }) });
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(name);
    else headers.set(name, value);
  }
  const request = new Request((options.origin ?? origin) + channel.path + (options.query ?? ''), {
    method: options.method ?? 'GET', headers,
  });
  const response = await worker.fetch(request, {
    ...env, ...options.env,
    get CORE_DB() { assert.fail('Identity check accessed a database binding'); },
  }, options.context ?? { access: { aud: channel.aud } });
  assert.equal(response.status, expected);
  assert.equal(response.body, null);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual([...response.headers.keys()].sort(),
    ['cache-control', 'content-security-policy', 'referrer-policy', 'x-content-type-options']);
}

test('Staging proof is opt-in, GET only, isolated from the disabled application and DB', async t => {
  const fetch = fakeCertificates(t);
  for (const channel of [web, external]) {
    for (const settings of [
      { STAGING_IDENTITY_CHECK_ENABLED: undefined }, { STAGING_IDENTITY_CHECK_ENABLED: 'false' },
      { ADMIN_API_ENABLED: 'true' }, { WEB_API_ENABLED: 'true' },
    ]) await check(channel, 404, { env: settings });
    await check(channel, 404, { origin: config.origin, env: { ADMIN_ORIGIN: config.origin } });
    await check(channel, 404, { origin: 'https://preview.workers.dev' });
    await check(channel, 404, { headers: { host: 'different.test' } });
    await check(channel, 404, { query: '?subject=synthetic' });
    for (const method of ['HEAD', 'POST', 'OPTIONS']) await check(channel, 404, { method });
    for (const settings of [
      { ACCESS_OWNER_SUBJECT: '' }, { ACCESS_ISSUER: 'https://example.test' },
      { ACCESS_AUDIENCE: webAudience }, { WEB_ACCESS_AUDIENCE: 'broken' }, { ACCESS_AUDIENCE: undefined },
      { MCP_ACCESS_AUDIENCE:webAudience }, { MCP_ACCESS_AUDIENCE:config.audience },
    ]) await check(channel, 503, { env: settings });
    await check(channel, 401, { context: {} });
    await check(channel, 401, { context: { access: { aud: channel === web ? external.aud : web.aud } } });
  }
  for (const path of ['/internal/api/csrf', '/internal/api/links', '/api/v1/links']) {
    assert.equal((await worker.fetch(new Request(origin + path), env)).status, 503);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('Staging proof verifies signature and fixed owner in each Access channel without disclosing claims', async t => {
  fakeCertificates(t);
  for (const channel of [external, web]) {
    await check(channel, 204);
    const other = channel === web ? external : web;
    await check(channel, 401, { jwt: other.jwt });
    for (const claims of [
      { subject: 'different-owner' }, { expires: 1 }, { issuer: 'https://other.cloudflareaccess.com' },
      { audience: [channel.aud, other.aud] }, { type: 'org' }, { key: alternate.privateKey },
    ]) await check(channel, 401, { jwt: await signed({ audience: channel.aud, ...claims }) });
    for (const headers of [
      { 'cf-access-jwt-assertion': null }, { 'cf-access-client-id': 'synthetic' },
      { 'cf-access-client-secret': 'synthetic' }, { origin: config.origin }, { 'sec-fetch-site': 'cross-site' },
    ]) await check(channel, 401, { headers });
  }
  for (const headers of [
    { cookie: null }, { cookie: 'CF_Authorization=wrong' },
    { cookie: 'CF_Authorization=' + web.jwt + '; CF_Authorization=' + web.jwt },
    { authorization: 'Bearer synthetic.token' }, { 'x-shoug-web': null }, { 'sec-fetch-site': null },
  ]) await check(web, 401, { headers });
  for (const headers of [
    { authorization: null }, { authorization: 'Basic synthetic' }, { cookie: 'CF_Authorization=' + external.jwt },
    { authorization: 'Bearer other:synthetic' }, { authorization: 'Bearer oauth:' },
    { authorization: 'Bearer oauth:synthetic, Basic synthetic' },
  ]) await check(external, 401, { headers });
  const headers = {authorization:'Bearer oauth:synthetic_opaque-token'};
  await check(external, 204, { headers });
  await check(external, 401, { headers, jwt: web.jwt });
  await check(external, 401, { headers, context: {} });
});

test('top-level identity receipt proves the signed Web session without enabling the API or showing identity', async t => {
  fakeCertificates(t);
  async function visit(headers = {}, changes = {}, aud = webAudience) {
    const request = new Request(origin+'/identity-check', {headers:{
      'sec-fetch-mode':'navigate', 'sec-fetch-dest':'document',
      cookie:'CF_Authorization='+web.jwt, 'cf-access-jwt-assertion':web.jwt, ...headers,
    }});
    return worker.fetch(request, {...env, ...changes, get CORE_DB(){assert.fail('unexpected DB access');}},
      {access:{aud}});
  }
  const response = await visit();
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(await response.text(),'Stagingの本人確認が完了しました。管理機能はまだ無効です。');
  assert.equal((await visit({'sec-fetch-mode':'cors'})).status,403);
  assert.equal((await visit({'sec-fetch-dest':'iframe'})).status,403);
  assert.equal((await visit({cookie:'CF_Authorization=wrong'})).status,401);
  assert.equal((await visit({authorization:'Bearer oauth:synthetic'})).status,401);
  assert.equal((await visit({}, {}, external.aud)).status,401);
  assert.equal((await visit({}, {WEB_API_ENABLED:'true'})).status,404);
  assert.equal((await visit({}, {STAGING_IDENTITY_CHECK_ENABLED:undefined})).status,404);
  const jwt = await signed({audience:webAudience,subject:'different-owner'});
  assert.equal((await visit({cookie:'CF_Authorization='+jwt,'cf-access-jwt-assertion':jwt})).status,401);
});

test('Staging proof returns an empty no-store failure if the trusted key service is unavailable', async t => {
  const issuer = 'https://unavailable.cloudflareaccess.com';
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw new Error('synthetic provider failure'); });
  await check(external, 503, { env: { ACCESS_ISSUER: issuer }, jwt: await signed({ issuer }) });
  assert.equal(fetch.mock.callCount(), 1);
});
