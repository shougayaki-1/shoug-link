import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';
import { button, closeLink, openLink, openTool, pane, rowCommand, toggleFavorite , startExport } from './ui.mjs';
import { createOptionTests } from './create-options-ui.mjs';
import { classificationTests } from './classification-ui.mjs';

// Exercise the real entry with controlled ordering/failures. The signed
// Worker suite covers the corresponding API calls against SQLite.
let server, browser, origin;
before(async () => {
  server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    envFile: false,
    define: Object.fromEntries(['WEB_API', 'ANALYTICS', 'HEALTH', 'WEBHOOKS', 'STRICT_LIMITS',
      'REDIRECT_RULES', 'PASSWORD_PROTECTION'].map(flag =>
      ['import.meta.env.VITE_' + flag + '_ENABLED', JSON.stringify(String(flag === 'WEB_API'))])),
    server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false },
    logLevel: 'error',
  });
  await server.listen(0);
  origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await (process.env.SHOUG_WORKSPACE_BROWSER === 'webkit' ? webkit : chromium).launch();
});
after(async () => {
  await browser?.close();
  await server?.close();
});

const id = n => '019c181a-0000-7000-8000-' + String(n).padStart(12, '0');
const etag = (id, version) => '"sl-' + id + '-v' + version + '"';
function fixture(n) {
  const slug = n === 30 ? 's'.repeat(64) : 'item-' + n;
  return {
    id: id(n), slug, title: n === 30 ? '日本語とLongName'.repeat(35) : '資料 ' + n,
    destinationUrl: 'https://example.test/path/' + n + '?q=' + 'a'.repeat(n === 30 ? 700 : 10),
    shortUrl: 'https://s.example.test/' + slug, createdAt: '2026-01-01T00:00:00.000Z',
    status: 'active', etag: etag(id(n), 1), revision: 1, description: null,
    folderId: null, tagIds: [], isFavorite: n === 1, startsAt: null, expiresAt: null,
  };
}
const rows = page => page.getByRole('listitem');
const nav = page => page.getByRole('navigation', { name: 'メイン' });
const sheet = page => page.getByRole('dialog');
const search = page => page.getByRole('searchbox');
const detailButton = row => row.getByRole('button', { name: / の詳細（/ });
const focused = locator => locator.evaluate(el => el === document.activeElement);
const noOverflow = locator => locator.evaluate(el => el.scrollWidth <= el.clientWidth + 1);
const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));

async function workspace(t, width = 390, height = 844, colorScheme = 'light') {
  const context = await browser.newContext({
    viewport: { width, height }, hasTouch: width < 1100, isMobile: width < 680,
    colorScheme, locale: 'ja-JP', serviceWorkers: 'block',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  t.after(async () => { await context.close(); assert.deepEqual(errors, []); });
  await page.addInitScript(() => {
    window.copies = [];
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) {
        if (window.denyCopy) throw new Error('denied');
        window.copies.push(text);
      },
    } });
  });
  const items = Array.from({ length: 30 }, (_, index) => fixture(index + 1));
  const reads = [];
  const writes = [];
  const holds = new Map();
  let nextRead;
  function holdNextRead() {
    const release = Promise.withResolvers();
    nextRead = release.promise;
    return release.resolve;
  }
  // Pause the actual response until another UI operation has completed.
  function holdNextPatch(item) {
    const sent = Promise.withResolvers();
    const release = Promise.withResolvers();
    holds.set(item.id, { sent, release });
    return { sent: sent.promise, release: release.resolve };
  }
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== origin) {
      errors.push('Unexpected external request');
      return route.abort();
    }
    if (!url.pathname.startsWith('/internal/api/')) return route.continue();
    const resource = url.pathname.split('/').pop();
    if (resource === 'csrf') return route.fulfill({ json: { token: '1234567890.' + 'f'.repeat(64) } });
    if (req.method() === 'GET') {
      if (['folders', 'tags'].includes(resource)) return route.fulfill({ json: { items: [], nextCursor: null } });
      if (resource === 'links') {
        const query = Object.fromEntries(url.searchParams);
        reads.push(query);
        const pending = nextRead;
        nextRead = undefined;
        if (pending) await pending;
        const visible = query.favorite ? items.filter(item => item.isFavorite) : items;
        const second = !!query.cursor;
        return route.fulfill({ json: {
          items: second ? visible.slice(5) : query.q ? visible.slice(0, 5) : visible,
          nextCursor: !second && query.q ? 'page-two' : null,
        } });
      }
    } else {
      writes.push({ headers: req.headers(), method: req.method(), body: req.postDataJSON() });
      const item = items.find(row => row.id === resource);
      if (req.method() === 'PATCH' && item) {
        const hold = holds.get(resource);
        if (hold) {
          holds.delete(resource);
          hold.sent.resolve();
          await hold.release.promise;
        }
        if (item.etag !== req.headers()['if-match']) return route.fulfill({ status: 412 });
        Object.assign(item, req.postDataJSON(), { revision: item.revision + 1, etag: etag(item.id, item.revision + 1) });
        const { etag: version, ...json } = item;
        return route.fulfill({ json, headers: { etag: version } });
      }
    }
    errors.push(req.method() + ' ' + resource);
    return route.fulfill({ status: 404 });
  });
  await page.goto(origin);
  await rows(page).first().waitFor();
  return { page, items, reads, writes, holdNextPatch, holdNextRead };
}

test('folder navigation is inline, shows direct children and parent breadcrumb, and creates with the chosen parent', async t => {
  const {page}=await workspace(t,390,844,'dark');
  const top={id:id(150),name:'学校',parentId:null,sortOrder:0};
  const child={id:id(151),name:'行事',parentId:top.id,sortOrder:0};
  const unrelated={id:id(152),name:'個人',parentId:null,sortOrder:0};
  const folders=[top,child,unrelated], writes=[];
  await page.route('**/internal/api/folders?*', route=>route.fulfill({json:{items:folders,nextCursor:null}}));
  await page.route('**/internal/api/folders', route=>{
    const req=route.request();if(req.method()!=='POST')return route.fallback();
    const body=req.postDataJSON();writes.push(body);const item={id:id(153),name:body.name,parentId:body.parentId,sortOrder:0};folders.push(item);return route.fulfill({status:201,json:item});
  });
  await button(nav(page),'フォルダ').tap();
  const hierarchy=page.getByRole('region',{name:'フォルダ階層'});
  await button(hierarchy,'学校').waitFor();
  assert.equal(await button(hierarchy,'行事').count(),0);
  assert.ok(await noOverflow(hierarchy));
  await button(hierarchy,'学校').tap();
  await button(hierarchy,'行事').waitFor();
  assert.equal(await button(hierarchy,'個人').count(),0);
  await button(hierarchy,'行事').tap();
  const crumb=hierarchy.getByRole('navigation',{name:'フォルダの階層'});
  await button(crumb,'行事').waitFor();
  assert.equal(await button(crumb,'学校').count(),1);
  await button(hierarchy,'フォルダ・タグを管理').tap();
  const manager=page.getByRole('region',{name:'フォルダ・タグを管理'});
  await manager.getByLabel('分類名').fill('資料');
  assert.equal(await manager.getByRole('combobox',{name:'新しいフォルダの作成先'}).inputValue(),child.id);
  await button(manager,'選択フォルダ内に作成').tap();
  await manager.getByText('資料を作成しました。').waitFor();
  await button(hierarchy,'資料').waitFor();
  assert.deepEqual(writes,[{name:'資料',parentId:child.id}]);
  await button(manager,'閉じる').tap();
  await page.goBack();
  await button(hierarchy,'行事').waitFor();
  assert.equal(await page.getByRole('dialog',{name:'フォルダ'}).count(),0);
  await button(crumb,'フォルダ').tap();
  await button(hierarchy,'個人').waitFor();
  assert.equal(await button(hierarchy,'行事').count(),0);
});

test('options issue directly from empty URL, retain draft on uncertain receipt and reuse the exact key', async t => {
  const { page } = await workspace(t, 390, 844, 'dark');
  const create = page.getByRole('region', { name:'リンクを短縮' });
  const options = page.getByRole('dialog', { name:'作成オプション' });
  const attempts = [];
  const item = fixture(91), destinationUrl = 'https://example.test/direct', slug = 'direct';
  await page.route('**/internal/api/links', route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    attempts.push({ key:req.headers()['idempotency-key'], body:req.postDataJSON() });
    if (attempts.length === 1) return route.fulfill({ status:503 });
    return route.fulfill({ status:201, headers:{ etag:item.etag }, json:{ id:item.id, revision:1,
      slug, shortUrl:'https://s.example.test/'+slug, destinationUrl, status:'active', createdAt:item.createdAt } });
  });
  await button(create,'作成オプション').tap();
  const url = options.getByLabel('リンク先URL', {exact:true});
  assert.ok(await button(options,'発行').isDisabled());
  await url.fill('javascript:alert(1)');
  assert.ok(await button(options,'発行').isDisabled());
  await url.fill(destinationUrl);
  await options.getByLabel('名前',{exact:true}).fill('直接発行');
  await options.getByLabel('短縮名',{exact:true}).fill('DIRECT');
  assert.ok(await noOverflow(options));
  await button(options,'発行').tap();
  await create.getByText(/結果を確認できません/).waitFor();
  assert.equal(attempts.length,1);
  assert.equal(await create.getByLabel('リンク先URL',{exact:true}).inputValue(),destinationUrl);
  assert.equal(await button(create,'URLをコピー').count(),0);
  await button(create,'同じ操作を再試行').tap();
  await button(create,'URLをコピー').waitFor();
  assert.equal(await create.getByLabel('短縮URL',{exact:true}).inputValue(),'https://s.example.test/direct');
  assert.equal(attempts.length,2);
  assert.ok(attempts[0].key);
  assert.deepEqual(attempts[1],attempts[0]);
  assert.deepEqual(attempts[0].body,{destinationUrl,title:'直接発行',slug});
});

