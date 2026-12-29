import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';
import { button, startImport } from './ui.mjs';

let server, browser, origin;
before(async () => {
  server = await createServer({
    root:fileURLToPath(new URL('../',import.meta.url)), envFile:false, logLevel:'error',
    define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"'},
    server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false},
  });
  await server.listen(0);
  origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await (process.env.SHOUG_WORKSPACE_BROWSER === 'webkit' ? webkit : chromium).launch();
});
after(async () => { await browser?.close(); await server?.close(); });

function row(n) {
  const id = '019c182a-0000-7000-8000-' + String(n).padStart(12,'0');
  return {
    id, revision:1, etag:'"sl-'+id+'-v1"', status:'paused', isFavorite:true,
    title:n===202 ? '=資料' : '資料 '+n, description:null, startsAt:null, expiresAt:null,
    shortUrl:'https://s.example.test/link-'+n, slug:'link-'+n,
    destinationUrl:'https://example.test/page/'+n+'?q=sample#section', createdAt:'2026-01-01T00:00:00.000Z',
  };
}

async function workspace(t,width,query='') {
  const context = await browser.newContext({
    viewport:{width,height:800}, acceptDownloads:true, colorScheme:width===320?'dark':'light',
    isMobile:width===320, hasTouch:width===320, serviceWorkers:'block', locale:'ja-JP',
  });
  const page = await context.newPage();
  const errors = [], downloads = [], scans = [];
  const state = { failure:0, hold:null };
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('download', download => downloads.push(download));
  t.after(async () => {
    state.hold?.resolve();
    await context.close();
    assert.deepEqual(errors,[]);
  });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin || request.method()!=='GET') {
      errors.push('Unexpected external request or write');
      return route.abort();
    }
    if (!url.pathname.startsWith('/internal/api/')) return route.continue();
    if (['/internal/api/tags','/internal/api/folders'].includes(url.pathname)) {
      return route.fulfill({json:{items:[],nextCursor:null}});
    }
    if (url.pathname !== '/internal/api/links') {
      errors.push('Unknown API request');
      return route.abort();
    }
    const params = Object.fromEntries(url.searchParams);
    const size = Number(params.limit ?? 50);
    const offset = Number(params.cursor ?? 0);
    if (params.limit) {
      scans.push(params);
      if (offset && state.hold) await state.hold.promise;
      if (offset && state.failure) return route.fulfill({status:state.failure});
    } else if ([401,403].includes(state.failure)) return route.fulfill({status:state.failure});
    const end = Math.min(offset+size,202);
    const items = Array.from({length:end-offset},(_,n)=>row(n+1+offset));
    return route.fulfill({json:{items,nextCursor:end===202 ? null : String(end)}});
  });
  await page.goto(origin+'/'+query);
  await page.getByRole('listitem').first().waitFor();
  return {page,dialog:page.getByRole('dialog'),downloads,scans,state};
}

async function download(page,dialog,format) {
  const event = page.waitForEvent('download');
  await button(dialog,format+'を保存').click();
  const file = await event;
  assert.equal(file.suggestedFilename(),'shoug-link-matching.'+format.toLowerCase());
  return readFile(await file.path(),'utf8');
}

for (const width of [1280,320]) test('export from page two preserves filters and never broadens a selection at '+width, async t => {
  const filters = {status:'paused',q:'資料',favorite:'true',sort:'oldest'};
  const {page,dialog,scans,downloads} = await workspace(t,width,'?'+new URLSearchParams(filters));
  await button(page,'次へ').click();
  await page.getByText('資料 51',{exact:true}).waitFor();
  await button(page,'エクスポート').click();
  await dialog.getByText('現在のページを保存（50件）').waitFor();
  assert.equal(scans.length,0);
  await button(dialog,'全ページを取得').click();
  await dialog.getByText('条件に合う全ページを保存（202件）').waitFor();
  assert.equal(downloads.length,0);
  assert.deepEqual(scans,[{...filters,limit:'200'},{...filters,limit:'200',cursor:'200'}]);
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
  const json = JSON.parse(await download(page,dialog,'JSON'));
  assert.equal(json.scope,'matching');
  assert.equal(json.items.length,202);
  assert.equal(json.items[0].destinationUrl,row(1).destinationUrl);
  assert.equal(json.items[201].title,'=資料');
  assert.doesNotMatch(JSON.stringify(json),/019c182a|etag|cursor/);
  assert.match(await download(page,dialog,'CSV'),/"'=資料"/);
  assert.equal(scans.length,2);
  await button(dialog,'閉じる').click();
  await button(page,'複数選択').click();
  await page.getByRole('listitem').first().getByRole('checkbox').check();
  await button(page,'エクスポート').click();
  await dialog.getByText('選択したリンクを保存（1件）').waitFor();
  assert.equal(await button(dialog,'全ページを取得').count(),0);
  assert.equal(scans.length,2);
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
});

test('a cancelled, failed, or denied scan cannot expose a previous or partial full export', async t => {
  const {page,dialog,state,downloads} = await workspace(t,320);
  await button(page,'エクスポート').click();
  state.hold = Promise.withResolvers();
  await button(dialog,'全ページを取得').click();
  await dialog.getByText(/全ページを取得中… 200件/).waitFor();
  assert.equal(await button(dialog,'CSVを保存').count(),0);
  await button(dialog,'取得を中止').click();
  state.hold.resolve();
  state.hold = null;
  await dialog.getByText('現在のページを保存（50件）').waitFor();
  await button(dialog,'全ページを取得').click();
  await dialog.getByText('条件に合う全ページを保存（202件）').waitFor();
  state.failure = 503;
  await button(dialog,'全ページを再取得').click();
  await dialog.getByText(/途中までの結果は破棄/).waitFor();
  assert.equal(await button(dialog,'JSONを保存').count(),0);
  state.failure = 403;
  await button(dialog,'全ページを再取得').click();
  await dialog.waitFor({state:'detached'});
  await page.getByText(/リンクを閲覧する権限がありません/).waitFor();
  assert.equal(await button(page,'エクスポート').count(),0);
  assert.equal(downloads.length,0);
});
