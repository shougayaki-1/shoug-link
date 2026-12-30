import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';
import { button, openLink, openTool, rowCommand } from './ui.mjs';
import { styleKey } from '../src/features/links/qr/saved-style.ts';

let server, browser, origin;
before(async ()=>{
  server = await createServer({
    root:fileURLToPath(new URL('../', import.meta.url)), envFile:false,
    define:{ 'import.meta.env.VITE_WEB_API_ENABLED':'"true"', 'import.meta.env.VITE_STRICT_LIMITS_ENABLED':'"true"' },
    server:{ host:'127.0.0.1', port:0, strictPort:true, hmr:false }, logLevel:'error',
  });
  await server.listen(0);
  origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await (process.env.SHOUG_WORKSPACE_BROWSER === 'webkit' ? webkit : chromium).launch();
});
after(async ()=>{ await browser?.close(); await server?.close(); });

const id = n=>'019c181a-0000-7000-8000-' + String(n).padStart(12,'0');
const createdAt = '2026-01-01T00:00:00.000Z';
const primary = 'https://main.test/poster';
const target = 'https://print.test/poster';
const waitForDecode = dialog=>dialog.getByText(/短縮URLとの一致を確認/).waitFor();
const slot = dialog=>dialog.locator('summary').filter({ hasText:'この端末のスタイル' });
const label = dialog=>dialog.getByRole('checkbox',{ name:'QRの下に短縮URLを表示' });
const scheduled = { startsAt:'2026-01-01T00:01:00.000Z', expiresAt:'2026-01-01T00:02:00.000Z' };

async function openList(t, width, period, {aliasUrl = target, height = 800} = {}) {
  const context = await browser.newContext({ viewport:{width,height}, colorScheme:width === 320 ? 'dark' : 'light',
    isMobile:width === 320, hasTouch:width === 320, serviceWorkers:'block', acceptDownloads:true });
  const page = await context.newPage();
  const errors = [], downloads = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', error=>errors.push(error.message));
  page.on('download', download=>downloads.push(download));
  t.after(async ()=>{ await context.close(); assert.deepEqual(errors, []); });
  await page.addInitScript(()=>{
    window.copies = [];
    Object.defineProperty(navigator,'clipboard',{ value:{ async writeText(text) {
      if (window.denyCopy) throw Error('denied');
      if (window.holdCopy) await window.holdCopy.promise;
      window.copies.push(text);
    } } });
  });
  const item = { id:id(1), slug:'poster', title:'合成テスト', status:'active', createdAt,
    destinationUrl:'https://destination.test/article?private=1', shortUrl:primary, description:null,
    etag:'"sl-'+id(1)+'-v1"', revision:1, startsAt:null, expiresAt:null, ...period };
  const url = new URL(aliasUrl);
  const alias = { id:id(3), domainId:id(2), createdAt, slug:url.pathname.slice(1), shortUrl:aliasUrl, enabled:true, deletedAt:null };
  const domain = { id:id(2), hostname:url.hostname, isDefault:true };
  const state = { aliases:[alias], domains:[domain], read:0, lists:0, usedCount:0 };
  await context.route('**/*', async route=>{
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin || request.method() !== 'GET') {
      errors.push('Unexpected external request or write');
      return route.abort();
    }
    if (!url.pathname.startsWith('/internal/api/')) return route.continue();
    const list = items=>({items,nextCursor:null});
    const owner = { linkId:item.id, revision:item.revision };
    const headers = { ETag:item.etag };
    switch (url.pathname.slice('/internal/api/'.length)) {
      case 'folders': case 'tags': return route.fulfill({ json:list([]) });
      case 'links': state.lists++; return route.fulfill({ json:list([item]) });
      case 'domains': return route.fulfill({ json:list(state.domains) });
      case 'links/'+item.id+'/aliases':
        state.read++;
        if (state.hold) await state.hold;
        if (state.denied) return route.fulfill({ status:403 });
        return route.fulfill({ headers, json:{...owner,...list(state.aliases)} });
      case 'links/'+item.id+'/usage-limit':
        return route.fulfill({ headers, json:{...owner, usedCount:state.usedCount,
          usageLimit:{maxCount:1, requiresConfirmation:true}} });
      default: errors.push(url.pathname); return route.abort();
    }
  });
  if (period.startsAt) await page.clock.install({ time:new Date(createdAt) });
  await page.goto(item.status === 'deleted' ? origin+'/?status=deleted' : origin);
  const row = page.getByRole('listitem');
  await row.waitFor();
  return {page,row,state,alias,downloads};
}

