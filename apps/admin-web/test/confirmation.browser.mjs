import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:https';
import test from 'node:test';
import { chromium } from 'playwright';
import { setup } from '../../admin-worker/test/fixture.mjs';
import { createVerifier } from '../../../packages/core-db/dist/password.js';
import redirect from '../../redirect-worker/dist/index.js';

for (const width of [320, 1280]) {
  test('one-time confirmation without JavaScript over loopback HTTPS, width ' + width, async t => {
    const { binding, db, post } = setup(t);
    const origin = 'https://short.test';
    const destination = 'https://destination.test/article';
    assert.equal((await post({ destinationUrl: destination, slug: 'once' })).status, 201);
    db.exec('INSERT INTO link_usage_limits SELECT id, 1, 0, 1, 1 FROM links');
    const used = () => db.prepare('SELECT used_count FROM link_usage_limits').get().used_count;
    const env = { CORE_DB: binding, STRICT_LIMITS_ENABLED: 'true', CONFIRMATION_SECRET: randomBytes(32).toString('hex') };
    const pem = execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
      '-subj','/CN=short.test','-keyout','-','-out','-'], { stdio: ['ignore','pipe','ignore'] });
    const pin = createHash('sha256').update(new X509Certificate(pem).publicKey.export({
      type: 'spki', format: 'der',
    })).digest('base64');
    let submission;
    let target;
    const server = createServer({ key: pem, cert: pem }, async (req, res) => {
      try {
        if (req.headers.host === 'destination.test') {
          if (req.url === '/favicon.ico') return res.writeHead(404).end();
          target = [req.method, req.url, req.headers.referer, req.headers.cookie];
          return res.writeHead(200, { 'Content-Type': 'text/plain' }).end('Destination');
        }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const request = new Request(origin + req.url, {
          method: req.method, headers: req.headers,
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        });
        if (req.method === 'POST') submission = [req.url, req.headers.origin, req.headers['sec-fetch-site']];
        const response = await redirect.fetch(request, env);
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(await response.text());
      } catch {
        res.writeHead(500).end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    // Keep both hosts on loopback so Chromium generates the real POST headers
    // and we can inspect the redirected request without intercepting it.
    const endpoint = '127.0.0.1:' + server.address().port;
    const browser = await chromium.launch({ args: ['--no-proxy-server',
      '--host-resolver-rules=MAP short.test:443 ' + endpoint + ', MAP destination.test:443 ' + endpoint + ', MAP * ~NOTFOUND',
      '--ignore-certificate-errors-spki-list=' + pin] });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width, height: 800 }, javaScriptEnabled: false });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const start = origin + '/once?drop=1';
    assert.equal((await page.goto(start)).status(), 200);
    assert.equal((await page.reload()).status(), 200);
    assert.equal(used(), 0);
    await page.getByRole('heading', { name: '一度だけ開けるリンクです' }).waitFor();
    assert.ok(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth));
    const button = page.getByRole('button', { name: /リンクを開く/ });
    assert.ok((await button.boundingBox()).height >= 44);
    const response = page.waitForResponse(r => r.request().method() === 'POST');
    await button.click();
    assert.deepEqual(submission, ['/_/continue/once', origin, 'same-origin']);
    assert.equal((await response).status(), 303);
    await page.waitForURL(destination);
    assert.deepEqual(target, ['GET', '/article', undefined, undefined]);
    assert.equal((await page.goto(start)).status(), 410);
    assert.equal(used(), 1);

    const password = randomBytes(24).toString('hex') + ' +&=用';
    const record = await createVerifier(password);
    env.PASSWORD_PROTECTION_ENABLED = 'true';
    db.exec('UPDATE links SET revision=2; UPDATE link_usage_limits SET used_count=0');
    db.prepare(`INSERT INTO link_credentials(link_id,credential_revision,hash_version,salt,password_hash,updated_at)
      SELECT id,2,1,?,?,1 FROM links`).run(record.salt, record.password_hash);
    submission = undefined;
    target = undefined;
    assert.equal((await page.goto(start)).status(), 200);
    await page.getByRole('heading', { name: 'パスワードが必要です' }).waitFor();
    assert.ok(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth));
    const html = await page.content();
    assert.ok(!html.includes(destination) && !html.includes(record.password_hash) && !html.includes(password));
    await page.getByLabel(/パスワード/).fill(password);
    await button.click();
    assert.equal(submission, undefined);
    assert.equal(used(), 0);
    await page.getByRole('checkbox', { name: /1回分を使用/ }).check();
    const protectedResponse = page.waitForResponse(r => r.request().method() === 'POST');
    await button.click();
    assert.equal((await protectedResponse).status(), 303);
    assert.deepEqual(submission, ['/_/unlock/once', origin, 'same-origin']);
    await page.waitForURL(destination);
    assert.deepEqual(target, ['GET', '/article', undefined, undefined]);
    assert.equal((await page.goto(start)).status(), 410);
    assert.equal(used(), 1);
  });
}