test('touch copy uses the short URL, rejection selects it, the sheet restores focus, and the last row clears navigation', async t => {
  const { page, items } = await workspace(t, 320, 640, 'dark');
  const first = rows(page).first();
  const copy = button(first, items[0].shortUrl + ' をコピー');
  await copy.tap();
  await page.getByText('コピーしました。', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.copies), [items[0].shortUrl]);
  assert.equal(await pane(page).count(), 0);
  await page.evaluate(() => { window.denyCopy = true; });
  await copy.tap();
  const manual = sheet(page).getByRole('textbox', { name: '短縮URL' });
  await manual.waitFor();
  await frame(page);
  assert.equal(await manual.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), items[0].shortUrl);
  assert.ok(await focused(manual));
  assert.equal(await page.getByText('コピーしました。', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  const more = button(first, items[0].shortUrl + ' の操作');
  await more.focus();
  await more.press('Enter');
  await button(sheet(page), '編集').waitFor();
  assert.ok(await sheet(page).evaluate(el => el.contains(document.activeElement)));
  await page.keyboard.press('Escape');
  await sheet(page).waitFor({ state: 'hidden' });
  assert.ok(await focused(more));
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = rows(page).last();
  const box = await last.boundingBox();
  assert.ok(box.y + box.height <= (await nav(page).boundingBox()).y);
  await last.getByRole('button', { name: / の操作$/ }).tap();
  assert.ok(await noOverflow(sheet(page)));
  await button(sheet(page), '編集').tap();
  assert.equal(await pane(page).locator('h3').first().textContent(), items.at(-1).title);
  const heading = pane(page).locator('h3').first();
  assert.ok((await heading.boundingBox()).height < 65);
  await button(pane(page), '全文を表示').tap();
  assert.ok((await heading.boundingBox()).height > 65);
  await button(pane(page), '折りたたむ').tap();
  assert.equal(await pane(page).getByLabel('リンク先URL').inputValue(), items.at(-1).destinationUrl);
  assert.ok(await noOverflow(pane(page)));
  assert.ok(await noOverflow(page.locator('html')));
  assert.ok(!await nav(page).isVisible());
  await closeLink(page);
  await frame(page);
  assert.ok(await focused(last.getByRole('button', { name: / の操作$/ })));
  await button(nav(page), 'リンク').tap();
  await frame(page);
  assert.equal(await page.evaluate(() => scrollY), 0);
});

test('composition, pending navigation, server cursor, browser Back, draft and scrolling survive a save', async t => {
  const { page, reads, writes, holdNextRead } = await workspace(t);
  const input = search(page);
  await input.focus();
  await input.dispatchEvent('compositionstart');
  await input.fill('しりょ');
  await page.waitForTimeout(320); // Longer than the 240 ms debounce.
  assert.deepEqual(reads, [{}]);
  await input.fill('資料');
  await input.dispatchEvent('compositionend');
  await page.getByText(/1ページ目・5件/).waitFor();
  assert.deepEqual(reads, [{}, { q: '資料' }]);
  await input.fill('取り消す');
  await button(nav(page), 'お気に入り').tap();
  await page.getByRole('heading', { name: 'お気に入り' }).waitFor();
  await page.waitForTimeout(320);
  assert.deepEqual(reads.slice(2), [{ favorite: 'true' }]);
  assert.equal(await input.inputValue(), '');
  await button(nav(page), 'リンク').tap();
  await input.fill('資');
  await input.fill('資料');
  await page.getByRole('combobox', { name: '並び順' }).selectOption('oldest');
  await page.getByText(/1ページ目・5件（古い順）/).waitFor();
  await button(page, '次へ').tap();
  await page.getByText(/2ページ目・25件（古い順）/).waitFor();
  const target = rows(page).nth(14);
  await target.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const { y: before, height } = await page.evaluate(() => ({ y: scrollY, height: document.documentElement.scrollHeight }));
  assert.ok(before > 500);
  await detailButton(target).tap();
  const name = pane(page).getByLabel('名前', { exact: true });
  await name.fill('資料の新しい名前');
  await page.goBack();
  await button(page, '編集を続ける').tap();
  assert.equal(await name.inputValue(), '資料の新しい名前');
  // Force history restoration to paint before the refreshed list arrives.
  // A collapsing toolbar or pager here moves the row a second time.
  const resume = holdNextRead();
  try {
    await button(pane(page), '保存').tap();
    await page.getByRole('region', { name: 'リンク一覧' }).getByText('読み込み中…', { exact: true }).waitFor();
    await frame(page);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), height);
    assert.ok(Math.abs(await page.evaluate(() => scrollY) - before) < 3);
  } finally {
    resume();
  }
  await target.getByText('資料の新しい名前', { exact: true }).waitFor();
  await frame(page);
  assert.deepEqual(writes.map(w => w.body), [{ title: '資料の新しい名前' }]);
  assert.deepEqual(reads.at(-1), { q: '資料', cursor: 'page-two', sort: 'oldest' });
  assert.equal(await input.inputValue(), '資料');
  assert.ok(Math.abs(await page.evaluate(() => scrollY) - before) < 3);
  assert.ok(await focused(detailButton(target)));
  assert.equal(new URL(page.url()).searchParams.has('cursor'), false);
});

for (const width of [1280,320]) test('Forward returns to the visible detail without losing a private search or the current page at '+width,async t=>{
  const {page,reads,items,writes}=await workspace(t,width,780);
  await page.getByRole('combobox',{name:'状態'}).selectOption('active');
  await page.waitForURL(url=>url.searchParams.get('status')==='active');
  const url=page.url();
  const q='https://example.test/path?private=sample';
  await search(page).fill(q);
  await search(page).press('Enter');
  await button(page,'次へ').click();
  const second=page.getByText(/2ページ目・25件/);
  await second.waitFor();
  const row=rows(page).nth(18);
  await row.evaluate(el=>el.scrollIntoView({block:'center'}));
  const position=()=>row.evaluate(el=>el.getBoundingClientRect().top);
  const initial=await position();
  await openLink(page,row);
  const name=pane(page).getByLabel('名前',{exact:true});
  const expected=await name.inputValue();
  const count=reads.length;
  const length=await page.evaluate(()=>history.length);
  for (let i=0;i<2;i++) {
    await page.goBack();
    await pane(page).waitFor({state:'detached'});
    await frame(page);
    await second.waitFor();
    assert.equal(await search(page).inputValue(),q);
    assert.ok(await focused(detailButton(row)));
    assert.ok(Math.abs(await position()-initial)<2);
    await page.goForward();
    await pane(page).waitFor();
    assert.equal(await name.inputValue(),expected);
    assert.equal(page.url(),url);
    assert.deepEqual(await page.evaluate(()=>[history.state,history.length]),[{shougDetail:true},length]);
  }
  await closeLink(page);
  await frame(page);
  assert.equal(reads.length,count);
  // A later refresh must not resurrect a row that left the list.
  items.splice(5+18,1);
  await toggleFavorite(page,rows(page).first());
  const refreshed=page.getByText(/2ページ目・24件/);
  await refreshed.waitFor();
  assert.equal(writes.length,1);
  assert.equal(reads.length,count+1);
  await page.goForward();
  await frame(page);
  assert.equal(await pane(page).count(),0);
  await page.goBack();
  await frame(page);
  await refreshed.waitFor();
  assert.equal(await search(page).inputValue(),q);
  assert.equal(reads.length,count+1);
  await page.goBack();
  await page.waitForURL(origin+'/');
  await rows(page).nth(28).waitFor();
  assert.equal(await rows(page).count(),29);
  assert.equal(await page.getByRole('navigation',{name:'一覧のページ'}).count(),0);
  assert.equal(await search(page).inputValue(),'');
  assert.deepEqual(reads.at(-1),{});
});

test('a private URL search never consumes the previous list history entry', async t => {
  const { page, reads } = await workspace(t, 1440, 900);
  await button(nav(page), 'お気に入り').click();
  await page.getByRole('heading', { name: 'お気に入り' }).waitFor();
  const original = page.url();
  const input = search(page);
  async function submit(text) {
    const response = page.waitForResponse(r => new URL(r.url()).searchParams.get('q') === text);
    await input.fill(text);
    await input.press('Enter');
    await response;
    assert.ok(await focused(input));
  }
  const url = 'https://example.test/path?private=sample';
  await submit(url);
  assert.equal(page.url(), original);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(history.state)), /example\.test|private/);
  await submit('週');
  await submit('週報');
  assert.equal(new URL(page.url()).searchParams.get('q'), '週報');
  await page.goBack();
  assert.equal(page.url(), original);
  await page.getByRole('heading', { name: 'お気に入り' }).waitFor();
  await rows(page).first().waitFor();
  assert.equal(await input.inputValue(), '');
  assert.deepEqual(reads.at(-1), { favorite: 'true' });
  await submit('月報');
  await page.goBack();
  assert.equal(page.url(), original);
});