async function workspace(t, width, period = {}, aliasUrl = target) {
  const view = await openList(t,width,period,{aliasUrl});
  const { page, row } = view;
  const dialog = page.getByRole('dialog');
  await openTool(page, row, primary+' の別名URLを管理');
  const show = button(dialog.getByRole('group',{ name:aliasUrl, exact:true }), 'QRコード');
  await show.waitFor();
  return { ...view, dialog, show };
}

async function downloadQr(page, dialog, format, size, expected, height = size) {
  if (height > size) await dialog.getByText(`保存画像 ${size} × ${height} px`, {exact:false}).waitFor();
  const event = page.waitForEvent('download');
  await button(dialog,format.toUpperCase()+'で保存').click();
  const download = await event;
  const bytes = await readFile(await download.path());
  if (format === 'svg') {
    assert.doesNotMatch(bytes.toString(), /destination\.test|private|<script|href="https?:/);
    const lines = [...bytes.toString().matchAll(/<text [^>]+>([^<]+)<\/text>/g)];
    assert.equal(lines.map(([,line])=>line).join(''), height > size ? expected : '');
  }
  const mime = format === 'svg' ? 'image/svg+xml' : 'image/png';
  const decoded = await page.evaluate(async src=>{
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    const w = canvas.width = image.naturalWidth, h = canvas.height = image.naturalHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image,0,0);
    const pixels = ctx.getImageData(0,0,w,h).data;
    // Check the downloaded pixels, including SVG font fallback and PNG export.
    let left = w, right = 0, bottom = 0;
    for (let y=w; y<h; y++) for (let x=0; x<w; x++) {
      if (pixels[(y*w+x)*4] < pixels[0]-50) {
        left = Math.min(left,x);
        right = Math.max(right,x);
        bottom = y;
      }
    }
    const readable = h === w || (left > 0 && right < w-1 && right-left > w/2 && bottom > h-w/12 && bottom < h-1);
    return [w,h,window.jsQR(pixels,w,h)?.data,readable];
  }, 'data:'+mime+';base64,'+bytes.toString('base64'));
  assert.deepEqual(decoded,[size,height,expected,true]);
}

const noOverflow = panel=>panel.evaluate(el=>[el,...el.querySelectorAll('.MuiDialogContent-root')]
  .every(node=>node.scrollWidth<=node.clientWidth));
const description = control=>control.evaluate(el=>document.getElementById(el.getAttribute('aria-describedby'))?.textContent);

