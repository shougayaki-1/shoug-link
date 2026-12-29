import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';
import { button, openLink } from './ui.mjs';

const engine = process.env.SHOUG_WORKSPACE_BROWSER === 'webkit' ? webkit : chromium;
const past = '2024-04-15T00:00:00.000Z', future = '2099-01-11T00:00:45.125Z';
let server, browser, origin;
before(async () => {
  server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), envFile: false,
    define: { 'import.meta.env.VITE_WEB_API_ENABLED': '"true"' },
    server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false }, logLevel: 'error',
  });
  await server.listen(0);
  origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await engine.launch();
});
after(async () => { await browser?.close(); await server?.close(); });

async function workspace(t, width, cases) {
  const context = await browser.newContext({ viewport: { width, height: width === 320 ? 640 : 850 },
    isMobile: width === 320, hasTouch: width === 320, serviceWorkers: 'block', timezoneId: 'America/New_York' });
  const page = await context.newPage();
  const errors = [], writes = [];
  page.setDefaultTimeout(6000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (/invalid form control/.test(message.text())) errors.push(message.text()); });
  t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
  const items = cases.map((settings, index) => {
    const id = '019c181a-0000-7000-8000-' + String(index + 1).padStart(12, '0');
    const slug = 'item-' + index;
    return { id, slug, status: 'paused', startsAt: null, expiresAt: null, title: '資料 ' + index,
      description: null, destinationUrl: 'https://example.test/', shortUrl: 'https://s.example.test/' + slug,
      revision: 1, etag: '"sl-' + id + '-v1"', createdAt: '2023-01-01T00:00:00.000Z', ...settings };
  });
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    const resource = url.pathname.split('/').pop();
    if (url.origin !== origin) { errors.push('unexpected origin'); return route.abort(); }
    if (!url.pathname.startsWith('/internal/api/')) return route.continue();
    if (resource === 'csrf') return route.fulfill({ json: { token: '1234567890.' + 'f'.repeat(64) } });
    if (request.method() === 'GET' && ['links', 'tags', 'folders'].includes(resource)) {
      return route.fulfill({ json: { items: resource === 'links' ? items : [], nextCursor: null } });
    }
    const item = items.find(row => row.id === resource);
    if (request.method() === 'PATCH' && item) {
      writes.push({ id: item.id, body: request.postDataJSON() });
      if (request.headers()['if-match'] !== item.etag) return route.fulfill({ status: 412 });
      Object.assign(item, request.postDataJSON(), { revision: item.revision + 1 });
      item.etag = '"sl-' + item.id + '-v' + item.revision + '"';
      const { etag, ...json } = item;
      return route.fulfill({ json, headers: { etag } });
    }
    errors.push('unexpected ' + request.method() + ' ' + resource);
    return route.abort();
  });
  await page.goto(origin);
  const rows = page.getByRole('listitem');
  await rows.first().waitFor();
  return { page, rows, writes, items };
}

const summary = editor => editor.getByText('説明・タグ・公開期間', { exact: true });
async function checkIssue(input, text) {
  await input.page().getByRole('alert').filter({ hasText: text }).waitFor();
  assert.equal(await input.getAttribute('aria-invalid'), 'true');
  assert.ok(await input.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return el.closest('details').open && document.activeElement === el &&
      document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === el &&
      document.getElementById(el.getAttribute('aria-describedby'))?.textContent.includes('日時');
  }));
}
async function batch(page, action) {
  await button(page, '複数選択').click();
  await page.getByRole('checkbox', { name: 'このページをすべて選択' }).check();
  await button(page, '一括操作').click();
  await button(page, action).click();
  return page.getByRole('dialog');
}