test('one draft across breakpoints, independent selection and guarded switching without losing keyboard focus', async t => {
  const { page, writes } = await workspace(t, 1440, 900);
  const first = rows(page).first();
  const next = rows(page).nth(1);
  const wide = (await first.boundingBox()).width;
  await detailButton(first).focus();
  await page.keyboard.press('ArrowDown');
  assert.ok(await focused(detailButton(next)));
  await page.keyboard.press('End');
  assert.ok(await focused(detailButton(rows(page).last())));
  await page.keyboard.press('Home');
  assert.ok(await focused(detailButton(first)));
  await page.keyboard.press('Enter');
  const detail = pane(page);
  const box = await detail.boundingBox();
  assert.ok(box.width >= 320 && box.width <= 380);
  assert.ok((await first.boundingBox()).width < wide);
  const name = detail.getByLabel('名前', { exact: true });
  await name.fill('入力中');
  await detailButton(next).click();
  await button(page, '編集を続ける').click();
  await next.getByRole('checkbox').check();
  await page.getByText('1件を選択').waitFor();
  for (const [width, height] of [[1024, 768], [768, 1024], [320, 640], [844, 390], [390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(overlay => !!document.querySelector('aside[aria-modal=true]') === overlay, width < 1100);
    await frame(page);
    assert.ok(await noOverflow(page.locator('html')), String(width));
    assert.ok(await noOverflow(detail), String(width));
    assert.equal(await name.inputValue(), '入力中');
    if (width >= 680 && width < 1100) assert.ok((await page.locator('.sl-nav').boundingBox()).width < 100);
    if (width < 680) {
      const back = button(detail, '一覧に戻る');
      await back.focus();
      await page.keyboard.press('Shift+Tab');
      assert.ok(await detail.evaluate(el => el.contains(document.activeElement)));
      await page.keyboard.press('Tab');
      assert.ok(await focused(back));
    }
  }
  assert.ok(await next.getByRole('checkbox').isChecked());
  await button(page, '選択解除').click();
  await page.keyboard.press('Escape');
  await button(page, '破棄する').click();
  await detail.waitFor({ state: 'detached' });
  await frame(page);
  assert.equal((await first.boundingBox()).width, wide);
  assert.ok(await focused(detailButton(first)));
  assert.deepEqual(writes, []);
});

test('a revision conflict on another action must never rebase the active draft onto newer data', async t => {
  const { page, items, writes } = await workspace(t, 1440, 900);
  const first = rows(page).first();
  const detail = await openLink(page, first);
  const name = detail.getByLabel('名前', { exact: true });
  await name.fill('作業中の名前');
  items[0].revision = 2;
  items[0].etag = etag(items[0].id, 2);
  items[0].title = '別端末で変更';
  await toggleFavorite(page, rows(page).nth(1));
  await first.getByText('別端末で変更').waitFor();
  await toggleFavorite(page, first);
  await sheet(page).getByText(/別の変更があるため/).waitFor();
  assert.equal(writes[1].headers['if-match'], etag(items[0].id, 1));
  await button(sheet(page), '一覧を再取得').click();
  assert.equal(await name.inputValue(), '作業中の名前');
  assert.equal(items[0].title, '別端末で変更');
  await rowCommand(page, rows(page).nth(1), 'ごみ箱に移動');
  await page.route('**/internal/api/links/' + items[1].id, async route => {
    assert.equal(route.request().method(), 'DELETE');
    const [removed] = items.splice(1, 1);
    const { etag: previous, ...data } = removed;
    data.status = 'deleted';
    data.revision++;
    return route.fulfill({ json: data, headers: { etag: etag(data.id, data.revision) } });
  });
  await button(sheet(page), 'ごみ箱に移動').click();
  await page.getByText('ごみ箱に移動しました。').waitFor();
  await rows(page).nth(1).getByText('資料 3', { exact: true }).waitFor();
  assert.equal(await name.inputValue(), '作業中の名前');
});

createOptionTests(workspace, fixture);
classificationTests(workspace, fixture);

test('an unconfirmed issuance rechecks the visible regular page without losing the search or edit',async t=>{
  const {page,reads}=await workspace(t,1280);
  await search(page).fill('資料');
  await search(page).press('Enter');
  await button(page,'次へ').click();
  await rows(page).first().getByText('資料 6',{exact:true}).waitFor();
  const detail=await openLink(page,rows(page).first());
  const name=detail.getByLabel('名前',{exact:true});
  await name.fill('編集中');
  const create=page.getByRole('region',{name:'リンクを短縮'});
  await page.route('**/internal/api/links',route=>route.request().method()==='POST'
    ? route.fulfill({status:503}) : route.fallback());
  const n=reads.length;
  await create.getByLabel('リンク先URL',{exact:true}).fill('https://example.test/new');
  await button(create,'短縮する').click();
  await create.getByText(/結果を確認できません/).waitFor();
  await page.locator('.sl-results[aria-busy=false]').waitFor();
  assert.deepEqual(reads.slice(n),[{q:'資料',cursor:'page-two'}]);
  assert.equal(await name.inputValue(),'編集中');
  assert.equal(await sheet(page).count(),0);
});

for (const width of [320,1280]) test('an uncertain creation can now match the beginning of a previously exhausted primary search at '+width,async t=>{
  const {page}=await workspace(t,width,800);
  const target=fixture(2000);
  const cursors=[];
  let write;
  await page.route('**/internal/api/links?*',route=>{
    const params=new URL(route.request().url()).searchParams;
    if (params.get('q')===target.shortUrl) return route.fulfill({json:{items:[],nextCursor:null}});
    if (params.get('q')!==target.slug || params.get('limit')!=='200') return route.fallback();
    const cursor=Number(params.get('cursor') || 0);
    cursors.push(cursor);
    if (write && !cursor) return route.fulfill({json:{items:[target],nextCursor:'1'}});
    const items=Array.from({length:200},(_,i)=>({...fixture(300+cursor*200+i),title:'資料 '+target.slug}));
    return route.fulfill({json:{items,nextCursor:cursor===2 ? null : String(cursor+1)}});
  });
  await page.route('**/internal/api/links',route=>{
    if(route.request().method()!=='POST') return route.fallback();
    write=route.request().postDataJSON();
    return route.fulfill({status:503});
  });
  await search(page).fill(target.shortUrl);
  await search(page).press('Enter');
  await button(page,'短縮URLで探す').click();
  await page.getByText(/候補を400件/).waitFor();
  await button(page,'続きを探す').click();
  await page.getByText('この条件で一致する主URLはありません。').waitFor();
  assert.deepEqual(cursors,[0,1,2]);
  const create=page.getByRole('region',{name:'リンクを短縮'});
  await create.getByLabel('リンク先URL',{exact:true}).fill(target.destinationUrl);
  await button(create,'作成オプション').click();
  await sheet(page).getByLabel('短縮名',{exact:true}).fill(target.slug);
  await button(sheet(page),'発行').click();
  await create.getByText(/結果を確認できません/).waitFor();
  await page.locator('.sl-results[aria-busy=false]').waitFor();
  assert.equal(write.slug,target.slug);
  assert.deepEqual(cursors,[0,1,2,0]);
  assert.equal(await search(page).inputValue(),target.shortUrl);
  assert.equal(await rows(page).count(),1);
  assert.equal(await rows(page).first().getAttribute('id'),'row-'+target.id);
  assert.equal(await button(create,'同じ操作を再試行').count(),1);
  assert.equal(await button(create,'URLをコピー').count(),0);
});

for (const width of [320, 1280]) test('resume one of two uncertain creations without replacing an unsent draft at ' + width, async t => {
  const { page } = await workspace(t, width, 640);
  const create = page.getByRole('region', { name:'リンクを短縮' });
  const input = create.getByLabel('リンク先URL', { exact:true });
  const calls = [];
  const saved = new Map();
  const destinationUrl = 'https://target.test/doc?item=7#notes';
  const unfinished = 'https://draft.test/working?item=';
  await page.route('**/internal/api/links', async route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    const key = req.headers()['idempotency-key'];
    const body = req.postDataJSON();
    calls.push({key, body});
    if (!saved.has(key)) {
      saved.set(key, { ...body, index:100 + saved.size });
      return route.fulfill({ status:503 });
    }
    const { index, slug, destinationUrl } = saved.get(key);
    return route.fulfill({ status:201, headers:{ etag:etag(id(index),1) }, json:{
      id:id(index), revision:1, slug, shortUrl:'https://s.example.test/' + slug, destinationUrl,
      status:'active', createdAt:'2026-01-01T00:00:00.000Z',
    } });
  });
  await input.fill(destinationUrl);
  for (const [title, slug] of [['毎週の配布用', 'weekly'], ['記録用', 'archive']]) {
    await button(create, '作成オプション').click();
    await sheet(page).getByLabel('名前', { exact:true }).fill(title);
    await sheet(page).getByLabel('短縮名', { exact:true }).fill(slug);
    await button(sheet(page), '発行').click();
    await create.getByText(/結果を確認できません/).waitFor();
  }
  assert.ok(calls[0].key && calls[1].key && calls[0].key !== calls[1].key);
  await input.fill(unfinished);
  const resume = button(create, '未確認の入力（2件）');
  await resume.click();
  const picker = sheet(page).getByRole('combobox', { name:'入力を選択' });
  await sheet(page).getByText('記録用', { exact:true }).waitFor();
  await picker.selectOption('1');
  await sheet(page).getByText('毎週の配布用', { exact:true }).waitFor();
  assert.equal(await sheet(page).getByLabel('リンク先URL', { exact:true }).inputValue(), destinationUrl);
  assert.ok(await noOverflow(sheet(page)));
  await page.keyboard.press('Escape');
  await sheet(page).waitFor({state:'hidden'});
  assert.equal(await input.inputValue(), unfinished);
  await resume.click();
  await picker.selectOption('1');
  await button(sheet(page), '入力に戻す').click();
  await sheet(page).waitFor({state:'hidden'});
  await frame(page);
  assert.ok(await focused(input));
  assert.equal(await input.inputValue(), destinationUrl);
  assert.equal(calls.length, 2);
  await button(create, '同じ操作を再試行').click();
  const output = create.getByLabel('短縮URL', { exact:true });
  await output.waitFor();
  assert.equal(await output.inputValue(), 'https://s.example.test/weekly');
  await create.getByText('毎週の配布用',{exact:true}).waitFor();
  assert.equal(await create.getByText('記録用',{exact:true}).count(),0);
  assert.deepEqual(calls[2], calls[0]);
  await button(create, '未確認の入力（1件）').click();
  await button(sheet(page), '入力に戻す').click();
  assert.equal(calls.length, 3);
  await button(create, '同じ操作を再試行').click();
  await output.waitFor();
  assert.equal(await output.inputValue(), 'https://s.example.test/archive');
  await create.getByText('記録用',{exact:true}).waitFor();
  assert.equal(await create.getByText('毎週の配布用',{exact:true}).count(),0);
  assert.deepEqual(calls[3], calls[1]);
  await button(create, '書きかけの入力を確認').click();
  await button(sheet(page), '入力に戻す').click();
  assert.equal(await input.inputValue(), unfinished);
  assert.equal(await button(create, '短縮する').count(), 1);
  assert.equal(calls.length, 4);
  assert.equal(saved.size, 2);
  const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, history.state]));
  assert.doesNotMatch(stored, /target\.test|draft\.test|weekly|archive|毎週の配布用/);
  for (const key of saved.keys()) assert.equal(stored.includes(key), false);
});

test('a long submitted name is available with the right short URL without obscuring the next unnamed result',async t=>{
  const {page}=await workspace(t,320,568);
  await page.evaluate(()=>{ document.documentElement.style.fontSize='125%'; });
  const create=page.getByRole('region',{name:'リンクを短縮'});
  const title='配布'.repeat(253)+'予約・第２回';
  assert.equal(title.length,512);
  const sent=[];
  await page.route('**/internal/api/links',route=>{
    if(route.request().method()!=='POST') return route.fallback();
    const {destinationUrl,title}=route.request().postDataJSON();
    sent.push(title);
    const item=fixture(400+sent.length);
    const slug='demo0'+sent.length;
    return route.fulfill({status:201,headers:{etag:item.etag},json:{id:item.id,slug,
      shortUrl:'https://s.example.test/'+slug,destinationUrl,revision:1,status:'active',createdAt:item.createdAt}});
  });
  const input=create.getByLabel('リンク先URL',{exact:true});
  await input.fill('https://example.test/same');
  await button(create,'作成オプション').click();
  await sheet(page).getByLabel('名前',{exact:true}).fill(title);
  await button(sheet(page),'発行').click();
  const summary=create.locator('summary').filter({hasText:'送信した名前'});
  await summary.waitFor();
  assert.match(await summary.innerText(),/予約・第２回/);
  assert.ok(await noOverflow(create));
  await summary.click();
  const full=create.getByText(title,{exact:true});
  await full.waitFor();
  assert.equal(await full.textContent(),title);
  assert.ok(await noOverflow(create));
  await button(create,'URLをコピー').tap();
  await create.getByText('コピーしました。',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.copies),['https://s.example.test/demo01']);
  await button(create,'別のリンクを作る').click();
  await input.fill('https://example.test/same');
  await button(create,'短縮する').click();
  await button(create,'URLをコピー').waitFor();
  assert.deepEqual(sent,[title,undefined]);
  assert.equal(await create.getByText(/送信した名前/).count(),0);
  assert.equal(await create.getByLabel('短縮URL',{exact:true}).inputValue(),'https://s.example.test/demo02');
  assert.ok(!(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage,history.state]))).includes(title));
});