for (const width of [320,1280]) test('filter aliases locally by host and setting at '+width,async t=>{
  const {page,row,state,alias}=await openList(t,width,{});
  const other={...alias,id:id(4),domainId:id(5),shortUrl:'https://other.test/poster',enabled:false};
  const unavailable={...alias,id:id(6),domainId:id(7),shortUrl:'https://old.test/poster'};
  state.domains.push({id:id(5),hostname:'other.test',isDefault:false});
  state.aliases.push(other,unavailable);
  await openTool(page,row,primary+' の別名URLを管理');
  const dialog=page.getByRole('dialog',{name:'別名URLの管理'});
  const filter=dialog.getByRole('combobox',{name:'表示する別名'});
  const query=dialog.getByRole('textbox',{name:'別名URLを絞り込む'});
  const group=item=>dialog.getByRole('group',{name:item.shortUrl,exact:true});
  await group(alias).waitFor();
  await dialog.getByText(/使用回数は、このリンク単位で共有/).waitFor();
  assert.ok(await group(other).isVisible());
  assert.ok(await group(unavailable).isVisible());
  const read=state.read;
  const lists=state.lists;
  await query.fill('POSTER');
  await dialog.getByText('3件中 3件を表示').waitFor();
  await query.fill('other.test');
  await dialog.getByText('3件中 1件を表示').waitFor();
  assert.equal(await group(alias).count(),0);
  assert.ok(await group(other).isVisible());
  await filter.selectOption('enabled');
  await dialog.getByText('条件に合う別名はありません。').waitFor();
  await button(dialog,'絞り込みを解除').click();
  assert.equal(await query.inputValue(),'');
  await filter.selectOption('paused');
  assert.ok(await group(other).isVisible());
  assert.equal(await group(unavailable).count(),0);
  await filter.selectOption('domain-unavailable');
  assert.ok(await group(unavailable).isVisible());
  assert.equal(await group(other).count(),0);
  await button(dialog,'絞り込みを解除').click();
  assert.ok(await group(alias).isVisible());
  assert.ok(await group(other).isVisible());
  assert.ok(await group(unavailable).isVisible());
  assert.equal(state.read,read);
  assert.equal(state.lists,lists);
  assert.deepEqual(await page.evaluate(()=>[location.pathname,window.copies,sessionStorage.length]),['/',[],0]);
  assert.equal(await noOverflow(dialog),true);
});

for (const width of [320,1280]) test('primary QR stays printable as publication starts and ends at '+width,async t=>{
  const {page,row,state} = await openList(t,width,scheduled,{height:640});
  const dialog = page.getByRole('dialog',{ name:'QRコード', exact:true });
  const copy = button(row,primary+' をコピー');
  assert.equal(await description(copy),'公開予定');
  await copy.click();
  await page.locator('.sl-toast').getByText(/開始前は転送されません/).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.copies),[primary]);
  await button(row,primary+' の操作').click();
  const menu = page.getByRole('dialog',{name:'合成テスト'});
  await menu.getByText(/公開予定/).waitFor();
  assert.match(await description(button(menu,'コピー')),/開始前/);
  await button(menu,'QRコード').click();
  await waitForDecode(dialog);
  const save = button(dialog,'PNGで保存');
  assert.match(await description(save),/公開予定/);
  assert.ok(await noOverflow(dialog));
  assert.ok(await save.evaluate(el=>{
    const content = el.closest('.MuiDialogContent-root').getBoundingClientRect();
    const notice = document.getElementById(el.getAttribute('aria-describedby')).getBoundingClientRect();
    return notice.top>=content.top && notice.bottom<=el.getBoundingClientRect().top &&
      el.getBoundingClientRect().bottom<=content.bottom;
  }));
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('jsqr'))});
  await downloadQr(page,dialog,'png',512,primary);
  await page.clock.pauseAt(new Date(Date.parse(scheduled.startsAt)-1));
  assert.match(await description(save),/公開予定/);
  await page.clock.runFor(1);
  await dialog.getByText(/公開予定/).waitFor({state:'detached'});
  assert.equal(await description(save),undefined);
  await page.clock.fastForward(59999);
  assert.equal(await description(save),undefined);
  await page.clock.runFor(1);
  await dialog.getByText(/期間終了/).waitFor();
  assert.match(await description(button(dialog,'SVGで保存')),/転送されません/);
  await page.clock.resume();
  await downloadQr(page,dialog,'svg',512,primary);
  assert.equal(state.lists,1);
  assert.equal(state.read,0);
  assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
});

for (const [period,reason] of [
  [{status:'paused',expiresAt:undefined},/停止中のため転送されません/],
  [{startsAt:undefined},/公開期間を確認できません/],
  [{startsAt:createdAt,expiresAt:createdAt},/公開期間が不正/],
]) test('row, manual copy and detail QR agree on '+reason,async t=>{
  const {page,row} = await openList(t,320,period,{height:640});
  await rowCommand(page,row,'コピー');
  await page.locator('.sl-toast').getByText(reason).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.copies),[primary]);
  await page.evaluate(()=>{window.denyCopy = true;});
  const detail = await openLink(page,row);
  await button(detail,'コピー').click();
  const manual = page.getByRole('dialog',{name:'短縮URLを手動でコピーしてください'});
  await manual.getByText(reason).waitFor();
  assert.match(await description(manual),reason);
  assert.equal(await manual.getByLabel('短縮URL',{exact:true}).inputValue(),primary);
  await button(manual,'閉じる').click();
  await button(detail,'QRコード').click();
  const dialog = page.getByRole('dialog',{name:'QRコード',exact:true});
  await waitForDecode(dialog);
  await dialog.getByText(reason).waitFor();
  assert.doesNotMatch(await dialog.innerText(),/destination\.test|private/);
  assert.ok(await noOverflow(dialog));
  assert.ok(await button(dialog,'PNGで保存').isEnabled());
});

