import { button, openLink, openTool, rowCommand } from './ui.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, webkit, devices } from 'playwright';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const edges = ['top', 'right', 'bottom', 'left'];
const zero = { top: 0, right: 0, bottom: 0, left: 0 };
const portrait = { top: 47, right: 0, bottom: 34, left: 0 };
const landscape = { top: 0, right: 47, bottom: 21, left: 47 };

// These are deterministic CSS-layout probes, not a physical iPhone status
// bar or standalone PWA simulation. Both Chromium and optionally WebKit
// test the same production shell; platform-reported insets are asserted
// separately from the injected nonzero values.
async function setInsets(page, insets) {
  await page.evaluate(values => {
    for (const [edge, px] of Object.entries(values)) {
      document.documentElement.style.setProperty('--shoug-safe-area-' + edge, px + 'px');
    }
  }, insets);
}

async function paddings(locator) {
  return locator.evaluate(el => {
    const style = getComputedStyle(el);
    return Object.fromEntries(['top','right','bottom','left'].map(edge =>
      [edge, parseFloat(style.getPropertyValue('padding-' + edge))]));
  });
}

async function visibleInside(page, locator, safe) {
  const box = await locator.boundingBox();
  assert.ok(box, 'content is visible');
  const viewport = page.viewportSize();
  assert.ok(box.x >= safe.left - 1, 'left safe area');
  assert.ok(box.x + box.width <= viewport.width - safe.right + 1, 'right safe area');
  assert.ok(box.y >= safe.top - 1, 'top safe area');
  assert.ok(box.y + box.height <= viewport.height - safe.bottom + 1, 'bottom safe area');
}