async function issueReceipt(page, items, ambiguous = false) {
  const created = { ...fixture(99), slug: 'new123', shortUrl: 'https://s.example.test/new123', title: '' };
  const { id, slug, shortUrl, destinationUrl, revision, status, createdAt } = created;
  const attempts = [];
  await page.route('**/internal/api/links', async route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.fallback();
    // This helper creates an intentionally unclassified link. Folder-scoped
    // creation now defaults to the active folder, so callers that require an
    // off-list receipt must explicitly clear that assignment.
    assert.equal(req.postDataJSON().folderId, undefined);
    attempts.push(req.headers()['idempotency-key']);
    if (attempts.length === 1) items.unshift(created);
    return route.fulfill({ status: 201, headers: ambiguous && attempts.length === 1 ? {} : { etag: created.etag },
      json: { id, slug, shortUrl, destinationUrl, revision, status, createdAt } });
  });
  const create = page.getByRole('region', { name: 'リンクを短縮' });
  const open = button(create, '詳細を開く');
  await create.getByLabel('リンク先URL').fill(destinationUrl);
  await button(create, '短縮する').click();
  if (ambiguous) {
    await create.getByText(/結果を確認できませんでした/).waitFor();
    assert.equal(await open.count(), 0);
    await button(create, '同じ操作を再試行').click();
  }
  await open.waitFor();
  assert.ok(attempts[0]);
  if (ambiguous) assert.equal(attempts[0], attempts[1]);
  return { created, attempts, open, create };
}

async function issueLink(page, items, ambiguous = false) {
  const issued = await issueReceipt(page, items, ambiguous);
  await page.locator('.sl-results[aria-busy=false]').waitFor();
  await frame(page);
  assert.ok(await focused(button(issued.create, 'URLをコピー')));
  return issued;
}

for (const back of [false,true]) test('the page-one refresh never cancels a created detail lookup; user Back does: '+back,async t=>{
  const { page,items,holdNextRead } = await workspace(t,1440,900);
  await search(page).fill('資料');
  await search(page).press('Enter');
  await button(page,'次へ').click();
  await page.getByText(/2ページ目・25件/).waitFor();
  const editor = await openLink(page,rows(page).first());
  const name = editor.getByLabel('名前',{exact:true});
  const prior = await name.inputValue();
  const requested = q => page.waitForRequest(req => {
    const url = new URL(req.url());
    return url.pathname==='/internal/api/links' && url.searchParams.get('q')===q;
  });
  const releaseRefresh = holdNextRead();
  const refresh = requested('資料');
  let releaseLookup;
  try {
    const { open,created,attempts } = await issueReceipt(page,items);
    await refresh;
    releaseLookup = holdNextRead();
    const lookup = requested(created.slug);
    await open.click();
    await lookup;
    releaseRefresh();
    await page.locator('.sl-results[aria-busy=false]').waitFor();
    await frame(page);
    assert.equal(await name.inputValue(),prior);
    assert.equal(await open.getAttribute('aria-busy'),'true');
    if (back) {
      await page.goBack();
      await editor.waitFor({state:'detached'});
      assert.equal(await open.getAttribute('aria-busy'),'false');
    }
    releaseLookup();
    if (back) {
      await frame(page);
      assert.equal(await editor.count(),0);
    } else {
      await editor.getByText(created.shortUrl,{exact:true}).first().waitFor();
      assert.equal(await name.inputValue(),created.title);
      await page.goBack();
      await editor.waitFor({state:'detached'});
      assert.equal(await search(page).inputValue(),'資料');
    }
    assert.equal(attempts.length,1);
  } finally {
    releaseRefresh();
    releaseLookup?.();
  }
});

test('changing a favorite preserves the exact result reached through later candidates in creation order',async t=>{
  const {page,items,writes}=await workspace(t,1280);
  const target=items[1];
  const cursors=[];
  await page.route('**/internal/api/links?*',route=>{
    const params=new URL(route.request().url()).searchParams;
    if (params.get('q')===target.shortUrl) return route.fulfill({json:{items:[],nextCursor:null}});
    if (params.get('q')!==target.slug || params.get('limit')!=='200') return route.fallback();
    const cursor=Number(params.get('cursor') || 0);
    cursors.push(cursor);
    const candidates=Array.from({length:200},(_,i)=>({...fixture(300+cursor*200+i),title:'資料 '+target.slug}));
    return route.fulfill({json:cursor===4 ? {items:[target],nextCursor:null}
      : {items:candidates,nextCursor:String(cursor+1)}});
  });
  await search(page).fill(target.shortUrl);
  await search(page).press('Enter');
  await button(page,'短縮URLで探す').click();
  await page.getByText(/候補を400件/).waitFor();
  await button(page,'続きを探す').click();
  await page.getByText(/候補を800件/).waitFor();
  await button(page,'続きを探す').click();
  const editor=await openLink(page,rows(page).first());
  await toggleFavorite(page,rows(page).first());
  await page.getByText(/お気に入りに追加しました/).waitFor();
  await page.locator('.sl-results[aria-busy=false]').waitFor();
  await frame(page);
  assert.deepEqual(cursors,[0,1,2,3,4,4]);
  assert.equal(writes.length,1);
  assert.equal(await rows(page).count(),1);
  assert.equal(await editor.getByLabel('名前',{exact:true}).inputValue(),target.title);
});

test('pending, invalid and composing search drafts cannot activate actions for the previous primary URL',async t=>{
  const {page,items,reads}=await workspace(t,1280);
  const other='https://s.example.test/other';
  await search(page).fill(other);
  await search(page).press('Enter');
  const exact=button(page,'短縮URLで探す');
  await exact.waitFor();
  const exportEnabled=async()=>{
    await button(page,'設定').click();
    const settings=page.getByRole('dialog',{name:'設定'});
    const enabled=await button(settings,'エクスポート').isEnabled();
    await button(settings,'閉じる').click();
    return enabled;
  };
  assert.ok(await exportEnabled());
  const oversized=other+'x'.repeat(327);
  await search(page).fill(oversized);
  await page.getByRole('alert').waitFor();
  assert.ok(await exact.isDisabled());
  assert.ok(!await exportEnabled());
  assert.equal(await search(page).inputValue(),oversized);
  await search(page).fill(other);
  await search(page).dispatchEvent('compositionstart');
  assert.ok(await exact.isDisabled());
  assert.ok(!await exportEnabled());
  await search(page).dispatchEvent('compositionend');
  assert.ok(await exportEnabled());
  await exact.click();
  const trash=button(page,'ごみ箱で探す');
  await trash.waitFor();
  await search(page).fill(items[1].shortUrl);
  assert.ok(await trash.isDisabled());
  await search(page).press('Enter');
  await exact.waitFor();
  assert.equal(await search(page).inputValue(),items[1].shortUrl);
  await page.locator('.sl-results[aria-busy=false]').waitFor();
  assert.equal(reads.at(-1).q,items[1].shortUrl);
  assert.ok(!reads.some(query=>query.status==='deleted'));
});

test('created details preserve a cursor and an unrelated draft, then save the latest matching list revision', async t => {
  const { page, items, reads, writes } = await workspace(t, 1440, 900);
  const { created, attempts, open, create } = await issueLink(page, items);
  await search(page).fill('資料');
  await search(page).press('Enter');
  await button(page, '次へ').click();
  await page.getByText(/2ページ目・26件/).waitFor();
  const before = page.url();
  const editor = await openLink(page, rows(page).first());
  const name = editor.getByLabel('名前', { exact: true });
  await name.fill('保存前の下書き');
  Object.assign(created, { title: '作成後の名前', revision: 3, etag: etag(created.id, 3), status: 'paused' });
  await open.click();
  await button(sheet(page), '編集を続ける').click();
  assert.equal(await name.inputValue(), '保存前の下書き');
  assert.deepEqual(writes, []);
  await open.click();
  await button(sheet(page), '破棄する').click();
  await editor.getByText(created.shortUrl, { exact: true }).waitFor();
  await frame(page);
  assert.ok(await focused(editor));
  assert.equal(await name.inputValue(), '作成後の名前');
  assert.equal(await editor.getByLabel('公開設定').inputValue(), 'paused');
  assert.deepEqual(reads.at(-1), { q: created.slug, limit: '50' });
  await name.fill('変更後');
  await button(editor, '保存').click();
  await editor.waitFor({ state: 'detached' });
  await page.getByText(/2ページ目・26件/).waitFor();
  await frame(page);
  assert.ok(await focused(open));
  assert.equal(page.url(), before);
  assert.deepEqual(reads.at(-1), { q: '資料', cursor: 'page-two' });
  assert.equal(attempts.length, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].headers['if-match'], etag(created.id, 3));
  assert.deepEqual(writes[0].body, { title: '変更後' });
  await open.press('Enter');
  await editor.waitFor();
  assert.equal(await name.inputValue(), '変更後');
  Object.assign(created, { title: '他の画面で変更', revision: 5, etag: etag(created.id, 5) });
  await open.click();
  await editor.getByText('他の画面で変更', { exact: true }).waitFor();
  assert.equal(await name.inputValue(), '他の画面で変更');
  await name.fill('同じリンクの未保存の編集');
  Object.assign(created, { title: '別の版', revision: 6, etag: etag(created.id, 6) });
  await open.click();
  await page.waitForFunction(() => document.activeElement?.classList.contains('sl-detail'));
  assert.equal(await name.inputValue(), '同じリンクの未保存の編集');
  assert.equal(writes.length, 1);
  await page.keyboard.press('Escape');
  await button(sheet(page), '破棄する').click();
  await editor.waitFor({ state: 'detached' });
  await frame(page);
  assert.ok(await focused(open));
  await open.click();
  await editor.waitFor();
  await button(create, '別のリンクを作る').click();
  await closeLink(page);
  await frame(page);
  assert.ok(await focused(create.getByLabel('リンク先URL')));
  assert.equal(attempts.length, 1);
});

test('the created result follows a committed batch even when a later list is older or filtered', async t => {
  const { page, items } = await workspace(t, 320, 640, 'dark');
  const { created, create, open, attempts } = await issueLink(page,items);
  const old = { ...created };
  await button(page, '複数選択').tap();
  await rows(page).first().getByRole('checkbox').check();
  await rows(page).nth(1).getByRole('checkbox').check();
  await button(page, '一括操作').tap();
  await button(sheet(page), '選択した公開設定のリンクを停止（2件）').tap();
  await button(sheet(page), '停止する').tap();
  await sheet(page).getByText('停止済み 2 / 2 件').waitFor();
  // Deliberately serve a page that is behind the committed edit.
  await page.route('**/internal/api/links*', route => {
    const query = new URL(route.request().url()).searchParams.get('q');
    if (route.request().method() !== 'GET') return route.fallback();
    return route.fulfill({json:{items:query === '非表示' ? [] : [old],nextCursor:null}});
  });
  await button(sheet(page), '一覧を再取得').tap();
  await page.locator('.sl-results[aria-busy=false]').waitFor();
  await create.getByText(/停止中のため転送されません/).waitFor();
  await open.tap();
  await create.getByText(/詳細を取得できません/).waitFor();
  assert.equal(await pane(page).count(),0);
  await search(page).fill('非表示');
  await search(page).press('Enter');
  await page.getByText('条件に合うリンクがありません。').waitFor();
  await create.getByText(/停止中のため転送されません/).waitFor();
  await button(create, 'URLをコピー').tap();
  assert.deepEqual(await page.evaluate(() => window.copies),[created.shortUrl]);
  assert.ok(await noOverflow(create));
  assert.equal(attempts.length,1);
  await button(create, '別のリンクを作る').tap();
  assert.equal(await create.getByText(/停止中のため転送されません/).count(),0);
});