for (const width of [1440, 320]) test('a reversed period opens and focuses the field, then saves a corrected date at ' + width, async t => {
  const { page, rows, writes } = await workspace(t, width, [{ status: 'active' }]);
  const editor = await openLink(page, rows.first());
  const start = editor.getByLabel('開始日時'), end = editor.getByLabel('終了日時');
  await summary(editor).click();
  await start.fill('2099-01-11T09:00');
  await end.fill('2099-01-10T10:00');
  await summary(editor).click();
  await button(editor, '保存').click();
  await checkIssue(end, '終了日時は開始日時より後にしてください。');
  assert.equal(writes.length, 0);
  await end.fill('2099-01-12T00:00');
  await editor.getByText(/保存後は公開予定/).first().waitFor();
  assert.ok(await editor.evaluate(el => el.scrollWidth <= el.clientWidth));
  await end.press('Control+Enter');
  await page.getByText(/変更を保存しました。公開予定です/).waitFor();
  assert.deepEqual(writes.map(write => write.body), [
    { startsAt: '2099-01-11T00:00:00.000Z', expiresAt: '2099-01-11T15:00:00.000Z' },
  ]);
});

// Chromium exposes editable date segments. WebKit provides a native picker instead.
if (engine === chromium) test('an unfinished date is never submitted as an explicit removal', async t => {
  const { page, rows, writes } = await workspace(t, 1440, [{ status: 'active', expiresAt: past }]);
  const editor = await openLink(page, rows.first());
  await summary(editor).click();
  const end = editor.getByLabel('終了日時');
  await end.focus();
  await end.press('Backspace');
  assert.ok(await end.evaluate(el => el.validity.badInput && el.value === ''));
  await summary(editor).click();
  await editor.getByLabel('名前', { exact: true }).fill('修正後');
  await button(editor, '保存').click();
  await checkIssue(end, /終了日時を最後まで入力/);
  assert.equal(writes.length, 0);
  await end.fill('2099-01-12T00:00');
  await end.fill('');
  await editor.getByText('保存後は公開期間内').waitFor();
  await button(editor, '保存').click();
  await editor.waitFor({ state: 'detached' });
  assert.deepEqual(writes.map(write => write.body), [{ title: '修正後', expiresAt: null }]);
  const dialog = await batch(page, '公開期限を変更（1件）');
  const bulkEnd = dialog.getByLabel('終了日時（日本時間）');
  await bulkEnd.fill('2099-03-12T00:00');
  await bulkEnd.focus();
  await bulkEnd.press('Backspace');
  await dialog.getByRole('alert').filter({ hasText: '終了日時を分まで入力' }).waitFor();
  assert.ok(await button(dialog, '期限を変更する').isDisabled());
  assert.equal(await dialog.locator('.sl-bulk-summary').count(), 0);
  assert.equal(writes.length, 1);
});

test('resume previews an expired link with the section closed, and can be revised before saving', async t => {
  const { page, rows, writes } = await workspace(t, 320, [{ expiresAt: past }]);
  const editor = await openLink(page, rows.first());
  await editor.getByLabel('公開設定').selectOption('active');
  await editor.getByText('保存後は期間終了').waitFor();
  assert.match(await editor.innerText(), /2024-04-15 09:00/);
  assert.ok(await editor.evaluate(el => el.querySelector('p.sl-hint[role=status]').getBoundingClientRect().bottom
    <= el.querySelector('.sl-save').getBoundingClientRect().top));
  assert.equal(await summary(editor).evaluate(el => el.parentElement.open), false);
  await summary(editor).click();
  await editor.getByLabel('終了日時').fill('2099-01-10T00:00');
  await editor.getByText('保存後は公開期間内').waitFor();
  await editor.getByLabel('終了日時').fill('2024-04-15T09:00');
  await editor.getByText('保存後は期間終了').waitFor();
  await button(editor, '保存').click();
  await page.getByText(/変更を保存しました。期間終了のため転送しません/).waitFor();
  assert.deepEqual(writes.map(write => write.body), [{ status: 'active' }]);
});

test('a missing date cannot be mistaken for a blank while editing another setting', async t => {
  const { page, rows, writes } = await workspace(t, 1440, [{ startsAt: undefined, expiresAt: past }]);
  const editor = await openLink(page, rows.first());
  await editor.getByText(/公開期間未確認。再開/).waitFor();
  assert.ok(await editor.getByLabel('公開設定').evaluate(select =>
    select.value === 'paused' && select.querySelector('option[value=active]').matches(':disabled')));
  await summary(editor).click();
  assert.equal(await editor.locator('input[type=datetime-local]').count(), 0);
  await editor.getByLabel('名前', { exact: true }).fill('追記');
  await button(editor, '保存').click();
  await editor.waitFor({ state: 'detached' });
  assert.deepEqual(writes.map(write => write.body), [{ title: '追記' }]);
});