test('same-origin admin safe areas preserve document scroll and portal dialogs', async t => {
  const server = await createServer({
    root,
    // Use the real app entry and a schema-valid synthetic list response. Do not
    // let the feature flags depend on any developer's local .env.
    envFile: false,
    define: {
      'import.meta.env.VITE_WEB_API_ENABLED': JSON.stringify('true'),
      'import.meta.env.VITE_ANALYTICS_ENABLED': JSON.stringify('false'),
      'import.meta.env.VITE_HEALTH_ENABLED': JSON.stringify('false'),
      'import.meta.env.VITE_WEBHOOKS_ENABLED': JSON.stringify('false'),
      'import.meta.env.VITE_STRICT_LIMITS_ENABLED': JSON.stringify('false'),
      'import.meta.env.VITE_REDIRECT_RULES_ENABLED': JSON.stringify('false'),
      'import.meta.env.VITE_PASSWORD_PROTECTION_ENABLED': JSON.stringify('false'),
    },
    server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false },
    logLevel: 'error',
  });
  t.after(() => server.close());
  await server.listen(0);
  const address = server.httpServer.address();
  assert.equal(address.address, '127.0.0.1');
  const origin = 'http://127.0.0.1:' + address.port;
  const engine = process.env.SHOUG_SAFE_AREA_BROWSER === 'webkit' ? webkit : chromium;
  const browser = await engine.launch();
  t.after(() => browser.close());

  async function open(sub, profile) {
    const context = await browser.newContext({ ...profile, serviceWorkers: 'block' });
    sub.after(() => context.close());
    const forbidden = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || route.request().method() !== 'GET') {
        forbidden.push(url.pathname);
        return route.abort();
      }
      // The real admin list gets a schema-valid, made-up link so the same
      // production fullscreen dialog is reached. All other reads are denied.
      if (url.pathname === '/internal/api/links') {
        const id = '00000000-0000-7000-8000-000000000001';
        return route.fulfill({json: {items: [{id, shortUrl: 'https://short.test/one',
          slug: 'one', destinationUrl: 'https://example.test/synthetic', status: 'active',
          revision: 1, createdAt: '2026-01-01T00:00:00.000Z', title: '合成リンク',
          description: null, etag: '"sl-' + id + '-v1"'}], nextCursor: null}});
      }
      // No credentials, writes, or external service.
      if (url.pathname.startsWith('/internal/api/')) {
        return route.fulfill({status: 403, contentType: 'application/json', body: '{}'});
      }
      return route.continue();
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    sub.after(() => {
      assert.deepEqual(forbidden, []);
      assert.deepEqual(errors, []);
    });
    await page.goto(origin + '/');
    await page.getByRole('banner').getByText('Shoug Link', { exact: true }).waitFor();
    return page;
  }

  await t.test('actual admin entry has viewport-fit=cover; desktop and safe-area-free view stay unchanged', async sub => {
    const page = await open(sub, { viewport: { width: 1280, height: 900 } });
    const viewport = await page.locator('meta[name=viewport]').getAttribute('content');
    assert.match(viewport, /(?:^|,)\s*viewport-fit=cover(?:,|$)/);
    assert.match(viewport, /initial-scale=1(?:,|$)/);
    assert.doesNotMatch(viewport, /user-scalable=no|maximum-scale=1/);
    const manifest = await page.request.get(origin + '/app.webmanifest');
    assert.equal((await manifest.json()).display, 'standalone');
    // Compare the real CSS mapping to each browser-reported env() value.
    const native = await page.evaluate(directions => {
      const probe = document.createElement('div');
      document.body.append(probe);
      for (const edge of directions) probe.style.setProperty('padding-' + edge, 'env(safe-area-inset-' + edge + ', 0px)');
      const css = getComputedStyle(probe);
      const values = Object.fromEntries(directions.map(edge => [edge, parseFloat(css.getPropertyValue('padding-' + edge))]));
      probe.remove();
      return values;
    }, edges);
    assert.deepEqual(await paddings(page.locator('body')), native);
    await setInsets(page, zero);
    assert.deepEqual(await paddings(page.locator('body')), zero);
    assert.equal((await page.getByRole('banner').boundingBox()).y, 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });

  await t.test('portrait status/home insets and landscape notch switch without a fixed header or clipped footer', async sub => {
    const page = await open(sub, { ...devices['iPhone 13'], viewport: {width:390,height:420} });
    await setInsets(page, portrait);
    assert.deepEqual(await paddings(page.locator('body')), portrait);
    await visibleInside(page, page.getByRole('banner'), portrait);
    assert.equal(await page.getByRole('banner').evaluate(el => getComputedStyle(el).position), 'static');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const before = await page.getByRole('banner').boundingBox();
    assert.equal(before.y, portrait.top);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => scrollY > 0);
    assert.ok((await page.getByRole('banner').boundingBox()).y < before.y, 'header scrolls normally');
    assert.ok((await page.getByRole('main').boundingBox()).y +
      (await page.getByRole('main').boundingBox()).height <= 420 - portrait.bottom + 1, 'bottom content remains reachable');

    await page.setViewportSize({width:844,height:390});
    await page.evaluate(() => window.scrollTo(0, 0));
    await setInsets(page, landscape);
    assert.deepEqual(await paddings(page.locator('body')), landscape);
    await visibleInside(page, page.getByRole('banner'), landscape);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const banner = await page.getByRole('banner').boundingBox();
    assert.ok(banner.x >= landscape.left - 1);
    assert.ok(banner.x + banner.width <= 844 - landscape.right + 1);
  });

  await t.test('a smaller visual viewport keeps the focused field and action visible together', async sub => {
    const page = await open(sub, { ...devices['iPhone 13'], viewport: { width: 320, height: 640 } });
    await setInsets(page, portrait);
    // Simulate a panned visual viewport above a software keyboard. This does
    // not emulate an iOS keyboard or change the underlying layout viewport.
    async function resize(height, offsetTop = 0) {
      await page.evaluate(([height, offsetTop]) => {
        Object.defineProperties(visualViewport, {
          height: { value: height, configurable: true },
          offsetTop: { value: offsetTop, configurable: true },
        });
        visualViewport.dispatchEvent(new Event('resize'));
        return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      }, [height, offsetTop]);
    }
    async function fits(input, action, top, bottom) {
      const field = await input.boundingBox();
      const submit = await action.boundingBox();
      assert.ok(field.y >= top - 1, 'field below the upper inset');
      assert.ok(field.y + field.height <= submit.y, 'focused field above actions');
      assert.ok(submit.y + submit.height <= bottom + 1, 'action above the keyboard');
      assert.ok(await input.evaluate(el => document.activeElement === el));
    }
    // In landscape, iOS can leave only 109 CSS pixels above the Japanese
    // keyboard. Both the complete field and the action must remain tappable.
    async function visibleTarget(control, height, offset) {
      const result = await control.evaluate(el => {
        const target = el.closest('.MuiInputBase-root') ?? el;
        const box = target.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return { box: box.toJSON(), hittable: target.contains(hit) };
      });
      const { box } = result;
      assert.ok(box.height >= 44);
      assert.ok(box.y >= offset - 1 && box.bottom <= offset + height + 1, JSON.stringify(box));
      assert.ok(box.x >= landscape.left && box.right <= 844 - landscape.right);
      assert.ok(result.hittable, 'the control receives the tap');
      return box;
    }
    async function fitsBeside(input, action, height = 109, offset = 0) {
      const field = await visibleTarget(input, height, offset);
      const submit = await visibleTarget(action, height, offset);
      assert.ok(field.right < submit.x || field.bottom <= submit.y, 'actions do not cover the input');
      assert.ok(await input.evaluate(el => document.activeElement === el));
    }
    const quick = page.getByRole('textbox', { name: 'リンク先URL' });
    const search = page.getByRole('searchbox', { name: 'リンクを検索' });
    await quick.fill('https://example.test/new');
    await page.setViewportSize({ width: 844, height: 390 });
    await setInsets(page, landscape);
    await resize(109);
    await fitsBeside(quick, button(page, '短縮する'));
    await quick.fill('example');
    await quick.press('Enter');
    const validation = page.getByRole('alert').filter({ hasText: 'http:// または https://' });
    await validation.waitFor();
    for (const height of [109, 44]) {
      await resize(height);
      const error = await validation.boundingBox();
      assert.ok(error.y >= 0 && error.y + error.height <= height);
      assert.ok(error.x >= landscape.left && error.x + error.width <= 844 - landscape.right);
      await fitsBeside(quick, button(page, '短縮する'), height);
    }
    await quick.fill('https://example.test/new');
    await resize(-1, 26);
    await fitsBeside(quick, button(page, '短縮する'), 44, 26);
    // Safari can also pan and reduce innerHeight when the keyboard first
    // opens in landscape, leaving a difference below the usual threshold.
    await page.setViewportSize({ width: 844, height: 122 });
    await resize(31, 45);
    await fitsBeside(quick, button(page, '短縮する'), 44, 45);
    await search.focus();
    await visibleTarget(search, 44, 45);
    // On rotation back the browser may keep the landscape scroll offset.
    await page.setViewportSize({ width: 320, height: 420 });
    await setInsets(page, portrait);
    await resize(310);
    const panned = await search.evaluate(el => {
      window.scrollBy(0, el.getBoundingClientRect().top + 24);
      return el.getBoundingClientRect().top;
    });
    assert.ok(panned < 0, 'the focused search field starts above the visible area');
    await resize(280);
    assert.ok((await search.boundingBox()).y >= 0);
    assert.ok(await search.evaluate(el => document.activeElement === el));
    const partial = await search.evaluate(el => {
      window.scrollBy(0, el.getBoundingClientRect().top - 12);
      return el.getBoundingClientRect().top;
    });
    assert.ok(partial > 0 && partial < 48);
    await resize(280, 48);
    assert.ok((await search.boundingBox()).y >= 48);
    await quick.focus();
    await page.setViewportSize({ width: 844, height: 390 });
    await setInsets(page, landscape);
    await resize(-1, 26);
    await button(page, '作成オプション').tap();
    await page.getByRole('dialog', { name: '作成オプション' }).waitFor({ timeout: 3000 });
    await page.setViewportSize({ width: 320, height: 640 });
    await setInsets(page, portrait);
    await resize(640);
    const slug = page.getByLabel('短縮名', { exact: true });
    await slug.fill('example');
    await resize(310, 24);
    await fits(slug, button(page, '発行'), portrait.top, 334);
    await page.setViewportSize({ width: 844, height: 390 });
    await setInsets(page, landscape);
    await resize(109);
    await fitsBeside(slug, button(page, '発行'));
    // Safari with multiple tabs reported -1 on rotation. Keep at least one
    // touch-sized row instead of collapsing the entire surface.
    await resize(-1, 48);
    await fitsBeside(slug, button(page, '発行'), 44, 48);
    assert.equal(await slug.inputValue(), 'example');
    await page.setViewportSize({ width: 320, height: 640 });
    await setInsets(page, portrait);
    await resize(640);
    await page.keyboard.press('Escape');
    assert.equal(await quick.inputValue(), 'https://example.test/new');
    const editor = await openLink(page, page.getByRole('listitem'));
    const destination = editor.getByLabel('リンク先URL');
    const save = button(editor, '保存');
    await destination.fill('https://example.test/path/to/updated');
    await resize(370, 24);
    await fits(destination, save, portrait.top, 394);
    await resize(640);
    await page.setViewportSize({ width: 844, height: 390 });
    await setInsets(page, landscape);
    await resize(226);
    await fits(destination, save, 0, 226);
    assert.equal(await destination.inputValue(), 'https://example.test/path/to/updated');
    await resize(109);
    await fitsBeside(destination, save);
    await resize(-1);
    await fitsBeside(destination, save, 44);
    const name = editor.getByLabel('名前', { exact: true });
    await name.fill('横向き');
    await resize(109);
    await fitsBeside(name, save);
    await resize(-1, 48);
    await fitsBeside(name, save, 44, 48);
    assert.equal(await destination.inputValue(), 'https://example.test/path/to/updated');
    await resize(390);
    await visibleInside(page, editor, landscape);
  });

  await t.test('fullscreen alias dialog and usual QR dialog are inset exactly once outside the body', async sub => {
    const page = await open(sub, { ...devices['iPhone 13'], viewport: {width:390,height:650} });
    const all = {top:47,right:12,bottom:34,left:10};
    await setInsets(page, all);
    await openTool(page, page.getByRole('listitem'), 'https://short.test/one の別名URLを管理');
    const alias = page.getByRole('dialog', {name:/別名URL/});
    await alias.waitFor();
    await alias.locator('xpath=ancestor::*[contains(@class,"MuiDialog-container")]').waitFor();
    assert.deepEqual(await paddings(alias.locator('xpath=ancestor::*[contains(@class,"MuiDialog-container")]')), all);
    assert.match(await alias.getAttribute('class'), /MuiDialog-paperFullScreen/);
    await visibleInside(page, alias, all);
    const aliasBox = await alias.boundingBox();
    for (const [actual, expected] of [[aliasBox.x,all.left],[aliasBox.y,all.top],
      [aliasBox.width,390-all.left-all.right],[aliasBox.height,650-all.top-all.bottom]]) {
      assert.ok(Math.abs(actual-expected)<=1, 'fullscreen inset is not doubled');
    }
    await alias.getByRole('button',{name:/^閉じる$|一覧を再取得/}).click();
    await alias.waitFor({state:'hidden'});
    // This fixture denies the alias read. Closing that error refreshes the list.
    await page.getByRole('listitem').waitFor();
    await setInsets(page, landscape);
    await page.setViewportSize({width:844,height:390});
    await rowCommand(page, page.getByRole('listitem'), 'QRコード');
    const qr = page.getByRole('dialog', {name:'QRコード'});
    await qr.waitFor();
    assert.deepEqual(await paddings(qr.locator('xpath=ancestor::*[contains(@class,"MuiDialog-container")]')), landscape);
    await visibleInside(page, qr, landscape);
    await qr.getByRole('button',{name:'閉じる',exact:true}).click();
    await qr.waitFor({state:'hidden'});
    assert.deepEqual(await paddings(page.locator('body')), landscape);
  });
});