test('created details keep an off-list draft while toggling favorites under a folder filter', async t => {
  const { page, items, reads, writes } = await workspace(t, 768, 960);
  const folder = { id: id(100), name: '保存先', parentId: null, sortOrder: 0 };
  await page.route('**/internal/api/folders?*', route => route.fulfill({ json: { items: [folder], nextCursor: null } }));
  const filtered = [];
  await page.route('**/internal/api/links?*', route => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    if (query.folderId !== folder.id) return route.fallback();
    filtered.push(query);
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await button(page, '絞り込み').tap();
  await sheet(page).getByRole('combobox', { name: 'フォルダ' }).selectOption(folder.id);
  await sheet(page).getByLabel('お気に入りのみ').check();
  await button(sheet(page), '適用').tap();
  const empty = page.getByText('条件に合うリンクがありません。');
  await empty.waitFor();
  const before = page.url();
  const create = page.getByRole('region', { name: 'リンクを短縮' });
  // Preserve the original off-list scenario even when the favorite changes:
  // the link intentionally belongs to no folder, not to the active filter.
  // The inherited folder is now the normal default, but the explicit
  // unclassified choice must take precedence.
  await button(create, '作成オプション').tap();
  const options = page.getByRole('dialog', { name: '作成オプション' });
  const folderChoice = options.getByRole('combobox', { name: 'フォルダ' });
  await folderChoice.waitFor();
  assert.equal(await folderChoice.inputValue(), folder.id);
  await folderChoice.selectOption('');
  await button(options, '下書きに戻る').tap();
  await create.getByText('保存先：フォルダなし', { exact: true }).waitFor();
  const { created, open } = await issueLink(page, items);
  await open.tap();
  const editor = pane(page);
  const input = editor.getByLabel('名前', { exact: true });
  await input.fill('編集中の名前');
  assert.deepEqual(reads.at(-1), { q: created.slug, limit: '50' });
  await button(editor, 'お気に入りに追加').tap();
  await button(editor, 'お気に入りから解除').tap();
  await button(editor, 'お気に入りに追加').waitFor();
  assert.equal(await input.inputValue(), '編集中の名前');
  await button(editor, '保存').tap();
  await editor.waitFor({ state: 'detached' });
  await empty.waitFor();
  await frame(page);
  assert.ok(await focused(open));
  assert.equal(page.url(), before);
  assert.deepEqual(filtered.at(-1), { folderId: folder.id, favorite: 'true' });
  assert.deepEqual(writes.map(write => write.headers['if-match']), [1, 2, 3].map(version => etag(created.id, version)));
  assert.deepEqual(writes.map(write => write.body), [{ isFavorite: true }, { isFavorite: false }, { title: '編集中の名前' }]);
});

test('created details retry only the failed read, ignore double activation and cancel a late response on next creation', async t => {
  const { page, items, writes } = await workspace(t, 320, 640, 'dark');
  const { created, attempts, open, create } = await issueLink(page, items, true);
  const reads = [];
  const sent = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/internal/api/links?*', async route => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    if (query.q !== created.slug) return route.fallback();
    reads.push(query);
    if (reads.length === 1) return route.fulfill({ status: 503, body: 'hidden sample' });
    if (reads.length === 3) { sent.resolve(); await release.promise; }
    return route.fulfill({ json: { items: [created], nextCursor: null } });
  });
  assert.ok(await noOverflow(page.locator('html')));
  assert.ok(await noOverflow(create));
  for (const action of ['詳細を開く', 'URLをコピー', 'QRコードを表示', '別のリンクを作る']) {
    const box = await button(create, action).boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44, action);
  }
  await open.tap();
  await create.getByText(/詳細を取得できませんでした/).waitFor();
  assert.doesNotMatch(await create.innerText(), /hidden sample/);
  assert.equal(await pane(page).count(), 0);
  await button(create, 'URLをコピー').tap();
  assert.deepEqual(await page.evaluate(() => window.copies), [created.shortUrl]);
  await open.tap();
  await pane(page).getByText(created.shortUrl, { exact: true }).waitFor();
  await closeLink(page);
  await frame(page);
  await open.evaluate(button => { button.click(); button.click(); });
  await create.getByText('取得中…').waitFor();
  await sent.promise;
  await button(create, '別のリンクを作る').tap();
  release.resolve();
  await frame(page);
  assert.equal(reads.length, 3);
  assert.equal(attempts.length, 2);
  assert.deepEqual(writes, []);
  assert.equal(await pane(page).count(), 0);
  assert.equal(await open.count(), 0);
  assert.ok(await focused(create.getByLabel('リンク先URL')));
});

test('in a filtered view the create receipt, clipboard and decoded QR agree, including after an ambiguous custom slug', async t => {
  const { page, holdNextRead } = await workspace(t);
  await button(nav(page), 'お気に入り').tap();
  await page.getByRole('heading', { name: 'お気に入り' }).waitFor();
  const destinationUrl = 'https://example.test/pasted?mode=sample';
  const create = page.getByRole('region', { name: 'リンクを短縮' });
  const input = create.getByLabel('リンク先URL');
  const attempts = [];
  const lookups = [];
  const short = 'https://s.example.test/weekly';
  const open = button(create, '詳細を開く');
  await page.route('**/internal/api/links?*', async route => {
    const query = Object.fromEntries(new URL(route.request().url()).searchParams);
    if (query.q !== 'weekly') return route.fallback();
    lookups.push(query);
    return route.fulfill({ json: query.cursor ? {
      items: [{ ...fixture(99), slug: 'weekly', shortUrl: short, destinationUrl, title: '週報' }], nextCursor: null,
    } : {
      items: [{ ...fixture(98), slug: 'weekly', shortUrl: 'https://other.example.test/weekly' }], nextCursor: 'next',
    } });
  });
  await page.route('**/internal/api/links', async route => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    attempts.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
    const slug = attempts.length === 1 ? 'unexpected' : 'weekly';
    return route.fulfill({ status: 201, headers: { etag: etag(id(99), 1) }, json: {
      id: id(99), slug, shortUrl: 'https://s.example.test/' + slug, destinationUrl,
      status: 'active', createdAt: '2026-01-01T00:00:00.000Z', revision: 1,
    } });
  });
  // Insert the full value in one operation, without reading the OS clipboard.
  await input.tap();
  await page.keyboard.insertText(destinationUrl);
  await button(create, '作成オプション').tap();
  await sheet(page).getByLabel('名前', { exact: true }).fill('週報');
  const slug = sheet(page).getByLabel('短縮名', { exact: true });
  await slug.fill('invalid/slug');
  assert.ok(await button(sheet(page), '発行').isDisabled());
  await slug.fill('Weekly');
  await button(sheet(page), '発行').tap();
  await create.getByText(/結果を確認できませんでした/).waitFor();
  assert.equal(await button(create, 'URLをコピー').count(), 0);
  assert.equal(await open.count(), 0);
  const release = holdNextRead();
  await button(create, '同じ操作を再試行').tap();
  await button(create, 'URLをコピー').tap();
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0].key);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.deepEqual(attempts[0].body, { title: '週報', slug: 'weekly', destinationUrl });
  assert.deepEqual(await page.evaluate(() => window.copies), [short]);
  assert.equal(await create.getByLabel('短縮URL', { exact: true }).inputValue(), short);
  assert.equal(await rows(page).filter({ hasText: 'weekly' }).count(), 0);
  assert.deepEqual(lookups, []);
  const before = page.url();
  await open.tap();
  await pane(page).getByText(short, { exact: true }).waitFor();
  release();
  await page.locator('.sl-results[aria-busy=false]').waitFor();
  assert.equal(await pane(page).getByLabel('名前', { exact: true }).inputValue(), '週報');
  assert.deepEqual(lookups, [{ q: 'weekly', limit: '50' }, { q: 'weekly', limit: '50', cursor: 'next' }]);
  assert.equal(page.url(), before);
  assert.deepEqual(await page.evaluate(() => history.state), { shougDetail: true });
  assert.ok(await focused(pane(page)));
  await page.goBack();
  await pane(page).waitFor({ state: 'detached' });
  await frame(page);
  assert.ok(await focused(open));
  assert.equal(page.url(), before);
  assert.equal(await rows(page).count(), 1);
  assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
  await button(create, 'QRコードを表示').tap();
  await sheet(page).getByText(short, { exact: true }).waitFor();
  await sheet(page).getByText(/短縮URLとの一致を確認/).waitFor();
  await button(sheet(page), '閉じる').tap();
  await input.fill('https://example.test/another');
  assert.equal(await button(create, 'URLをコピー').count(), 0);
  assert.equal(await open.count(), 0);
  assert.equal(attempts.length, 2);
  assert.ok(await button(create, '短縮する').isEnabled());
  assert.ok(await noOverflow(page.locator('html')));
});

test('an unconfirmed folder creation survives closing the sheet and retries only the original intent', async t => {
  const { page } = await workspace(t, 1440, 900);
  const attempts = [];
  const sent = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/internal/api/folders', async route => {
    const request = route.request();
    attempts.push({ body: request.postDataJSON(), key: request.headers()['idempotency-key'] });
    if (attempts.length === 1) {
      sent.resolve();
      await release.promise;
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({ status: 201, json: { id: id(100), name: '報告', parentId: null, sortOrder: 0 } });
  });
  const manager = page.getByRole('region',{name:'フォルダ・タグを管理'});
  const manage = button(page, 'フォルダ・タグを管理');
  await manage.click();
  await manager.getByLabel('分類名').fill('報告');
  await button(manager, '最上位にフォルダを作成').click();
  await sent.promise;
  await button(manager, '閉じる').click();
  release.resolve();
  await manage.click();
  await manager.getByText(/結果を確認できません/).waitFor();
  assert.equal(await manager.getByLabel('分類名').inputValue(), '報告');
  assert.equal(attempts.length, 1);
  await button(manager, '同じ操作を再試行').click();
  await manager.getByText('報告を作成しました。').waitFor();
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0].key);
  assert.deepEqual(attempts[1], attempts[0]);
});

