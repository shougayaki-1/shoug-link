import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

let server, browser, origin;
before(async () => {
  server = await createServer({ root: fileURLToPath(new URL('../', import.meta.url)), envFile: false,
    server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false }, logLevel: 'error',
    define: Object.fromEntries(['WEB_API', 'ANALYTICS', 'HEALTH', 'WEBHOOKS', 'STRICT_LIMITS', 'REDIRECT_RULES', 'PASSWORD_PROTECTION'].map(flag =>
      ['import.meta.env.VITE_' + flag + '_ENABLED', JSON.stringify('false')])) });
  await server.listen(0);
  origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); await server?.close(); });

for (const [width, height] of [[320, 660], [768, 900], [1440, 900]]) {
  test(`empty states guide recovery without creating anything at ${width}px`, async t => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 1000,
      colorScheme: width === 320 ? 'dark' : 'light', locale: 'ja-JP', serviceWorkers: 'block' });
    const errors = [];
    t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin !== origin || route.request().method() !== 'GET' ||
          new URL(route.request().url()).pathname.startsWith('/internal/api/')) {
        errors.push('Unexpected request'); return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/test/browser-fixture/empty-list.html?favorite=true&q=sample&sort=oldest');
    const list = page.getByRole('region', { name: 'リンク一覧' });
    const searchOnly = list.getByRole('button', { name: '検索語だけを解除' });
    await searchOnly.waitFor();
    assert.equal(await list.getByText('条件に合うリンクがありません。').count(), 1);
    assert.ok((await searchOnly.boundingBox()).height >= 48);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    await searchOnly.focus(); await page.keyboard.press('Enter');
    await list.getByText(/お気に入りに登録したリンクが/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.emptyListFixture.queries.at(-1)), { favorite: 'true', sort: 'oldest' });
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'H1');
    await list.getByRole('button', { name: 'すべてのリンクを表示' }).click();
    await list.getByText('まだリンクがありません。').waitFor();
    assert.deepEqual(await page.evaluate(() => window.emptyListFixture.queries.at(-1)), { sort: 'oldest' });
    await list.getByRole('button', { name: 'URL入力欄へ' }).click();
    const input = page.getByRole('textbox', { name: 'リンク先URL' });
    assert.ok(await input.evaluate(el => el === document.activeElement));
    await page.getByRole('navigation', { name: 'メイン' }).getByRole('button', { name: 'ごみ箱' }).click();
    await list.getByText('ごみ箱に表示するリンクはありません。').waitFor();
    assert.equal(await list.getByRole('button', { name: 'URL入力欄へ' }).count(), 0);
    const search = page.getByRole('searchbox');
    await search.fill('pagination');
    await search.press('Enter');
    await list.getByRole('listitem').waitFor();
    await page.getByRole('navigation', { name: '一覧のページ' }).getByRole('button', { name: '次へ' }).click();
    await list.getByText(/このページに表示できるリンクはありません/).waitFor();
    await list.getByRole('button', { name: '先頭のページへ' }).click();
    await list.getByRole('listitem').waitFor();
    assert.deepEqual(await page.evaluate(() => window.emptyListFixture.queries.at(-1)), { status: 'deleted', q: 'pagination' });
    await search.fill('failure');
    await search.press('Enter');
    await list.getByText(/一覧を取得できませんでした/).waitFor();
    assert.equal(await list.getByText('条件に合うリンクがありません。').count(), 0);
    assert.equal(await list.getByRole('button', { name: '先頭のページへ' }).count(), 0);
    assert.equal(await page.evaluate(() => window.emptyListFixture.createCalls), 0);
  });
}
