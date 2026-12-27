import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';

const id = '00000000-0000-7000-8000-000000000001';
const origin = 'https://admin.test';
const path = '/internal/api/links/' + id + '/versions';
const title = '<script>synthetic</script>';
const longUrl = 'https://example.test/' + 'abc'.repeat(100);
const summary = version => ({
  version, changeType: version === 1 ? 'create' : 'edit', createdAt: '2026-12-26T01:00:00Z',
  restoredFromVersion: null,
});
const detail = version => ({
  ...summary(version),
  snapshot: { title: version === 1 ? title : '更新後', description: null, domainId: id, slug: 'abc',
    status: version === 3 ? 'paused' : 'active', destinationUrl: version === 1 ? longUrl : 'https://example.test/new' },
});

test('history comparison, pagination and session handling at mobile and desktop widths', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const result = await build({ root, logLevel: 'error', build: { write: false,
    rolldownOptions: { input: root + 'test/browser-fixture/history.html' } } });
  const files = new Map(result.output.map(file => ['/' + file.fileName, file]));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [1280, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width === 320 });
    page.setDefaultTimeout(5000);
    const errors = [];
    const calls = [];
    page.on('pageerror', error => errors.push(error.message));
    let unauthorized = true;
    await page.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) {
        errors.push('unexpected network');
        return route.abort();
      }
      if (url.pathname.startsWith(path)) {
        calls.push([request.method(),request.headers()['x-shoug-web'],url.pathname]);
        if (unauthorized) {
          unauthorized = false;
          return route.fulfill({ status: 401, body: 'untrusted response' });
        }
        if (url.pathname === path) {
          const more = url.searchParams.get('cursor') === 'opaque+cursor&x';
          return route.fulfill({ json: {
            items: (more ? [1] : [3, 2]).map(summary),
            nextCursor: more ? null : 'opaque+cursor&x',
          } });
        }
        return route.fulfill({ json: detail(Number(url.pathname.split('/').at(-1))) });
      }
      const file = files.get(url.pathname);
      if (!file) return route.fulfill({ status: 404 });
      return route.fulfill({ body: file.code ?? file.source,
        contentType: file.fileName.endsWith('.html') ? 'text/html' : 'text/javascript' });
    });
    await page.goto(origin + '/test/browser-fixture/history.html');
    await page.getByText(/ログイン状態と閲覧権限/).waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(), /untrusted response/);
    await page.getByRole('button', { name: '再試行' }).click();
    await page.getByText('変更された項目 1 件').waitFor();
    await page.getByText('一時停止', { exact: true }).waitFor();
    const left = page.getByRole('combobox', { name: '比較元' });
    const right = page.getByRole('combobox', { name: '比較先' });
    assert.equal(await left.inputValue(), '2');
    assert.equal(await right.inputValue(), '3');
    assert.ok((await left.boundingBox()).height >= 48);
    await page.getByRole('button', { name: '以前の履歴を読み込む' }).click();
    await left.selectOption('1');
    await page.getByText('変更された項目 3 件').waitFor();
    await page.getByText(title, { exact: true }).waitFor();
    await page.getByText(longUrl, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
    const count = calls.length;
    await right.selectOption('1');
    await page.getByText('異なる版を選んでください。').waitFor();
    assert.equal(calls.length, count);
    assert.equal(await page.getByText(longUrl).count(), 0);
    assert.ok(calls.every(([method, marker]) => method === 'GET' && marker === '1'));
    assert.deepEqual(errors, []);
    await page.close();
  }
});