test('a mismatched PATCH receipt never clears a draft or issues another key', async t => {
  const { page, items } = await workspace(t);
  const item = items[0];
  const attempts = [];
  await page.route('**/internal/api/links/' + item.id, async route => {
    const request = route.request();
    attempts.push({ body: request.postDataJSON(), key: request.headers()['idempotency-key'] });
    const { etag: previous, ...data } = item;
    data.revision++;
    if (attempts.length === 2) Object.assign(data, request.postDataJSON());
    return route.fulfill({ json: data, headers: { etag: etag(item.id, data.revision) } });
  });
  const detail = await openLink(page, rows(page).first());
  const input = detail.getByLabel('名前', { exact: true });
  await input.fill('変更後');
  await button(detail, '保存').tap();
  await detail.getByText(/変更結果を確認できません/).waitFor();
  assert.equal(await input.inputValue(), '変更後');
  assert.ok(!await input.isEditable());
  assert.ok(await button(detail, 'お気に入りから解除').isDisabled());
  assert.equal(await page.getByText('変更を保存しました。').count(), 0);
  await button(detail, '同じ内容で再試行').tap();
  await page.getByText('変更を保存しました。').waitFor();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
});

test('favorite races preserve the draft base, lock removal, and never change an open export scope', async t => {
  const { page, items, writes, holdNextPatch } = await workspace(t, 1440, 900);
  const first = rows(page).first();
  const second = rows(page).nth(1);
  const add = holdNextPatch(items[1]);
  await toggleFavorite(page, second);
  await add.sent;
  const detail = await openLink(page, second);
  add.release();
  await button(detail, 'お気に入りから解除').waitFor();
  await detail.getByLabel('名前', { exact: true }).fill('更新');
  await button(detail, '保存').click();
  await second.getByText('更新', { exact: true }).waitFor();
  assert.equal(writes[1].headers['if-match'], etag(items[1].id, 2));
  await button(nav(page), 'お気に入り').click();
  await page.getByRole('heading', { name: 'お気に入り' }).waitFor();
  const remove = holdNextPatch(items[0]);
  await openLink(page, first);
  await button(detail, 'お気に入りから解除').click();
  await remove.sent;
  assert.equal(await detail.getByLabel('名前', { exact: true }).isEditable(), false);
  remove.release();
  await detail.waitFor({ state: 'detached' });
  await first.getByText('更新', { exact: true }).waitFor();
  await button(nav(page), 'リンク').click();
  await first.getByText('資料 1', { exact: true }).waitFor();
  const change = holdNextPatch(items[1]);
  await toggleFavorite(page, second);
  await change.sent;
  await first.getByRole('checkbox').check();
  await startExport(page);
  await sheet(page).getByText('選択したリンクを保存（1件）').waitFor();
  change.release();
  await sheet(page).waitFor({ state: 'hidden' });
  await first.waitFor();
  assert.equal(await sheet(page).count(), 0);
});

test('browser Back during a batch preserves the exact targets, progress and retry keys', async t => {
  const { page, items, writes, holdNextPatch } = await workspace(t, 1440, 900);
  await search(page).fill('資料');
  await page.getByText(/1ページ目・5件/).waitFor();
  const hold = holdNextPatch(items[0]);
  const keys = [];
  await page.route('**/internal/api/links/' + items[1].id, async route => {
    keys.push(route.request().headers()['idempotency-key']);
    return keys.length === 1 ? route.fulfill({ status: 503 }) : route.fallback();
  });
  await rows(page).first().getByRole('checkbox').check();
  await rows(page).nth(1).getByRole('checkbox').check();
  await button(page, '一括操作').click();
  await button(sheet(page), '選択した公開設定のリンクを停止（2件）').click();
  await button(sheet(page), '停止する').click();
  await hold.sent;
  await page.goBack();
  hold.release();
  await sheet(page).getByText('停止済み 1 / 2 件').waitFor();
  await button(sheet(page), '未確認・未実行分を再試行').click();
  await sheet(page).getByText('停止済み 2 / 2 件').waitFor();
  assert.deepEqual(keys, [keys[0], keys[0]]);
  assert.ok(keys[0]);
  assert.deepEqual(writes.map(w => w.headers['if-match']), items.slice(0, 2).map(item => etag(item.id, 1)));
  await button(sheet(page), '一覧を再取得').click();
  await rows(page).nth(1).getByText('停止中', { exact: true }).waitFor();
  assert.equal(await rows(page).count(), 30);
});

test('an elapsed batch deadline preserves its first receipt but never sends the second write', async t => {
  const { page, items, writes, holdNextPatch } = await workspace(t, 1280, 800);
  const dialog = sheet(page);
  const hold = holdNextPatch(items[0]);
  for (const index of [0,1]) await rows(page).nth(index).getByRole('checkbox').check();
  await button(page, '一括操作').click();
  await button(dialog, '選択した公開設定のリンクを停止（2件）').click();
  await button(dialog, '停止する').click();
  await hold.sent;
  await page.evaluate(() => {
    const now = performance.now() + 23 * 3600_000;
    Object.defineProperty(performance, 'now', { value:() => now });
  });
  hold.release();
  await dialog.getByText(/再試行できる時間を過ぎました/).waitFor();
  await dialog.getByText('停止済み 1 / 2 件').waitFor();
  assert.deepEqual(writes.map(w => w.headers['if-match']), [etag(items[0].id, 1)]);
  assert.equal(await button(dialog, '未確認・未実行分を再試行').count(), 0);
  await button(dialog, '一覧を再取得').click();
  await rows(page).first().getByText('停止中', { exact:true }).waitFor();
  assert.equal(await rows(page).nth(1).getByText('停止中', { exact:true }).count(), 0);
});

test('a batch stops after the current write and resumes only the remaining items on mobile', async t => {
  const { page, items, writes, holdNextPatch } = await workspace(t, 320, 640, 'dark');
  const dialog = sheet(page);
  await button(page, '複数選択').click();
  for (let n = 0; n < 3; n++) await rows(page).nth(n).getByRole('checkbox').check();
  await button(page, '一括操作').click();
  await button(dialog, '公開期限を変更（3件）').click();
  await dialog.getByLabel('終了日時（日本時間）').fill('2099-12-31T12:30');
  await dialog.getByText('変更対象 3 / 3 件').waitFor();
  assert.ok(await noOverflow(dialog));
  const hold = holdNextPatch(items[0]);
  await button(dialog, '期限を変更する').click();
  await hold.sent;
  await button(dialog, 'この1件の後で中断').click();
  await page.keyboard.press('Escape');
  assert.ok(await button(dialog, '中断しています…').isDisabled());
  hold.release();
  await dialog.getByText('中断しました。残りは2件です。').waitFor();
  assert.equal(writes.length, 1);
  assert.ok(await dialog.getByLabel('終了日時（日本時間）').isDisabled());
  await button(dialog, '残りの2件を実行').click();
  await dialog.getByText('期限変更済み 3 / 3 件').waitFor();
  assert.deepEqual(writes.map(w => w.headers['if-match']), items.slice(0, 3).map(i => etag(i.id, 1)));
  assert.equal(new Set(writes.map(w => w.headers['idempotency-key'])).size, 3);
  assert.ok(writes.every(w => w.method === 'PATCH'));
  assert.deepEqual(writes.map(w => w.body), Array(3).fill({ expiresAt: '2099-12-31T03:30:00.000Z' }));
});

test('an inconsistent batch receipt stops subsequent writes and cannot be retried past the receipt window', async t => {
  const { page, items, writes } = await workspace(t, 1280, 800);
  const dialog = sheet(page);
  const keys = [];
  await page.route('**/internal/api/links/' + items[0].id, async route => {
    const req = route.request();
    keys.push(req.headers()['idempotency-key']);
    assert.equal(req.method(), 'PATCH');
    const { etag: previous, ...json } = items[0];
    if (keys.length === 2) return route.fulfill({ status: 429 });
    // A successful HTTP status with a matching revision but the wrong target.
    return route.fulfill({ json: { ...json, revision: 2, status: 'paused', destinationUrl: items[1].destinationUrl },
      headers: { etag: etag(items[0].id, 2) } });
  });
  await rows(page).first().getByRole('checkbox').check();
  await rows(page).nth(1).getByRole('checkbox').check();
  await button(page, '一括操作').click();
  await button(dialog, '選択した公開設定のリンクを停止（2件）').click();
  await button(dialog, '停止する').click();
  await dialog.getByText(/結果未確認/).waitFor();
  assert.equal(writes.length, 0);
  const retry = button(dialog, '未確認・未実行分を再試行');
  await retry.click();
  await dialog.getByText(/しばらく待ってから再試行/).waitFor();
  await dialog.getByText(/未確認の変更があります/).waitFor();
  assert.equal(writes.length, 0);
  await page.evaluate(() => { const later = Date.now() + 23 * 3600_000; Date.now = () => later; });
  await retry.click();
  await dialog.getByText(/再試行できる時間を過ぎました/).waitFor();
  assert.equal(await retry.count(), 0);
  assert.deepEqual(keys, [keys[0], keys[0]]);
  assert.ok(keys[0]);
  assert.equal(writes.length, 0);
  await button(dialog, '一覧を再取得').click();
});

for (const width of [320,1280]) test('duplicate review shows the source but only copies the verified new URL at '+width,async t=>{
  const {page,items}=await workspace(t,width,640);
  const source=items[0];
  const slug='newurl';
  const result={id:id(700),slug,shortUrl:'https://s.example.test/'+slug,destinationUrl:source.destinationUrl,
    revision:1,status:'active',createdAt:source.createdAt};
  const calls=[];
  await page.route('**/internal/api/links/'+source.id+'/duplicate',route=>{
    const request=route.request();
    calls.push(request.headers()['idempotency-key']);
    if(calls.length===1) return route.fulfill({status:503});
    return route.fulfill({status:201,headers:{etag:etag(result.id,1)},json:result});
  });
  await openTool(page,rows(page).first(),'複製');
  const dialog=sheet(page);
  await dialog.getByText('複製する転送先を確認').click();
  await dialog.getByText(source.destinationUrl,{exact:true}).waitFor();
  await dialog.getByText(/停止状態や公開期間/).waitFor();
  const copy=button(dialog,'新しいURLをコピー');
  await button(dialog,'複製').click();
  await dialog.getByText(/変更結果を確認できません/).waitFor();
  assert.equal(await copy.count(),0);
  await button(dialog,'同じ操作を再試行').click();
  await copy.waitFor();
  assert.deepEqual(calls,[calls[0],calls[0]]);
  assert.ok(calls[0]);
  assert.deepEqual(await page.evaluate(()=>window.copies),[]);
  await page.evaluate(()=>{window.denyCopy=true;});
  await copy.click();
  const manual=dialog.getByLabel('新しい短縮URL',{exact:true});
  await manual.waitFor();
  assert.equal(await manual.inputValue(),result.shortUrl);
  assert.deepEqual(await manual.evaluate(el=>[el.readOnly,document.activeElement===el,el.selectionStart,el.selectionEnd]),
    [true,true,0,result.shortUrl.length]);
  assert.ok(await noOverflow(dialog));
  await page.evaluate(()=>{window.denyCopy=false;});
  await copy.click();
  await dialog.getByText('新しい短縮URLをコピーしました。').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.copies),[result.shortUrl]);
  assert.equal(calls.length,2);
  await button(dialog,'閉じる').click();
  await dialog.waitFor({state:'hidden'});
});