test('bulk resume separates changed settings, periods and unavailable rows at 320px', async t => {
  const { page, writes, items } = await workspace(t, 320, [
    { startsAt: future }, { expiresAt: past }, {}, { startsAt: undefined, expiresAt: future },
  ]);
  const dialog = await batch(page, '停止中のリンクを再開（4件）');
  await dialog.getByText('変更対象 3 / 4 件').waitFor();
  const detail = dialog.locator('.sl-bulk-row'), summary = dialog.locator('.sl-bulk-summary');
  const counts = /公開期間内 1 件・公開予定（開始前） 1 件・期間終了 1 件/;
  assert.match(await summary.innerText(), counts);
  assert.match(await detail.nth(0).innerText(), /公開予定（開始前）.*2099-01-11 09:00:45.125/s);
  assert.match(await detail.nth(1).innerText(), /期間終了/);
  assert.match(await detail.nth(2).innerText(), /公開期間内/);
  assert.match(await detail.nth(3).innerText(), /対象外.*公開期間未確認/s);
  assert.doesNotMatch(await detail.nth(3).innerText(), /開始指定なし/);
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.route('**/internal/api/links/' + items[1].id, route => route.fulfill({ status: 503 }), { times: 1 });
  await button(dialog, '再開する').click();
  await dialog.getByText(/再開済み 1 \/ 3 件/).waitFor();
  assert.match(await summary.innerText(), /完了分.*公開予定（開始前） 1 件/);
  assert.doesNotMatch(await summary.innerText(), /公開期間内|期間終了/);
  assert.match(await detail.nth(1).innerText(), /結果未確認/);
  await button(dialog, '未確認・未実行分を再試行').click();
  await dialog.getByText(/再開済み 3 \/ 3 件/).waitFor();
  assert.match(await summary.innerText(), counts);
  assert.deepEqual(writes, items.slice(0, 3).map(item => ({ id: item.id, body: { status: 'active' } })));
});

test('changing or clearing a bulk end never resumes a paused link', async t => {
  const { page, writes } = await workspace(t, 320, [{ status: 'active', expiresAt: past }, { expiresAt: future }]);
  const dialog = await batch(page, '公開期限を変更（2件）');
  await dialog.getByLabel('終了日時（日本時間）').fill('2023-02-14T09:00');
  await dialog.getByText(/期間終了 1 件・停止中 1 件/).waitFor();
  await dialog.getByLabel('終了日時の扱い').selectOption('clearExpiry');
  await dialog.getByText(/公開期間内 1 件・停止中 1 件/).waitFor();
  await button(dialog, '期限を解除する').click();
  await dialog.getByText('期限変更済み 2 / 2 件').waitFor();
  assert.deepEqual(writes.map(write => write.body), [{ expiresAt: null }, { expiresAt: null }]);
});

test('a confirmation left open tracks the start and expiry without sending any changes', async t => {
  const { page, writes } = await workspace(t, 1440, [
    { startsAt: '2030-01-01T00:01:00.000Z', expiresAt: '2030-01-01T00:03:00.000Z' },
  ]);
  await page.clock.install({ time: new Date('2030-01-01T00:00:00.000Z') });
  const dialog = await batch(page, '停止中のリンクを再開（1件）');
  const summary = dialog.locator('.sl-bulk-summary');
  await summary.getByText(/公開予定（開始前） 1 件/).waitFor();
  await page.clock.fastForward(120_000);
  await summary.getByText(/公開期間内 1 件/).waitFor();
  await page.clock.fastForward(120_000);
  await summary.getByText(/期間終了 1 件/).waitFor();
  assert.equal(writes.length, 0);
  await button(dialog, 'キャンセル').click();
});