test('trash keeps the copy warning and offers no QR action',async t=>{
  const {page,row} = await openList(t,320,{status:'deleted',expiresAt:undefined});
  await button(row,primary+' の操作').click();
  const menu = page.getByRole('dialog',{name:'合成テスト'});
  await menu.getByText(/削除済み/).waitFor();
  assert.equal(await button(menu,'QRコード').count(),0);
  await button(menu,'コピー').click();
  await page.locator('.sl-toast').getByText(/削除済みのため転送されません/).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.copies),[primary]);
});

test('a delayed clipboard response uses the end time reached in the meantime',async t=>{
  const {page,row} = await openList(t,320,{...scheduled,startsAt:createdAt});
  await page.evaluate(()=>{window.holdCopy = Promise.withResolvers();});
  await button(row,primary+' をコピー').click();
  await page.clock.fastForward(120000);
  await page.evaluate(()=>window.holdCopy.resolve());
  await page.locator('.sl-toast').getByText(/期間終了/).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.copies),[primary]);
});

for (const width of [1280,320]) test('save the selected alias and reuse only its style at '+width,async t=>{
  const { page, row, dialog, state, show } = await workspace(t, width);
  const draft = dialog.getByRole('textbox',{name:'短縮名'});
  await draft.fill('new-draft');
  await show.click();
  await dialog.getByRole('heading',{name:'別名URLのQRコード'}).waitFor();
  await waitForDecode(dialog);
  for (const name of ['PNGで保存','SVGで保存']) {
    assert.ok(await button(dialog,name).evaluate(el=>{
      const box = el.getBoundingClientRect(), content = el.closest('.MuiDialogContent-root').getBoundingClientRect();
      return box.height >= 48 && box.top >= content.top && box.bottom <= content.bottom;
    }));
  }
  await dialog.getByLabel('コードの色').selectOption('#00483D');
  await dialog.getByLabel('保存サイズ').selectOption('256');
  await dialog.getByRole('button',{name:/背景色・余白/}).click();
  await dialog.getByLabel('背景色').selectOption('#FFF7E3');
  await dialog.getByLabel('余白').selectOption('6');
  await dialog.locator('input[type=file]').setInputFiles({name:'synthetic-name.png', mimeType:'image/png',
    buffer:await readFile(new URL('../public/link-180.png',import.meta.url))});
  await dialog.locator('svg image').waitFor();
  await waitForDecode(dialog);
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('jsqr'))});
  for (const format of ['png','svg']) await downloadQr(page, dialog, format, 256, target);
  assert.equal(state.read,4);
  await label(dialog).check();
  await waitForDecode(dialog);
  assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
  await slot(dialog).click();
  await button(dialog,'スタイルを保存').click();
  const style = { ink:'#00483D', paper:'#FFF7E3', pixels:256, border:6, ecc:'H' };
  assert.deepEqual(await page.evaluate(()=>({...localStorage})), { [styleKey]:JSON.stringify(style) });
  assert.ok(await noOverflow(dialog));
  for (const format of ['png','svg']) await downloadQr(page, dialog, format, 256, target, 282);
  assert.equal(state.read,6);
  await button(dialog,'別名一覧に戻る').click();
  assert.equal(await draft.inputValue(),'new-draft');
  assert.ok(await show.evaluate(el=>el===document.activeElement));
  await button(dialog,'閉じる').click();

  await page.reload();
  await rowCommand(page,row,'QRコード');
  assert.equal(await dialog.getByLabel('保存サイズ').inputValue(),'512');
  await button(dialog,'マイスタイル').click();
  await waitForDecode(dialog);
  assert.equal(await label(dialog).isChecked(),false);
  assert.equal(await dialog.getByLabel('コードの色').inputValue(),style.ink);
  assert.equal(await dialog.locator('svg image').count(),0);
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('jsqr'))});
  await downloadQr(page, dialog,'png',256,primary);
  assert.equal(state.read,6);
  await slot(dialog).click();
  await button(dialog,'スタイルを上書き').click();
  assert.equal(await button(dialog,'マイスタイル').getAttribute('aria-pressed'),'true');
  await button(dialog,'保存を削除').click();
  assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
  assert.equal(await button(dialog,'マイスタイル').count(),0);
  await label(dialog).check();
  await button(dialog,'印刷').click();
  for (const format of ['png','svg']) await downloadQr(page, dialog, format, 2048, primary, 2256);
  assert.equal(state.read,6);
  assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
});