test('a duplicate with another receipt cannot be shown as created or resubmitted after a clock rollback', async t => {
  const { page, items } = await workspace(t, 1280, 800);
  const item = items[0];
  const attempts = [];
  await page.route('**/internal/api/links/' + item.id + '/duplicate', async route => {
    const req = route.request();
    attempts.push(req.headers()['idempotency-key']);
    assert.equal(req.method(), 'POST');
    assert.equal(req.headers()['if-match'], item.etag);
    const copy = { id: id(50), shortUrl: 'https://s.example.test/ab2d3f', slug: 'ab2d3f',
      destinationUrl: item.destinationUrl, status: 'active', revision: 1, createdAt: item.createdAt };
    const wrongOrigin = attempts.length === 2;
    if (wrongOrigin) copy.shortUrl = 'https://other.example.test/ab2d3f';
    return route.fulfill({ status: 201, json: copy, headers: { etag: wrongOrigin ? etag(copy.id, 1) : item.etag } });
  });
  await openTool(page, rows(page).first(), '複製');
  await button(sheet(page), '複製').click();
  await sheet(page).getByText(/変更結果を確認できません/).waitFor();
  assert.equal(await sheet(page).getByText(/ab2d3f/).count(), 0);
  await button(sheet(page), '同じ操作を再試行').click();
  await sheet(page).getByText(/変更結果を確認できません/).waitFor();
  assert.equal(await sheet(page).getByText(/ab2d3f/).count(), 0);
  await page.evaluate(() => { const past = Date.now() - 60_000; Date.now = () => past; });
  await button(sheet(page), '同じ操作を再試行').click();
  await sheet(page).getByText(/再試行できる時間を過ぎました/).waitFor();
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
  assert.ok(attempts[0]);
  await button(sheet(page), '一覧を再取得').click();
});

test('a long mobile batch exposes the failed row and keeps an ambiguous attempt across accidental dismissal', async t => {
  const { page, items, writes } = await workspace(t, 320, 640);
  await page.evaluate(() => { document.documentElement.style.fontSize = '125%'; });
  const dialog = sheet(page);
  const requests = [];
  const dismissed = [];
  page.on('dialog', async prompt => { dismissed.push(prompt.type()); await prompt.dismiss(); });
  await page.route('**/internal/api/links/' + items[1].id, async route => {
    requests.push(route.request().headers()['idempotency-key']);
    return route.fulfill({ status: requests.length===1 ? 503 : 412 });
  });
  await button(page, '複数選択').click();
  await page.getByRole('checkbox', { name:'このページをすべて選択' }).check();
  await button(page, '一括操作').click();
  await button(dialog, '選択した公開設定のリンクを停止（30件）').click();
  const entries = dialog.locator('.sl-bulk-row');
  await entries.last().scrollIntoViewIfNeeded();
  const affected = entries.nth(1);
  assert.ok((await affected.boundingBox()).y < 0);
  await button(dialog, '停止する').click();
  await affected.getByText('結果未確認').waitFor();
  await frame(page);
  assert.ok(await focused(affected));
  const visible = await affected.boundingBox();
  assert.ok(visible.y > 0 && visible.y + visible.height < 640);
  assert.equal(writes.length, 1);
  await page.keyboard.press('Escape');
  await page.mouse.click(2, 2);
  assert.deepEqual(dismissed, ['confirm','confirm']);
  await button(dialog, '未確認・未実行分を再試行').click();
  await affected.getByText('最初の変更結果は未確認です。').waitFor();
  await dialog.getByText(/競合や設定エラーのある行は/).waitFor();
  assert.equal(writes.length, 1);
  assert.deepEqual(requests, [requests[0], requests[0]]);
  assert.ok(requests[0]);
  assert.ok(await button(dialog, '残りの28件を実行').isVisible());
  await button(dialog, '一覧を再取得').click();
});

test('the quick-create hint and touch targets fit one row at 320px with larger text', async t => {
  const { page } = await workspace(t, 320, 640);
  await page.addStyleTag({ content: 'html { font-size: 125% !important; }' });
  const form = page.getByRole('form', { name: '短縮リンクの作成' });
  const input = form.getByPlaceholder('URLを貼り付け');
  const [width, hint] = await input.evaluate(el => {
    const context = document.createElement('canvas').getContext('2d');
    const style = getComputedStyle(el, '::placeholder');
    context.font = style.fontSize + ' ' + style.fontFamily;
    return [el.clientWidth, context.measureText(el.placeholder).width];
  });
  assert.ok(width >= hint, 'full placeholder fits at 125%');
  const field = await input.boundingBox();
  for (const name of ['作成オプション', '短縮する']) {
    const box = await button(form, name).boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44);
    assert.ok(box.y >= field.y - 1 && box.y + box.height <= field.y + field.height + 1);
    assert.ok(box.x + box.width <= 320);
  }
  assert.ok(await noOverflow(page.locator('html')));
});

test('native folder picker and landscape action sheet fit touch targets above the home inset', async t => {
  const { page } = await workspace(t, 390, 844);
  await button(page, '絞り込み').tap();
  const folders = sheet(page).getByRole('combobox', { name: 'フォルダ' });
  await folders.waitFor();
  assert.ok((await folders.boundingBox()).height >= 44);
  await button(sheet(page), 'キャンセル').tap();
  await page.setViewportSize({ width: 844, height: 390 });
  await page.evaluate(() => {
    for (const edge of ['left', 'right', 'bottom']) {
      document.documentElement.style.setProperty('--shoug-safe-area-' + edge, edge === 'bottom' ? '21px' : '47px');
    }
  });
  await rows(page).first().getByRole('button', { name: / の操作$/ }).tap();
  const remove = button(sheet(page), 'ごみ箱に移動');
  await remove.waitFor();
  await frame(page);
  const box = await remove.boundingBox();
  assert.ok(box.height >= 44);
  assert.ok(box.y + box.height <= 390 - 21);
  assert.ok(await sheet(page).evaluate(el => el.scrollHeight <= el.clientHeight + 1));
});

test('saving one row cannot dismiss an in-flight delete or discard its retry key for another row', async t => {
  const { page, items, writes, holdNextPatch } = await workspace(t, 1440, 900);
  const [edited, removed] = items;
  const edit = holdNextPatch(edited);
  const detail = await openLink(page, rows(page).first());
  await detail.getByLabel('名前', { exact: true }).fill('保存後の名前');
  await button(detail, '保存').click();
  await edit.sent;
  const attempts = [];
  const sent = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/internal/api/links/' + removed.id, async route => {
    const req = route.request();
    assert.equal(req.method(), 'DELETE');
    attempts.push({ key: req.headers()['idempotency-key'], etag: req.headers()['if-match'] });
    if (attempts.length === 1) {
      sent.resolve();
      await release.promise;
      return route.fulfill({ status: 503 });
    }
    items.splice(1, 1);
    const { etag: previous, ...json } = removed;
    json.revision++;
    json.status = 'deleted';
    return route.fulfill({ json, headers: { etag: etag(removed.id, json.revision) } });
  });
  await rowCommand(page, rows(page).nth(1), 'ごみ箱に移動');
  await button(sheet(page), 'ごみ箱に移動').click();
  await sent.promise;
  edit.release();
  await page.locator('.sl-row-name').getByText('保存後の名前', { exact: true }).waitFor();
  release.resolve();
  await sheet(page).getByText(/変更結果を確認できません/).waitFor();
  await sheet(page).getByText(removed.shortUrl, { exact: true }).waitFor();
  await button(sheet(page), '同じ操作を再試行').click();
  await page.getByText('ごみ箱に移動しました。').waitFor();
  await rows(page).nth(1).getByText('資料 3', { exact: true }).waitFor();
  assert.equal(writes.length, 1);
  assert.equal(attempts.length, 2);
  assert.ok(attempts[0].key);
  assert.equal(attempts[0].etag, removed.etag);
  assert.deepEqual(attempts[1], attempts[0]);
});

test('an open alias draft survives a create receipt replacing the underlying cursor page', async t => {
  const { page, items, reads, writes } = await workspace(t, 1440, 900);
  await search(page).fill('資料');
  await button(page, '次へ').click();
  await page.getByText(/2ページ目・25件/).waitFor();
  const item = items[5];
  const sent = Promise.withResolvers();
  const release = Promise.withResolvers();
  const destinationUrl = 'https://example.test/another';
  await page.route('**/internal/api/links', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent.resolve();
    await release.promise;
    return route.fulfill({ status: 201, headers: { etag: etag(id(99), 1) }, json: {
      id: id(99), slug: 'other1', shortUrl: 'https://s.example.test/other1', destinationUrl,
      status: 'active', createdAt: '2026-01-01T00:00:00.000Z', revision: 1,
    } });
  });
  await page.route('**/internal/api/domains?*', route => route.fulfill({ json: {
    items: [{ id: id(101), hostname: 'other.example.test', isDefault: true }], nextCursor: null,
  } }));
  await page.route('**/internal/api/links/' + item.id + '/aliases?*', route => route.fulfill({
    headers: { etag: item.etag }, json: { linkId: item.id, revision: item.revision, items: [], nextCursor: null },
  }));
  await page.getByPlaceholder('URLを貼り付け').fill(destinationUrl);
  await button(page, '短縮する').click();
  await sent.promise;
  await openTool(page, rows(page).first(), item.shortUrl + ' の別名URLを管理');
  const alias = sheet(page).getByRole('textbox', { name: /短縮名/ });
  await alias.fill('my-draft');
  release.resolve();
  await page.locator('.sl-pager').getByText(/1ページ目・5件/).waitFor();
  assert.equal(reads.at(-1).cursor, undefined);
  assert.equal(await alias.inputValue(), 'my-draft');
  await sheet(page).getByText(item.shortUrl, { exact: true }).waitFor();
  assert.ok(await button(sheet(page), '別名を追加する').isEnabled());
  await button(sheet(page), '閉じる').click();
  await pane(page).waitFor({ state: 'detached' });
  assert.equal(await page.getByLabel('短縮URL', { exact: true }).inputValue(), 'https://s.example.test/other1');
  assert.deepEqual(writes, []);
});

