import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:https';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';
import { config, getKey, setup, signed } from '../../admin-worker/test/fixture.mjs';
import { createInternalAdminApi } from '../../admin-worker/dist/index.js';
import redirect from '../../redirect-worker/dist/index.js';

test('owner manages strict limits through same-origin Access, CSRF, Core and the redirect Worker', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const result = await build({ root, logLevel: 'error', build: { write: false }, define: {
    'import.meta.env.VITE_WEB_API_ENABLED': '"true"', 'import.meta.env.VITE_STRICT_LIMITS_ENABLED': '"true"',
  } });
  const files = new Map(result.output.map(file => ['/' + file.fileName, file]));
  const pem = execFileSync('openssl', ['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=admin.test','-keyout','-','-out','-'], { stdio: ['ignore','pipe','ignore'] });
  const pin = createHash('sha256').update(new X509Certificate(pem).publicKey.export({
    type: 'spki', format: 'der',
  })).digest('base64');
  const web = { ...config, audience: 'b'.repeat(64), strictLimitsEnabled: true };
  const jwt = await signed({ audience: web.audience });
  for (const width of [320, 1280]) {
    const { binding, db, patch } = setup(t, { permissions: ['links:read','links:create','links:update'] });
    const app = createInternalAdminApi(web, binding, randomBytes(32).toString('hex'), getKey);
    let loseReset = true;
    const keys = [];
    const server = createServer({ key: pem, cert: pem }, async (req, res) => {
      try {
        if (req.headers.host !== 'admin.test') return res.writeHead(404).end();
        if (!req.url.startsWith('/internal/api/')) {
          const file = files.get(req.url === '/' ? '/index.html' : req.url);
          if (!file) return res.writeHead(404).end();
          const type = file.fileName.endsWith('.html') ? 'text/html'
            : file.fileName.endsWith('.css') ? 'text/css' : 'text/javascript';
          return res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(file.code ?? file.source);
        }
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const response = await app.request(web.origin + req.url, {
          method: req.method, headers: { ...req.headers, 'cf-access-jwt-assertion': jwt },
          body: chunks.length ? Buffer.concat(chunks) : undefined,
        });
        if (req.url.endsWith('/usage-limit/reset') && response.status === 200) {
          keys.push(req.headers['idempotency-key']);
          if (loseReset) {
            loseReset = false;
            return res.writeHead(503).end();
          }
        }
        res.writeHead(response.status, Object.fromEntries(response.headers)).end(await response.text());
      } catch {
        res.writeHead(500).end();
      }
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => server.close());
    const browser = await chromium.launch({ args: ['--no-proxy-server',
      '--host-resolver-rules=MAP admin.test:443 127.0.0.1:' + server.address().port + ', MAP * ~NOTFOUND',
      '--ignore-certificate-errors-spki-list=' + pin] });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width, height: 800 }, serviceWorkers: 'block' });
    await context.addCookies([{ name: 'CF_Authorization', value: jwt, url: web.origin, secure: true, httpOnly: true }]);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(web.origin);
    await page.getByText('まだリンクがありません。').waitFor();
    await page.getByRole('textbox', { name: 'リンク先URL' }).fill('https://target.test/article');
    await page.getByRole('checkbox', { name: /1回限定で作成/ }).check();
    await page.getByRole('button', { name: '短縮する' }).click();
    await page.getByText('短縮URLを作成しました（1回限定）').waitFor();
    const short = await page.getByRole('textbox', { name: '短縮URL', exact: true }).inputValue();
    const env = { CORE_DB: binding, STRICT_LIMITS_ENABLED: 'true', CONFIRMATION_SECRET: randomBytes(32).toString('hex') };
    const visit = async () => (await redirect.fetch(new Request(short), env)).status;
    assert.equal(await visit(), 200);
    const row = page.getByRole('listitem').filter({ hasText: 'short.test/' });
    const dialog = page.getByRole('dialog', { name: '利用上限' });
    const button = name => dialog.getByRole('button', { name, exact: true });
    const max = dialog.getByRole('textbox', { name: /上限回数/ });
    const confirm = dialog.getByRole('checkbox', { name: /確認画面を表示/ });
    async function open(expected) {
      await row.getByRole('button', { name: '利用上限' }).click();
      await dialog.getByText(expected, { exact: true }).waitFor();
      assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    }
    async function finish(name) {
      const refreshed = page.waitForResponse(r => new URL(r.url()).pathname === '/internal/api/links' && r.request().method() === 'GET');
      await button(name).click();
      await refreshed;
      await dialog.waitFor({ state: 'hidden' });
      await row.waitFor();
    }
    await open('使用済み 0 回 ／ 上限 1 回');
    assert.ok(await confirm.isChecked());
    assert.ok(await confirm.isDisabled());
    await max.fill('0');
    assert.ok(await button('上限を保存').isDisabled());
    await max.fill('3');
    await confirm.uncheck();
    await finish('上限を保存');
    assert.equal(await visit(), 302);
    assert.equal(await visit(), 302);
    await open('使用済み 2 回 ／ 上限 3 回');
    await max.fill('1');
    await button('上限を保存').click();
    await dialog.getByText(/すぐに転送が停止/).waitFor();
    await finish('上限を保存する');
    assert.equal(await visit(), 410);
    await open('使用済み 2 回 ／ 上限 1 回');
    await button('上限を解除').click();
    await finish('上限を解除する');
    assert.equal(await visit(), 302);
    await open('無制限（過去の使用 2 回）');
    await max.fill('4');
    await finish('上限を保存');
    await open('使用済み 2 回 ／ 上限 4 回');
    await button('使用回数をリセット').click();
    await button('使用回数をリセットする').click();
    await dialog.getByText(/変更結果を確認できません/).waitFor();
    assert.equal(await visit(), 302);
    await finish('同じ操作を再試行');
    assert.equal(keys.length, 2);
    assert.ok(keys[0] && keys[0] === keys[1]);
    await open('使用済み 1 回 ／ 上限 4 回');
    await button('使用回数をリセット').click();
    assert.equal(await visit(), 302);
    await button('使用回数をリセットする').click();
    await dialog.getByText(/設定または使用回数が変わりました/).waitFor();
    await finish('一覧を再取得');
    await open('使用済み 2 回 ／ 上限 4 回');
    const { id, revision } = db.prepare('SELECT id,revision FROM links').get();
    assert.equal((await patch(id, { title: '別の編集' }, { 'If-Match': '"sl-' + id + '-v' + revision + '"' })).status, 200);
    await max.fill('10');
    await button('上限を保存').click();
    await dialog.getByText(/設定または使用回数が変わりました/).waitFor();
    await finish('一覧を再取得');
    await row.getByText('別の編集').waitFor();
    assert.deepEqual({ ...db.prepare('SELECT max_count,used_count FROM link_usage_limits').get() }, { max_count: 4, used_count: 2 });
    assert.ok(await page.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth));
    await browser.close();
  }
});
