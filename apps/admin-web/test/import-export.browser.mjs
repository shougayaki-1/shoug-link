import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';
import { button, startImport , startExport } from './ui.mjs';
import { importResumeTests } from './import-resume.mjs';
import { importBatchTests } from './import-batches.mjs';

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
  const state = { failure:0, hold:null, create:null, calls:[], pages:[] };
  await page.addInitScript(() => {
    window.importCopies = [];
    Object.defineProperty(navigator,'clipboard',{value:{
      writeText:async text => {
        if (window.refuseCopy) throw new Error('Synthetic refusal');
        window.importCopies.push(text);
      },
    }});
  });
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
    if (state.create && url.href === origin+'/internal/api/csrf' && request.method()==='GET') {
      return route.fulfill({json:{token:'1234567890.'+'b'.repeat(64)}});
    }
    if (state.create && url.href === origin+'/internal/api/links' && request.method()==='POST') {
      const body = request.postDataJSON();
      const key = request.headers()['idempotency-key'];
      state.calls.push({body,key});
      const {status=201,n=state.calls.length} = await state.create(state.calls.length);
      if (status!==201) return route.fulfill({status});
      const id = '019c187b-0000-7000-8000-'+String(n).padStart(12,'0');
      const slug = 'abc'+String(n).padStart(3,'0');
      return route.fulfill({status, headers:{etag:'"sl-'+id+'-v1"'},json:{
        id,slug,shortUrl:'https://s.example.test/'+slug,status:'active',revision:1,
        destinationUrl:body.destinationUrl,createdAt:'2026-01-01T00:00:00.000Z',folderId:null,tagIds:[],
      }});
    }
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
    if (!params.limit) state.pages.push(params);
    const size = Number(params.limit ?? 50);
    const offset = Number(params.cursor ?? 0);
    if (params.limit) {
      scans.push(params);
      if (offset && state.hold) await state.hold.promise;
      if (offset && state.failure) return route.fulfill({status:state.failure});
    } else if ([401,403].includes(state.failure)) return route.fulfill({status:state.failure});
    const end = Math.min(offset+size,202);
    const items = Array.from({length:end-offset},(_,n)=>row(n+1+offset));
    if (offset===0 && state.latest) items[0] = state.latest;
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
  await startExport(page);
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
  await startExport(page);
  await dialog.getByText('選択したリンクを保存（1件）').waitFor();
  assert.equal(await button(dialog,'全ページを取得').count(),0);
  assert.equal(scans.length,2);
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
});

test('an invalid or composing search cannot export a previous set of matches', async t => {
  const {page,dialog,scans,state,downloads} = await workspace(t,320,'?q=before');
  const input = page.getByRole('searchbox');
  await button(page,'複数選択').click();
  await page.getByRole('listitem').first().getByRole('checkbox').check();
  const save = button(page,'エクスポート');
  assert.ok(await save.isEnabled());
  await input.fill('あ'.repeat(257));
  await page.getByText(/256文字以内/).waitFor();
  assert.ok(await save.isDisabled());
  await input.dispatchEvent('compositionstart');
  await input.fill('before');
  assert.ok(await save.isDisabled());
  await input.fill('確定後');
  assert.ok(await save.isDisabled());
  await save.evaluate(el=>el.click());
  assert.equal(await dialog.count(),0);
  assert.deepEqual(scans,[]);
  assert.deepEqual(downloads,[]);
  assert.deepEqual(state.pages.map(query=>query.q),['before']);
  await input.dispatchEvent('compositionend');
  const sent = page.waitForRequest(r => new URL(r.url()).searchParams.get('q')==='確定後');
  await input.press('Enter');
  await sent;
  await startExport(page);
  await button(dialog,'全ページを取得').click();
  await dialog.getByText('条件に合う全ページを保存（202件）').waitFor();
  assert.deepEqual(scans.map(query=>query.q),['確定後','確定後']);
});