test('command menu filters locally, handles IME, and respects editing and navigation guards', async t => {
  const { page, reads, writes } = await workspace(t, 1440, 900);
  const first = detailButton(rows(page).first());
  const commands = page.getByRole('dialog', { name: '操作メニュー' });
  const query = commands.getByRole('textbox', { name: '操作を絞り込む' });
  await first.focus();
  await page.keyboard.press('Control+k');
  await query.waitFor();
  assert.ok(await focused(query));
  assert.equal(await button(commands, 'アクセス分析').count(), 0);
  await query.fill('https://example.test/?internal=1');
  await commands.getByText('該当する操作はありません。').waitFor();
  await query.press('Enter');
  await query.fill('お気');
  await query.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await query.press('ArrowDown');
  assert.ok(await focused(button(commands, 'お気に入り')));
  await page.keyboard.press('ArrowUp');
  assert.ok(await focused(query));
  assert.deepEqual(reads, [{}]);
  assert.doesNotMatch(page.url(), /internal/);
  await query.press('Escape');
  await commands.waitFor({ state: 'detached' });
  assert.ok(await focused(first));

  await page.keyboard.press('Meta+k');
  await query.fill('お気');
  await query.press('Enter');
  await page.getByRole('heading', { name: 'お気に入り' }).waitFor();
  await first.waitFor();
  assert.deepEqual(reads.at(-1), { favorite: 'true' });
  await first.press('g');
  await page.keyboard.press('l');
  await page.getByRole('heading', { name: 'すべてのリンク' }).waitFor();
  await first.waitFor();

  await first.press('n');
  await frame(page);
  const url = page.getByLabel('リンク先URL', { exact: true });
  assert.ok(await focused(url));
  await page.keyboard.type('https://example.test/gln');
  assert.equal(await url.inputValue(), 'https://example.test/gln');
  await url.press('Control+k');
  assert.equal(await commands.count(), 0);
  await first.press('/');
  await frame(page);
  assert.ok(await focused(search(page)));
  await search(page).fill('週報');
  await page.getByText(/1ページ目・5件/).waitFor();
  await first.press('/');
  await frame(page);
  assert.deepEqual(await search(page).evaluate(el => [el.selectionStart, el.selectionEnd]), [0, 2]);

  await openLink(page, rows(page).first());
  const title = pane(page).getByLabel('名前', { exact: true });
  await title.fill('下書き');
  await button(page, '操作メニュー').click();
  await button(commands, 'ごみ箱').click();
  await button(page, '編集を続ける').click();
  assert.equal(await title.inputValue(), '下書き');
  assert.equal(await search(page).inputValue(), '週報');
  assert.deepEqual(writes, []);
});

test('small screen menus keep shortcut scope, persist only the preference, and leave a modal detail alone', async t => {
  const { page, reads, writes } = await workspace(t, 320, 640, 'dark');
  const first = detailButton(rows(page).first());
  await openLink(page, rows(page).first());
  await pane(page).focus();
  await page.keyboard.press('Control+k');
  await page.keyboard.press('/');
  assert.ok(await focused(pane(page)));
  assert.equal(await page.getByRole('dialog').count(), 1);
  await closeLink(page);
  await button(page, '設定').tap();
  await button(sheet(page), '操作メニュー・キー設定').tap();
  const commands = page.getByRole('dialog', { name: '操作メニュー' });
  const letters = commands.getByRole('checkbox', { name: '文字キーを使う' });
  await letters.waitFor();
  assert.ok(await noOverflow(commands));
  await letters.uncheck();
  await button(commands, 'インポート').tap();
  const importer = page.getByRole('dialog', { name: 'インポート' });
  await button(importer, '閉じる').click();
  await importer.waitFor({ state: 'hidden' });
  await first.press('Control+k');
  await commands.waitFor();
  assert.equal(await letters.isChecked(), false);
  await page.keyboard.press('Escape');
  await page.reload();
  await first.waitFor();
  await first.press('n');
  await page.keyboard.press('/');
  await frame(page);
  assert.ok(await focused(first));
  await page.keyboard.press('Meta+k');
  await letters.check();
  await button(commands, 'リンクを検索').tap();
  await frame(page);
  assert.ok(await focused(search(page)));
  assert.deepEqual(reads, [{}, {}]);
  assert.deepEqual(writes, []);
});

test('local daily guide preserves the search, unsaved edit and theme; explains only available actions', async t => {
  const { page, reads, writes } = await workspace(t, 1440, 900);
  await search(page).fill('週報');
  await page.getByRole('heading', { name: 'すべてのリンク' }).waitFor();
  await page.waitForFunction(() => location.search.includes('q='));
  const detail = await openLink(page, rows(page).first());
  const title = detail.getByLabel('名前', { exact: true });
  await title.fill('下書き');
  const url = page.getByRole('region', { name:'リンクを短縮' }).getByLabel('リンク先URL', { exact: true });
  await url.fill('https://example.test/draft');
  const settings = button(page,'設定');
  const before = await page.evaluate(() => [location.href, localStorage.length, sessionStorage.length, window.copies]);
  const queries = [...reads];
  await settings.click();
  await button(page.getByRole('dialog', {name:'設定'}),'使い方').click();
  const guide = page.getByRole('dialog', {name:'使い方'});
  const step = guide.getByText('短縮URLを探す',{exact:true});
  await step.click();
  await guide.getByText(/ドメインを含めて主URL/).waitFor();
  assert.equal(await guide.getByText(/発行されたURLを確認/).isVisible(),false);
  await guide.getByText('短縮URLを作る',{exact:true}).click();
  await guide.getByText(/発行されたURLを確認/).waitFor();
  assert.equal(await guide.getByRole('link').count(),0);
  assert.equal(await guide.getByText('アクセス分析',{exact:true}).count(),0);
  await button(guide,'設定に戻る').click();
  await page.getByRole('dialog',{name:'設定'}).getByRole('combobox').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog',{name:'設定'}).waitFor({state:'hidden'});
  await frame(page);
  assert.ok(await focused(settings));
  assert.equal(await title.inputValue(),'下書き');
  assert.equal(await url.inputValue(),'https://example.test/draft');
  assert.equal(await search(page).inputValue(),'週報');
  assert.deepEqual(await page.evaluate(() => [location.href, localStorage.length, sessionStorage.length, window.copies]),before);
  assert.deepEqual(reads,queries);
  assert.deepEqual(writes,[]);
});

test('daily guide fits a 320px dark touch screen and closes back to settings without network or navigation', async t=>{
  const {page, reads, writes}=await workspace(t,320,640,'dark');
  const settings=button(page,'設定');
  await settings.tap();
  await button(page.getByRole('dialog',{name:'設定'}),'使い方').tap();
  const guide=page.getByRole('dialog',{name:'使い方'});
  await guide.getByText('まとめて登録・出力',{exact:true}).tap();
  await guide.getByText(/1回20件まで/).waitFor();
  await guide.getByText('キーボードで操作する',{exact:true}).tap();
  await guide.getByText('操作メニューを開く',{exact:true}).waitFor();
  assert.ok(await noOverflow(guide));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.ok((await guide.getByText('キーボードで操作する',{exact:true}).boundingBox()).height>=44);
  await button(guide,'閉じる').tap();
  await guide.waitFor({state:'hidden'});
  await settings.tap();
  const menu=page.getByRole('dialog',{name:'設定'});
  await button(menu,'操作メニュー・キー設定').tap();
  const operations=page.getByRole('dialog',{name:'操作メニュー'});
  await operations.getByRole('checkbox',{name:'文字キーを使う'}).waitFor();
  await button(operations,'閉じる').tap();
  assert.deepEqual(reads,[{}]);
  assert.deepEqual(writes,[]);
});

test('edit submit shortcut is scoped to the editor, skips composition and repeat, and waits for the receipt', async t => {
  const { page, items, writes, holdNextPatch } = await workspace(t, 1280, 800);
  const first = rows(page).first();
  const detail = await openLink(page, first);
  await detail.getByText('説明・タグ・公開期間', { exact: true }).click();
  const note = detail.getByLabel('説明', { exact: true });
  await note.fill('保存するメモ');
  await note.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true });
  await note.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, repeat: true });
  await note.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, metaKey: true });
  await search(page).press('Control+Enter');
  assert.deepEqual(writes, []);
  const hold = holdNextPatch(items[0]);
  try {
    await note.press('Meta+Enter');
    await detail.getByText('保存中…').waitFor();
    await note.press('Control+Enter');
    await hold.sent;
  } finally {
    hold.release();
  }
  await detail.waitFor({ state: 'detached' });
  await first.waitFor();
  assert.deepEqual(writes.map(write => write.body), [{ description: '保存するメモ' }]);
  assert.equal(items[0].description, '保存するメモ');
});

test('typing immediately after choosing a field keeps the first character, held Enter never creates a draft', async t => {
  const { page, writes, reads } = await workspace(t, 1440, 900);
  const show = button(page, '操作メニュー');
  const filter = page.getByLabel('操作を絞り込む');
  const url = page.getByLabel('リンク先URL', { exact: true });
  await url.fill('https://example.test/draft');
  await show.click();
  await filter.fill('URL');
  await page.keyboard.down('Enter');
  await frame(page);
  assert.ok(await focused(url));
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  for (const text of ['abc', 'xyz', 'ghi']) {
    await show.click();
    await filter.fill('検索');
    await page.keyboard.press('Enter');
    await page.keyboard.type(text);
    assert.equal(await search(page).inputValue(), text);
  }
  await page.getByText(/1ページ目・5件/).waitFor();
  assert.deepEqual(reads.at(-1), { q: 'ghi' });
  assert.deepEqual(writes, []);
  assert.equal(await url.inputValue(), 'https://example.test/draft');
});

test('a pending search cannot stack a discard prompt over the menu or move focus behind a resized detail', async t => {
  const { page, writes, reads } = await workspace(t, 1440, 900);
  const detail = await openLink(page, rows(page).first());
  const title = detail.getByLabel('名前', { exact: true });
  await title.fill('編集中');
  const show = button(page, '操作メニュー');
  await search(page).fill('保留');
  await show.click();
  await page.getByLabel('操作を絞り込む').waitFor();
  await page.waitForTimeout(320);
  assert.equal(await sheet(page).count(), 1);
  assert.equal(await page.getByText('変更を破棄しますか？').count(), 0);
  await page.setViewportSize({ width: 820, height: 900 });
  await page.getByRole('dialog', { name: 'リンクの詳細' }).waitFor();
  await frame(page);
  assert.ok(await focused(detail));
  assert.equal(await sheet(page).count(), 1);
  assert.equal(await title.inputValue(), '編集中');
  await page.setViewportSize({ width: 1440, height: 900 });
  await button(page, '編集を続ける').click();
  assert.equal(await title.inputValue(), '編集中');
  assert.equal(await search(page).inputValue(), '');
  assert.deepEqual(reads, [{}]);
  assert.deepEqual(writes, []);
});