for (const width of [1280,320]) test('print a long alias and cancel a pending save when toggling the label at '+width,async t=>{
  const domain = [63,63,63,56].map(n=>'d'.repeat(n)).join('.')+'.test';
  const url = 'https://'+domain+'/'+'a-b_'.repeat(16);
  const {page,dialog,show,state,downloads} = await workspace(t,width,{},url);
  await show.click();
  await dialog.getByLabel('保存サイズ').selectOption('256');
  await waitForDecode(dialog);
  const hold = Promise.withResolvers();
  state.hold = hold.promise;
  await button(dialog,'SVGで保存').click();
  await dialog.getByText(/登録状態を確認中/).waitFor();
  await label(dialog).check();
  hold.resolve();
  await waitForDecode(dialog);
  assert.ok(await noOverflow(dialog));
  await page.addScriptTag({path:fileURLToPath(import.meta.resolve('jsqr'))});
  for (const format of ['png','svg']) await downloadQr(page, dialog, format, 256, url, 522);
  assert.equal(downloads.length,2);
});

test('a stale reservation closes the old alias controls until the list is fetched again',async t=>{
  const { page, dialog, state, alias, show, downloads } = await workspace(t, 320);
  state.aliases = [alias,{...alias,id:id(4)}];
  await show.click();
  await dialog.getByText(/登録状態が一致しません/).waitFor();
  assert.equal(await dialog.getByRole('img').count(),0);
  await page.keyboard.press('Escape');
  await dialog.getByText(/ほかの変更が保存されました/).waitFor();
  assert.equal(await show.count(),0);
  assert.equal(await button(dialog,'コピー').count(),0);
  assert.equal(await button(dialog,'停止').count(),0);
  const lists = state.lists;
  state.aliases = [alias];
  await button(dialog,'一覧を再取得').click();
  await page.getByRole('listitem').waitFor();
  assert.equal(state.lists,lists+1);
  assert.equal(downloads.length,0);
});

test('a changed alias cannot save its previous printed label',async t=>{
  const {dialog,show,state,alias,downloads} = await workspace(t,320);
  await show.click();
  await label(dialog).check();
  await waitForDecode(dialog);
  state.aliases = [{...alias, slug:'changed', shortUrl:'https://print.test/changed'}];
  await button(dialog,'SVGで保存').click();
  await dialog.getByText(/登録状態が一致しません/).waitFor();
  assert.equal(await dialog.getByRole('img').count(),0);
  assert.equal(downloads.length,0);
});

test('lost access during a download prevents copying from an obsolete alias page',async t=>{
  const { page, dialog, state, show, downloads } = await workspace(t, 1280);
  await show.click();
  await waitForDecode(dialog);
  state.denied = true;
  await button(dialog,'PNGで保存').click();
  await dialog.getByText(/ログイン状態と操作権限/).waitFor();
  await button(dialog,'別名一覧に戻る').click();
  await dialog.getByText(/ログイン状態と操作権限/).waitFor();
  assert.equal(await show.count(),0);
  assert.equal(await button(dialog,'コピー').count(),0);
  assert.equal(await dialog.getByText(/別名の設定は有効/).count(),0);
  const lists = state.lists;
  await page.keyboard.press('Escape');
  await page.getByRole('listitem').waitFor();
  assert.equal(state.lists,lists+1);
  assert.equal(downloads.length,0);
});

