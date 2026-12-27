import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createDirectWorker } from '../dist/direct-assets.js';
import { readWebAssets } from '../scripts/embed-web.mjs';
import { config, getKey, setup, signed } from './fixture.mjs';

const audience = 'b'.repeat(64);
const ctx = {access:{aud:audience}};
const jwt = await signed({audience});
const page = '<script type="module" src="/assets/index-abc.js"></script>';
const files = new Map([
  ['/index.html', {contentType:'text/html; charset=utf-8', text:page}],
  ['/assets/index-abc.js', {contentType:'text/javascript; charset=utf-8', text:'export {};'}],
  ['/link-192.png', {contentType:'image/png', base64:'AP8='}],
]);

function web(t) {
  const {binding, db} = setup(t);
  const worker = createDirectWorker(files, getKey);
  const env = {
    WEB_API_ENABLED:'true', WEB_ACCESS_AUDIENCE:audience, WEB_CSRF_SECRET:'d'.repeat(64),
    ACCESS_ISSUER:config.issuer, ACCESS_OWNER_SUBJECT:config.ownerSubject, ACCESS_AUDIENCE:config.audience,
    ADMIN_ORIGIN:config.origin, CORE_DB:binding,
  };
  function request(path, {token=jwt, headers={}, method='GET', origin=config.origin}={}) {
    return new Request(origin+path, {method, headers:{
      'cf-access-jwt-assertion':token, cookie:'CF_Authorization='+token, ...headers,
    }});
  }
  return {worker, env, request, db};
}

test('direct Web files require Access admission, a matching signed app cookie and a live owner grant', async t => {
  const {worker, env, request, db} = web(t);
  const read = (path, options) => worker.fetch(request(path, options), env, ctx);
  const html = await read('/?status=active');
  assert.equal(await html.text(), page);
  assert.match(html.headers.get('Content-Type'), /^text\/html/);
  assert.match(html.headers.get('Content-Security-Policy'), /script-src 'self';/);
  assert.match(html.headers.get('Content-Security-Policy'), /worker-src 'none'/);
  assert.equal(html.headers.get('Cache-Control'), 'private, no-store');
  const script = await read('/assets/index-abc.js', {method:'HEAD'});
  assert.equal(script.status, 200);
  assert.equal(script.body, null);
  assert.match(script.headers.get('Content-Type'), /^text\/javascript/);
  assert.deepEqual(new Uint8Array(await (await read('/link-192.png')).arrayBuffer()), new Uint8Array([0,255]));
  assert.equal((await read('/sw.js')).status, 404);
  assert.equal((await read('/assets/index-abc.js',{headers:{'service-worker':'script'}})).status, 403);
  assert.equal((await read('/',{method:'POST'})).status, 405);
  assert.equal((await read('/',{origin:'https://preview.test'})).status, 404);
  for (const context of [undefined, {access:{aud:config.audience}}]) {
    assert.equal((await worker.fetch(request('/'), env, context)).status, 401);
  }
  for (const overrides of [{WEB_API_ENABLED:undefined}, {WEB_API_ENABLED:'false'}, {WEB_CSRF_SECRET:'invalid'},
    {CORE_DB:undefined}, {ACCESS_AUDIENCE:audience}, {MCP_ACCESS_AUDIENCE:config.audience},
    {MCP_ACCESS_AUDIENCE:audience}, {MCP_ENABLED:'true'}]) {
    assert.equal((await worker.fetch(request('/'), {...env,...overrides}, ctx)).status, 503);
  }
  for (const token of [await signed(), await signed({audience,subject:'other'}), await signed({audience,expires:'-1s'})]) {
    assert.equal((await read('/',{token})).status, 401);
  }
  for (const headers of [{cookie:''}, {cookie:'CF_Authorization=wrong'},
    {cookie:'CF_Authorization='+jwt+'; CF_Authorization='+jwt}, {authorization:'Bearer synthetic'},
    {'cf-access-client-id':'service'}, {origin:'https://other.test'}]) {
    assert.equal((await read('/',{headers})).status, 403);
  }
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  const denied = await read('/assets/index-abc.js');
  assert.equal(denied.status, 403);
  assert.equal(denied.body, null);
  env.CORE_DB = {prepare() { throw new Error('synthetic storage outage'); }};
  assert.equal((await read('/')).status, 503);
});