test('a cancelled, failed, or denied scan cannot expose a previous or partial full export', async t => {
  const {page,dialog,state,downloads} = await workspace(t,320);
  await startExport(page);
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

async function review(page,text,format='text',names=false) {
  const dialog = await startImport(page);
  if (format!=='text') await dialog.getByLabel('入力形式').selectOption(format);
  if (names) await dialog.getByRole('checkbox',{name:'名前（title）も取り込む'}).check();
  await dialog.getByLabel('登録するURL').fill(text);
  await button(dialog,'登録内容を確認').click();
  await dialog.getByText('登録する行を選択').waitFor();
  return dialog;
}

importResumeTests({workspace, review, row});
importBatchTests({workspace, row});

test('a pending single creation keeps import editable but defers checking and writing until the receipt', async t => {
  const {page,scans,state} = await workspace(t,320);
  const destinationUrl = 'https://example.test/in-progress?part=3#slide';
  const release = Promise.withResolvers();
  state.create = async n => {
    if (n === 1) {
      await release.promise;
      const id = '019c187b-0000-7000-8000-000000000001';
      state.latest = { ...row(1), destinationUrl, id, etag:'"sl-'+id+'-v1"', status:'active',
        shortUrl:'https://s.example.test/abc001', slug:'abc001' };
    }
    return { n };
  };
  const create = page.getByRole('region', { name:'リンクを短縮' });
  await create.getByLabel('リンク先URL').fill(destinationUrl);
  const done = page.waitForResponse(r => r.url()===origin+'/internal/api/links' && r.request().method()==='POST');
  let dialog;
  try {
    await button(create,'短縮する').click();
    dialog = await review(page,destinationUrl+'\nhttps://example.test/new');
    await dialog.getByText(/単体の短縮が終わると照合・登録できます/).waitFor();
    assert.ok(await button(dialog,'登録済みの転送先を確認').isDisabled());
    assert.ok(await button(dialog,'2件を公開登録').isDisabled());
    const second = dialog.getByRole('checkbox',{name:'2行目を登録'});
    await second.uncheck();
    assert.ok(await button(dialog,'1件を公開登録').isDisabled());
    assert.deepEqual(scans, []);
    assert.equal(state.calls.length,1);
  } finally {
    release.resolve();
    await done;
  }
  await button(dialog,'登録済みの転送先を確認').click();
  await dialog.getByText('1行目・登録済みのため除外').waitFor();
  await dialog.getByText('公開設定 1件・停止中 0件').waitFor();
  assert.ok(await button(dialog,'0件を公開登録').isDisabled());
  await dialog.getByRole('checkbox',{name:'2行目を登録'}).check();
  await button(dialog,'1件を公開登録').click();
  await dialog.getByText(/処理が完了しました/).waitFor();
  assert.deepEqual(state.calls.map(call=>call.body.destinationUrl),[destinationUrl,'https://example.test/new']);
});

for (const width of [1280,320]) test('choose rows, exclude matches, then copy only the created URLs at '+width, async t => {
  const {page,state,scans} = await workspace(t,width,'?status=paused&q=sample');
  const items = [
    {destinationUrl:row(202).destinationUrl,title:'既存'},
    {destinationUrl:row(202).destinationUrl+'2',title:' 名前付き '},
    {destinationUrl:'https://example.test/omit',title:'省く'},
    {destinationUrl:'https://other.test/?secret=synthetic#anchor',title:'次の資料'},
    {destinationUrl:'https://other.test/?secret=synthetic#anchor'},
    {destinationUrl:'https://skip.test/',status:'paused'},
  ];
  state.create = () => ({});
  const dialog = await review(page,JSON.stringify(items),'json',true);
  await dialog.getByRole('checkbox',{name:'3行目を登録'}).uncheck();
  await button(dialog,'登録済みの転送先を確認').click();
  await dialog.getByText('1行目・登録済みのため除外').waitFor();
  await dialog.getByText('公開設定 0件・停止中 1件').waitFor();
  assert.deepEqual(scans,[{limit:'200'},{limit:'200',cursor:'200'}]);
  assert.equal(state.calls.length,0);
  assert.equal(await dialog.getByRole('checkbox',{name:'3行目を登録'}).isChecked(),false);
  assert.doesNotMatch(await dialog.innerText(),/secret|synthetic|#section|#anchor/);
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await button(dialog,'2件を公開登録').click();
  await dialog.getByText(/処理が完了しました/).waitFor();
  assert.deepEqual(state.calls.map(call=>call.body),[
    {destinationUrl:items[1].destinationUrl,title:'名前付き'},items[3],
  ]);
  assert.notEqual(state.calls[0].key,state.calls[1].key);
  assert.equal(await dialog.getByText('3行目・選択外').count(),1);
  assert.equal(await dialog.getByText('5行目・入力内で重複').count(),1);
  const copy = button(dialog,'短縮URLをコピー（2件）');
  const output = 'https://s.example.test/abc001\nhttps://s.example.test/abc002';
  await page.evaluate(()=>{window.refuseCopy=true;});
  await copy.click();
  const manual = dialog.getByRole('textbox',{name:'作成済みの短縮URL'});
  assert.equal(await manual.inputValue(),output);
  assert.ok(await manual.evaluate(el=>el.readOnly));
  assert.ok(await manual.evaluate(el=>el.selectionStart===0 && el.selectionEnd===el.value.length));
  assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.evaluate(()=>{window.refuseCopy=false;});
  await copy.click();
  await dialog.getByText(/入力順に短縮URLをコピー/).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.importCopies),[output]);
  assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
});

test('cancel or lose a recheck without publishing or silently reselecting a known match',async t=>{
  const {page,state} = await workspace(t,320);
  const dialog = await review(page,row(202).destinationUrl+'\nhttps://new.test/');
  await button(dialog,'登録済みの転送先を確認').click();
  await dialog.getByText('1行目・登録済みのため除外').waitFor();
  state.hold = Promise.withResolvers();
  await button(dialog,'登録済みの転送先を再確認').click();
  await dialog.getByText(/転送先を確認中… 200件/).waitFor();
  const register = dialog.getByRole('button',{name:/件を公開登録/});
  assert.ok(await register.isDisabled());
  await button(dialog,'確認を中止').click();
  state.hold.resolve();
  state.hold = null;
  assert.ok(await register.isDisabled());
  await button(dialog,'閉じる').click();
  await startImport(page);
  assert.ok(await register.isDisabled());
  state.failure=503;
  await button(dialog,'登録済みの転送先を再確認').click();
  await dialog.getByText(/照合は完了していません/).waitFor();
  assert.ok(await register.isDisabled());
  await button(dialog,'照合なしに戻る').click();
  assert.equal(await dialog.getByRole('checkbox',{name:'1行目を登録'}).isChecked(),false);
  await button(dialog,'1件を公開登録').waitFor();
  state.failure=0;
  await button(dialog,'登録済みの転送先を確認').click();
  await dialog.getByText('1行目・登録済みのため除外').waitFor();
  await button(dialog,'入力に戻る').click();
  await button(dialog,'登録内容を確認').click();
  assert.ok(await register.isDisabled());
  assert.equal(await dialog.getByRole('checkbox',{name:'1行目を登録'}).isChecked(),false);
  state.failure=403;
  await button(dialog,'登録済みの転送先を再確認').click();
  await dialog.waitFor({state:'hidden'});
  await page.getByText(/リンクを閲覧する権限がありません/).waitFor();
  assert.deepEqual(state.calls,[]);
});

for (const action of ['この1件の後で中断','閉じる','Escape','Back']) test('stop after one pending write and resume only unsent rows via '+action,async t=>{
  const {page,state} = await workspace(t,320);
  if (action==='Back') {
    const input=page.getByRole('searchbox');
    await input.fill('資料');
    await input.press('Enter');
    await page.waitForURL(url=>url.searchParams.get('q')==='資料');
    await page.getByRole('listitem').first().waitFor();
  }
  const dialog = await review(page,'https://one.test/\nhttps://two.test/\nhttps://three.test/');
  const sent = page.waitForRequest(request => request.method()==='POST');
  state.hold = Promise.withResolvers();
  state.create = async n => {
    if (n===1) {
      await state.hold.promise;
    }
    return {};
  };
  await button(dialog,'3件を公開登録').click();
  await sent;
  if (action==='Escape') await page.keyboard.press('Escape');
  else if (action==='Back') await page.goBack();
  else await button(dialog,action).click();
  await dialog.getByText(/現在の行を確認して中断/).waitFor();
  assert.deepEqual(await page.evaluate(()=>({...sessionStorage})),{'shoug-link-review-import':'1'});
  state.hold.resolve();
  await dialog.getByText(/未送信の行から再開/).waitFor();
  assert.equal(state.calls.length,1);
  assert.equal(await page.evaluate(()=>sessionStorage.length),0);
  const confirmation = page.waitForEvent('dialog');
  const discard = button(dialog,'未送信の2件を破棄').click();
  const question = await confirmation;
  const prompt = question.message();
  await question.dismiss();
  await discard;
  assert.match(prompt,/未送信の2件/);
  await button(dialog,'閉じる').click();
  if (action==='Back') assert.equal(await page.getByRole('searchbox').inputValue(),'');
  await startImport(page);
  await button(dialog,'未送信の2件を登録').click();
  await dialog.getByText(/処理が完了しました/).waitFor();
  assert.deepEqual(state.calls.map(call=>call.body.destinationUrl),['https://one.test/','https://two.test/','https://three.test/']);
  assert.equal(new Set(state.calls.map(call=>call.key)).size,3);
});

test('a repeated reservation blocks later writes and a later rejection cannot replace the ambiguous operation',async t=>{
  const {page,state} = await workspace(t,1280);
  const items = ['one','two','three'].map(name=>({destinationUrl:'https://'+name+'.test/',title:'資料 '+name}));
  state.create = n => [{n:1},{n:1},{status:422},{n:2},{n:3}][n-1];
  const dialog = await review(page,JSON.stringify(items),'json',true);
  await button(dialog,'3件を公開登録').click();
  await dialog.getByText('2行目・要再試行').waitFor();
  assert.equal(state.calls.length,2);
  assert.equal(await dialog.getByText('https://s.example.test/abc001',{exact:true}).count(),1);
  await button(dialog,'短縮URLをコピー（1件）').click();
  assert.deepEqual(await page.evaluate(()=>window.importCopies),['https://s.example.test/abc001']);
  await button(dialog,'残りを再試行').click();
  await button(dialog,'残りを再試行').waitFor();
  assert.deepEqual(state.calls[2],state.calls[1]);
  assert.deepEqual(await page.evaluate(()=>({...sessionStorage})),{'shoug-link-review-import':'1'});
  await button(dialog,'閉じる').click();
  await startImport(page);
  await button(dialog,'残りを再試行').click();
  await dialog.getByText(/処理が完了しました/).waitFor();
  assert.deepEqual(state.calls[3],state.calls[1]);
  assert.deepEqual(state.calls.map(call=>call.body),[items[0],items[1],items[1],items[1],items[2]]);
  assert.equal(new Set(state.calls.map(call=>call.key)).size,3);
  assert.equal(await page.evaluate(()=>sessionStorage.length),0);
});

for (const diff of [-1000,23*3600*1000]) test('expired import stays expired after clock correction from '+diff,async t=>{
  const {page,state} = await workspace(t,320);
  const dialog = await review(page,'https://one.test/\nhttps://two.test/');
  state.create = () => ({status:503});
  const now = Date.parse('2026-12-29T00:00:00Z');
  await page.clock.setFixedTime(new Date(now));
  await button(dialog,'2件を公開登録').click();
  await dialog.getByText('1行目・要再試行').waitFor();
  await button(dialog,'閉じる').click();
  await startImport(page);
  await page.clock.setFixedTime(new Date(now+diff));
  await button(dialog,'残りを再試行').click();
  await dialog.getByText(/再試行期限を過ぎました/).waitFor();
  await button(dialog,'閉じる').click();
  await page.clock.setFixedTime(new Date(now+22*3600*1000));
  await startImport(page);
  await dialog.getByText(/再試行期限を過ぎました/).waitFor();
  assert.equal(await button(dialog,'残りを再試行').count(),0);
  assert.equal(state.calls.length,1);
  assert.deepEqual(await page.evaluate(()=>({...sessionStorage})),{'shoug-link-review-import':'1'});
});

test('a 20-row export can be reviewed down to its last item and clearly warns about new, unprotected links', async t => {
  const {page,state} = await workspace(t,320);
  await page.setViewportSize({width:320,height:568});
  const items = Array.from({length:20},(_,i) => ({
    title:'資料 '+i,destinationUrl:'https://example.test/'+i+'?q=hidden#safe',shortUrl:'https://s.example.test/a'+i,status:'active',
  }));
  const dialog = await review(page,JSON.stringify({scope:'matching',schemaVersion:1,items}),'json',true);
  const section = dialog.getByRole('region',{name:'公開する転送先'});
  const register = button(dialog,'保護なしで20件を公開登録');
  await register.waitFor();
  const box = await section.boundingBox();
  assert.ok(box.y+box.height <= (await register.boundingBox()).y);
  await dialog.getByRole('checkbox',{name:'20行目を登録',exact:true}).uncheck();
  await button(dialog,'保護なしで19件を公開登録').waitFor();
  assert.doesNotMatch(await dialog.innerText(),/hidden|s\.example\.test/);
  await button(dialog,'入力に戻る').click();
  assert.equal(JSON.parse(await dialog.getByLabel('登録するURL').inputValue()).items.length,20);
  await button(dialog,'登録内容を確認').click();
  await button(dialog,'保護なしで19件を公開登録').waitFor();
  assert.equal(await dialog.getByRole('checkbox',{name:'20行目を登録',exact:true}).isChecked(),false);
  await button(dialog,'入力に戻る').click();
  await dialog.getByLabel('登録するURL').fill(JSON.stringify(['https://other.test/']));
  await button(dialog,'登録内容を確認').click();
  await button(dialog,'1件を公開登録').waitFor();
  assert.deepEqual(state.calls,[]);
});

test('a failed file replacement cannot enqueue the previous text until the owner edits or loads a valid file', async t=>{
  const {page,state} = await workspace(t,320);
  const dialog = await startImport(page);
  await dialog.getByLabel('登録するURL').fill('https://old.test/');
  const file = dialog.getByLabel(/ファイルを開く/);
  const confirm = button(dialog,'登録内容を確認');
  for (const buffer of [Buffer.from([255,254,0]),Buffer.alloc(328001),Buffer.from('x'.repeat(82001))]) {
    await file.setInputFiles({name:'replacement.csv',mimeType:'text/plain',buffer});
    await dialog.getByText(/別のファイルを選ぶか/).waitFor();
    assert.ok(await confirm.isDisabled());
    assert.equal(await dialog.getByLabel('登録するURL').inputValue(),'https://old.test/');
    await dialog.getByLabel('入力形式').selectOption('csv');
    assert.ok(await confirm.isDisabled());
    await dialog.getByLabel('入力形式').selectOption('text');
    await dialog.getByLabel('登録するURL').fill('https://changed.test/');
    assert.ok(await confirm.isEnabled());
    await dialog.getByLabel('登録するURL').fill('https://old.test/');
  }
  await file.setInputFiles({name:'valid.txt',mimeType:'text/plain',buffer:Buffer.from('https://new.test/')});
  await confirm.click();
  await dialog.getByText('https://new.test/',{exact:true}).waitFor();
  assert.doesNotMatch(await dialog.innerText(),/old\.test/);
  assert.deepEqual(state.calls,[]);
});