test('newly consumed limits and removed domains block downloads',async t=>{
  const { page, dialog, state, show, downloads } = await workspace(t, 320);
  await show.click();
  await waitForDecode(dialog);
  state.usedCount = 1;
  await button(dialog,'SVGで保存').click();
  await dialog.getByText(/利用上限に達して/).waitFor();
  assert.equal(await button(dialog,'PNGで保存').count(),0);
  assert.ok(await dialog.getByRole('alert').evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Escape');
  state.usedCount = 0;
  await show.click();
  await waitForDecode(dialog);
  state.domains = [];
  await button(dialog,'PNGで保存').click();
  await dialog.getByText(/登録状態が一致しません/).waitFor();
  assert.equal(downloads.length,0);
});

test('an omitted publication setting is not permission to distribute an alias',async t=>{
  const { dialog, show, downloads } = await workspace(t,320,{expiresAt:undefined});
  await dialog.getByText(/公開期間を確認できない/).waitFor();
  assert.ok(await show.isDisabled());
  assert.equal(downloads.length,0);
});

test('the publication window changes while open and cancelled checks cannot download',async t=>{
  const { page, dialog, state, show, downloads } = await workspace(t,1280,scheduled);
  assert.ok(await show.isDisabled());
  await page.clock.fastForward(60000);
  await show.click();
  await waitForDecode(dialog);
  const hold = Promise.withResolvers();
  state.hold = hold.promise;
  await button(dialog,'PNGで保存').click();
  await dialog.getByText(/登録状態を確認中/).waitFor();
  await dialog.getByLabel('コードの色').selectOption('#00483D');
  hold.resolve();
  await waitForDecode(dialog);
  await page.clock.fastForward(60000);
  await dialog.getByText(/公開中の別名URLを確認できません/).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await show.isDisabled());
  assert.equal(downloads.length,0);
});

test('expiry during an alias check explains the disabled QR beside its copy button',async t=>{
  const {page,dialog,state,show,downloads} = await workspace(t,320,{...scheduled,startsAt:createdAt});
  await show.click();
  await waitForDecode(dialog);
  // A two-minute jump during the request also fires WebKit's 15 s network
  // timeout. Start the check just before expiry to isolate the boundary.
  await page.clock.pauseAt(new Date(Date.parse(scheduled.expiresAt)-1));
  const hold = Promise.withResolvers();
  state.hold = hold.promise;
  const started = page.waitForRequest('**/internal/api/links/*/aliases?*');
  await button(dialog,'PNGで保存').click();
  await started;
  await dialog.getByText(/登録状態を確認中/).waitFor();
  await page.clock.runFor(1);
  await dialog.getByRole('alert').getByText(/期間終了/).waitFor();
  hold.resolve();
  await page.clock.resume();
  await button(dialog,'別名一覧に戻る').click();
  const alias = dialog.getByRole('group',{name:target});
  await alias.getByText(/主リンクは期間終了/).waitFor();
  const copy = button(alias,'コピー');
  assert.match(await description(copy),/期間終了/);
  assert.ok(await show.isDisabled());
  await copy.click();
  assert.deepEqual(await page.evaluate(()=>window.copies),[target]);
  assert.equal(downloads.length,0);
});

test('blocked storage leaves the editor and downloads usable',async t=>{
  const { page, dialog, show } = await workspace(t,320);
  await page.evaluate(()=>Object.defineProperty(window,'localStorage',{
    get(){ throw new DOMException('blocked','SecurityError'); },
  }));
  await show.click();
  await waitForDecode(dialog);
  await slot(dialog).click();
  await button(dialog,'スタイルを保存').click();
  await dialog.getByText(/端末に変更を保存できません/).waitFor();
  assert.equal(await button(dialog,'マイスタイル').count(),0);
  assert.ok(await button(dialog,'PNGで保存').isEnabled());
});