test('only included Web pages and validated detail routes can load the signed document', async t => {
  const {worker,env,request,db}=web(t);
  const id='00000000-0000-7000-8000-000000000001';
  const enabled=createDirectWorker(new Map([...files,['/assets/AnalyticsPage-a1.js',files.get('/assets/index-abc.js')]]),getKey);
  const read=path=>enabled.fetch(request(path),env,ctx);
  for (const path of ['/analytics?from=2026-01-01','/links/'+id+'/analytics']) {
    assert.equal((await worker.fetch(request(path),env,ctx)).status,404);
    assert.equal(await (await read(path)).text(),page);
    assert.equal((await enabled.fetch(request(path),env,{})).status,401);
  }
  for (const path of ['/health','/integrations/webhooks','/links/'+id+'/health','/links/invalid/analytics',
    '/links/'+id+'/analytics.js','/other','/mcp','/analytics/extra','/assets/unknown.js']) {
    assert.equal((await read(path)).status,404);
  }
  db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
  assert.equal((await read('/analytics')).status,403);
  assert.equal((await read('/assets/AnalyticsPage-a1.js')).status,403);
});

test('API paths keep their own admission and error responses', async t => {
  const {worker, env, request} = web(t);
  const internal = await worker.fetch(request('/internal/api/links'), env, ctx);
  assert.equal(internal.status, 403);
  assert.equal((await internal.json()).code, 'web_session_required');
  const external = await worker.fetch(request('/api/v1/links'), {...env, ADMIN_API_ENABLED:'true'}, ctx);
  assert.equal(external.status, 401);
  assert.equal((await external.json()).code, 'access_required');
});

test('offline embedding rejects extra files, symlinks and stale script references', t => {
  const root = mkdtempSync(join(tmpdir(), 'shoug-web-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  mkdirSync(join(root, 'assets'));
  for (const name of ['link.svg','link-180.png','link-192.png','link-512.png','uqr-LICENSE.txt',
    'app.webmanifest','jsqr-LICENSE.txt','assets/jsQR-def.js']) writeFileSync(join(root, name), 'example');
  const script = join(root, 'assets/index-abc.js');
  writeFileSync(script, 'import("./jsQR-def.js")');
  writeFileSync(join(root,'index.html'), page);
  const assets = readWebAssets(root);
  assert.equal(assets.size, 10);
  assert.match(assets.get('/assets/jsQR-def.js').contentType, /^text\/javascript/);
  writeFileSync(script, 'import("./jsQR-stale.js")');
  assert.throws(() => readWebAssets(root), /do not match/);
  writeFileSync(script, 'import("./jsQR-def.js")');
  const extra = join(root,'assets/jsQR-extra.js');
  writeFileSync(extra, 'example');
  assert.throws(() => readWebAssets(root), /Unexpected Web output/);
  rmSync(extra);
  const optional = join(root,'assets/HealthPage-real.js');
  writeFileSync(optional,'example');
  assert.throws(() => readWebAssets(root), /do not match/);
  writeFileSync(script, 'import("./jsQR-def.js");import("./HealthPage-real.js")');
  assert.equal(readWebAssets(root).size,11);
  rmSync(optional);
  assert.throws(() => readWebAssets(root), /do not match/);
  writeFileSync(script, 'import("./jsQR-def.js")');
  writeFileSync(join(root,'.env'), 'synthetic');
  assert.throws(() => readWebAssets(root), /Unexpected Web output/);
  rmSync(join(root,'.env'));
  writeFileSync(join(root,'index.html'), '<script src="/other.js"></script>');
  assert.throws(() => readWebAssets(root), /do not match/);
  rmSync(join(root,'index.html'));
  symlinkSync(join(root,'link.svg'),join(root,'index.html'));
  assert.throws(() => readWebAssets(root), /Invalid or oversized/);
});
