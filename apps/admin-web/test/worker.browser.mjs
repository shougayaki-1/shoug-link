import { button, pane, openLink, closeLink, openTool, rowCommand, toggleFavorite, startImport, manage as openManagement } from './ui.mjs';
import { exerciseAliases } from './alias-flow.mjs';
import { exerciseCreateOptions } from './create-options-flow.mjs';
import { ruleFlow } from './rule-flow.mjs';
import { searchFlow } from './search-flow.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { build } from 'vite';
import { setup, config, getKey, signed } from '../../admin-worker/test/fixture.mjs';
import { analyticsFixture, date } from '../../admin-worker/test/analytics-fixture.mjs';
import { createDirectWorker } from '../../admin-worker/dist/direct-assets.js';
import { readWebAssets } from '../../admin-worker/scripts/embed-web.mjs';
import redirect from '../../redirect-worker/dist/index.js';

test('isolated web build → signed session → SQLite → public redirect', async t => {
  const root = fileURLToPath(new URL('../',import.meta.url));
  const outDir = await mkdtemp(join(tmpdir(), 'shoug-web-browser-'));
  t.after(() => rm(outDir, {recursive:true, force:true}));
  await build({root, logLevel:'error', build:{outDir, emptyOutDir:false},
    define:{'import.meta.env.VITE_STRICT_LIMITS_ENABLED':'"true"',
      'import.meta.env.VITE_ANALYTICS_ENABLED':'"true"','import.meta.env.VITE_HEALTH_ENABLED':'"true"',
      'import.meta.env.VITE_WEBHOOKS_ENABLED':'"true"',
      'import.meta.env.VITE_REDIRECT_RULES_ENABLED':'"true"','import.meta.env.VITE_WEB_API_ENABLED':'"true"'}});
  const app = createDirectWorker(readWebAssets(outDir));
  // Keep the production key resolver and its cache. Only the synthetic issuer
  // can supply keys, and no Worker-side fetch can reach the network.
  const blockedFetches = [];
  const jwks = t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    if (request.url !== config.issuer+'/cdn-cgi/access/certs' || request.method !== 'GET') {
      blockedFetches.push(request.method);
      throw new Error('Unexpected Worker fetch');
    }
    return Response.json(getKey.jwks());
  });
  // Use a disposable certificate pinned only in this isolated browser.
  const pem = execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=admin.test','-keyout','-','-out','-'],{stdio:['ignore','pipe','ignore']});
  const publicKey = new X509Certificate(pem).publicKey.export({type:'spki',format:'der'});
  const pin = createHash('sha256').update(publicKey).digest('base64');
  const web = {...config,audience:'b'.repeat(64)};
  const jwt = await signed({audience:web.audience});
  for (const width of [1280,320]) {
    const core = setup(t,{permissions:[
      'links:read','links:create','links:update','links:delete','links:restore','folders:create','tags:create',
      'folders:update','tags:update','folders:delete','tags:delete',
      'analytics:read','health:check','webhooks:manage',
    ]});
    const {binding,db,patch,post} = core;
    const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
    const env = {
      CORE_DB:binding, ADMIN_ORIGIN:web.origin, ACCESS_ISSUER:web.issuer,
      ACCESS_OWNER_SUBJECT:web.ownerSubject, ACCESS_AUDIENCE:config.audience,
      WEB_API_ENABLED:'true', REDIRECT_RULES_ENABLED:'true', STRICT_LIMITS_ENABLED:'true',
      WEB_ACCESS_AUDIENCE:web.audience, WEB_CSRF_SECRET:secret,
    };
    const ctx = {access:{aud:web.audience}};
    // Drop the first committed creation response body on mobile. Keep the desktop happy path.
    let lostSlug;
    let loseImportResponse=false;
    let losePatchResponse=false;
    let loseRuleResponse=false;
    let loseHistoryResponse=false;
    const statuses = [];
    const documents = [];
    const unexpected = [];
    // Route interception precedes Chromium's Fetch Metadata headers. Use a
    // real loopback TLS listener so no browser security headers are forged.
    const server = createServer({key:pem,cert:pem},async (req,res)=>{
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const headers = {...req.headers,'cf-access-jwt-assertion':jwt};
        // Exercise both representations of a bodyless POST. workerd can pass
        // an empty stream (mobile case) where Node normally passes null.
        const streamEmptyPost = width === 320 && req.method === 'POST';
        const request = new Request(web.origin+req.url,{method:req.method,headers,
          body:chunks.length || streamEmptyPost ? Buffer.concat(chunks) : undefined});
        const response = await app.fetch(request, env, ctx);
        const url = new URL(request.url);
        if (url.pathname.startsWith('/internal/api/')) {
          statuses.push([req.method, url.pathname.slice('/internal/api/'.length), response.status]);
        }
        if (url.pathname === '/') documents.push(response.status);
        if (width===320 && !lostSlug && req.method==='POST' &&
            url.pathname==='/internal/api/links' && response.status===201) {
          lostSlug=db.prepare('SELECT normalized_slug FROM public_urls WHERE is_primary=1').get().normalized_slug;
          res.writeHead(201,{'Content-Type':'application/json'}).end();
          return;
        }
        if (loseImportResponse && req.method==='POST' && url.pathname==='/internal/api/links' && response.status===201) {
          loseImportResponse=false;
          res.writeHead(201,{'Content-Type':'application/json'}).end();
          return;
        }
        if (loseHistoryResponse && url.pathname.endsWith('/versions') && url.search === '?limit=1') {
          loseHistoryResponse=false;
          res.writeHead(503).end();
          return;
        }
        if (loseRuleResponse && req.method==='PUT' && req.url.endsWith('/rules') && response.status===200) {
          loseRuleResponse=false;
          res.writeHead(503).end();
          return;
        }
        if (losePatchResponse && req.method==='PATCH' && response.status===200) {
          losePatchResponse=false;
          res.writeHead(503).end();
          return;
        }
        res.writeHead(response.status,Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch {
        res.writeHead(500).end();
      }
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>server.close());
    const browser = await chromium.launch({args:['--no-proxy-server',
      '--host-resolver-rules=MAP admin.test:443 127.0.0.1:'+server.address().port,
      '--ignore-certificate-errors-spki-list='+pin]});
    t.after(()=>browser.close());
    const context = await browser.newContext({viewport:{width,height:800},serviceWorkers:'block'});
    await context.addCookies([{name:'CF_Authorization',value:jwt,url:web.origin,secure:true,httpOnly:true}]);
    await context.route('**/*',async route=>{
      const url = new URL(route.request().url());
      if (url.origin !== web.origin) {
        unexpected.push(url.origin);
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.exposeFunction('reportCspViolation', directive => unexpected.push('CSP '+directive));
    await page.addInitScript(() => {
      document.addEventListener('securitypolicyviolation', event => window.reportCspViolation(
        [event.effectiveDirective, event.blockedURI.split(':')[0], event.lineNumber, event.columnNumber].join(' ')));
    });
    const home = await page.goto(web.origin);
    assert.equal(home.status(), 200);
    assert.match(home.headers()['content-security-policy'], /script-src 'self'/);
    assert.match(home.headers()['cache-control'], /no-store/);
    assert.deepEqual(await page.evaluate(async () => {
      const icon = new Image();
      icon.src = '/link-192.png';
      await icon.decode();
      return [icon.naturalWidth, icon.naturalHeight];
    }), [192,192]);
    await page.getByText("まだリンクがありません。").waitFor();
    const destination = 'https://destination.test/article?keep=1#part';
    await page.getByRole('textbox',{name:'リンク先URL'}).fill(destination);
    await page.getByRole('button',{name:'短縮する'}).click();
    const row = page.getByRole('listitem').filter({hasText:'short.test/'});
    const read = ['GET','links',200];
    const createAttempt = [['GET','csrf',200],['POST','links',201],read];
    if (width===320) {
      // A lost response must expose the saved row even before a retry.
      await row.waitFor();
      assert.ok(lostSlug);
      assert.ok((await row.innerText()).includes('short.test/'+lostSlug));
      assert.equal(await page.getByRole('textbox',{name:'短縮URL',exact:true}).count(),0);
      assert.deepEqual(statuses,[read,...createAttempt]);
      await page.getByRole('button',{name:'同じ操作を再試行'}).click();
    }
    await page.getByText(/短縮URLを作成しました/).first().waitFor();
    await row.waitFor();
    // Only the permanent desktop navigation reads folders on initial load.
    if (width===320) {
      assert.deepEqual(statuses,[read,...createAttempt,...createAttempt]);
    } else {
      assert.deepEqual(statuses.slice(0,2).sort(),[['GET','folders',200],read]);
      assert.deepEqual(statuses.slice(2),createAttempt);
    }
    const short = await page.getByRole('textbox',{name:'短縮URL',exact:true}).inputValue();
    assert.match(short,/^https:\/\/short\.test\/[a-z0-9]{6}$/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM links').get().n,1);
    if (width===320) {
      assert.equal(short,'https://short.test/'+lostSlug);
      for (const table of ['public_urls','link_versions','outbox_events','idempotency_keys']) {
        assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,1,table);
      }
    }
    // The decoder is a separate lazy chunk. It must pass the same signed
    // Web admission and script CSP as the main module, without a CDN.
    const decoder = page.waitForResponse(r => /\/assets\/jsQR-[\w-]+\.js$/.test(r.url()));
    await page.getByRole('button',{name:'QRコードを表示'}).click();
    const chunk = await decoder;
    assert.equal(chunk.status(),200);
    assert.match(chunk.headers()['cache-control'],/no-store/);
    await page.getByText(/短縮URLとの一致を確認/).waitFor();
    assert.ok(await page.getByRole('button',{name:'PNGで保存'}).isEnabled());
    await button(page.getByRole('dialog',{name:'QRコード'}),'閉じる').click();
    const openCreated = button(page, '詳細を開く');
    await openCreated.click();
    await pane(page).getByText(short, {exact:true}).waitFor();
    assert.equal(await pane(page).getByRole('textbox',{name:'リンク先URL'}).inputValue(),destination);
    await closeLink(page);
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '詳細を開く');
    assert.equal(db.prepare('SELECT count(*) AS n FROM links').get().n,1);
    for (const method of ['GET','HEAD']) {
      const response = await redirect.fetch(new Request(short+'?drop=1',{method}),{CORE_DB:binding});
      assert.equal(response.status,302);
      assert.equal(response.headers.get('Location'),destination);
      assert.equal(response.headers.get('Cache-Control'),'no-store');
      assert.equal(response.body,null);
    }
    const dialog = page.getByRole('dialog');
    const editor = pane(page);
    const edit = () => openLink(page, row);
    const save = () => button(editor, '保存').click();
    const moreFields = () => editor.getByText('説明・タグ・公開期間', {exact:true}).click();
    const filters = () => page.getByRole('button',{ name:/^絞り込み/ }).click();
    const applyFilters = () => button(page.getByRole('dialog',{name:'絞り込み'}),'適用').click();
    await edit();
    await editor.getByRole('textbox',{name:'名前'}).fill('試験用');
    await editor.getByRole('combobox',{name:'公開設定'}).selectOption('paused');
    await save();
    await row.getByText('試験用',{exact:true}).waitFor();
    const creation = page.getByRole('region',{name:'リンクを短縮'});
    await creation.getByText(/停止中のため転送されません/).waitFor();
    for (const method of ['GET','HEAD']) {
      const stopped = await redirect.fetch(new Request(short,{method}),{CORE_DB:binding});
      assert.equal(stopped.status,410);
      assert.equal(stopped.headers.get('Location'),null);
      if (method === 'HEAD') assert.equal(stopped.body,null);
    }
    await openTool(page, row, '履歴');
    await dialog.getByText('変更された項目 2 件').waitFor();
    await dialog.getByText('試験用',{exact:true}).waitFor();
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await dialog.getByRole('button',{name:'閉じる'}).click();
    await closeLink(page);
    await edit();
    const {id} = db.prepare('SELECT id FROM links').get();
    const race = await patch(id,{title:'別の変更'},{'If-Match':'"sl-'+id+'-v2"'});
    assert.equal(race.status,200);
    loseHistoryResponse = width === 320;
    await editor.getByRole('textbox',{name:'名前'}).fill('古い編集');
    await save();
    await editor.getByText(/別の変更があるため/).waitFor();
    if (width === 320) {
      await editor.getByText(/変更履歴を読み込めませんでした/).waitFor();
      await editor.getByRole('button',{name:'再試行'}).click();
    }
    await editor.getByText('保存済みの内容 ・ 第3版').waitFor();
    await editor.getByText('別の変更', {exact:true}).waitFor();
    const draft = editor.getByRole('textbox',{name:'名前'});
    assert.equal(await draft.inputValue(), '古い編集');
    assert.equal(await draft.isEditable(), false);
    assert.equal(await editor.getByRole('button',{name:'保存'}).count(), 0);
    assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await editor.getByRole('button',{name:'一覧を再取得'}).click();
    await row.getByText('別の変更',{exact:true}).waitFor();
    const confirm = async name=>{
      await rowCommand(page, row, name);
      await dialog.getByRole('button',{name,exact:true}).click();
      await row.waitFor({state:'detached'});
    };
    await confirm('ごみ箱に移動');
    await creation.getByText('作成したリンクはごみ箱にあります。').waitFor();
    for (const action of ['URLをコピー','QRコードを表示','詳細を開く']) {
      assert.equal(await button(creation,action).count(),0);
    }
    assert.equal(await creation.getByRole('textbox',{name:'短縮URL',exact:true}).count(),0);
    assert.ok(await button(creation,'別のリンクを作る').isEnabled());
    await button(page.getByRole('navigation',{name:'メイン'}),'ごみ箱').click();
    await confirm('復元');
    await creation.getByText(/停止中のため転送されません/).waitFor();
    assert.equal(await creation.getByRole('textbox',{name:'短縮URL',exact:true}).inputValue(),short);
    assert.ok(await button(creation,'URLをコピー').isEnabled());
    await page.getByText('条件に合うリンクがありません。').waitFor();
    assert.deepEqual({...db.prepare('SELECT status,revision FROM links').get()},{status:'paused',revision:5});
    await page.getByRole('combobox',{name:'状態'}).selectOption('paused');
    const favoriteResponse = page.waitForResponse(r=>r.request().method()==='PATCH');
    await toggleFavorite(page, row);
    assert.equal((await favoriteResponse).status(),200);
    await page.getByText('お気に入りに追加しました。').waitFor();
    assert.equal(db.prepare('SELECT is_favorite FROM links WHERE id=?').get(id).is_favorite,1);
    await filters();
    await page.getByRole('checkbox',{name:'お気に入りのみ'}).check();
    await applyFilters();
    await page.waitForURL(url => url.searchParams.get('favorite') === 'true');
    await page.reload();
    await row.waitFor();
    assert.equal(await button(page.getByRole('navigation',{name:'メイン'}),'お気に入り').getAttribute('aria-current'),'page');
    await filters();
    assert.ok(await page.getByRole('checkbox',{name:'お気に入りのみ'}).isChecked());
    await button(dialog,'キャンセル').click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await openTool(page, row, '履歴');
    await dialog.getByRole('heading',{name:'お気に入り'}).waitFor();
    await dialog.getByText('登録済み',{exact:true}).waitFor();
    await dialog.getByRole('button',{name:'閉じる'}).click();
    assert.equal(await editor.getByRole('button',{name:'お気に入りから解除'}).getAttribute('aria-pressed'),'true');
    await button(editor,'お気に入りから解除').click();
    await editor.waitFor({state:'hidden'});
    await page.getByText('条件に合うリンクがありません。').waitFor();
    assert.deepEqual({...db.prepare('SELECT is_favorite,revision FROM links').get()},{is_favorite:0,revision:7});
    await filters();
    await page.getByRole('checkbox',{name:'お気に入りのみ'}).uncheck();
    await applyFilters();
    await openTool(page, row, '履歴');
    await dialog.getByRole('combobox',{name:'比較元'}).selectOption('1');
    await dialog.getByRole('button',{name:'第1版に戻す'}).click();
    const versionResponse = page.waitForResponse(r=>r.url().endsWith('/versions/1/restore'));
    await dialog.getByRole('button',{name:'過去の版に戻す'}).click();
    assert.equal((await versionResponse).status(),200);
    await dialog.waitFor({state:'hidden'});
    await row.waitFor({state:'detached'});
    assert.equal((await redirect.fetch(new Request(short),{CORE_DB:binding})).status,302);
    await page.getByRole('combobox',{name:'状態'}).selectOption('active');
    await openTool(page, row, '複製');
    await dialog.getByRole('button',{name:'複製',exact:true}).click();
    await dialog.getByText(/新しい短縮URL　https:/).waitFor();
    await dialog.getByRole('button',{name:'閉じる'}).click();
    await page.getByRole('listitem').filter({hasText:'short.test/'}).nth(1).waitFor();
    assert.equal(db.prepare('SELECT count(*) n FROM public_urls').get().n,2);
    const original=page.getByRole('listitem').filter({hasText:short.slice('https://'.length)});
    await openLink(page, original);
    await moreFields();
    await editor.getByLabel('開始日時').fill('2099-01-01T09:00');
    await editor.getByLabel('終了日時').fill('2099-01-01T08:00');
    await save();
    await editor.getByText('終了日時は開始日時より後にしてください。').waitFor();
    await editor.getByLabel('終了日時').fill('2099-01-02T09:00');
    const periodResponse=page.waitForResponse(r=>r.request().method()==='PATCH');
    await save();
    assert.equal((await periodResponse).status(),200);
    await editor.waitFor({state:'hidden'});
    assert.equal(db.prepare('SELECT starts_at FROM links WHERE id=?').get(id).starts_at,Date.parse('2099-01-01T00:00:00Z'));
    assert.equal((await redirect.fetch(new Request(short),{CORE_DB:binding})).status,410);
    await original.getByText('公開予定',{exact:true}).waitFor();
    await openLink(page, original);
    await moreFields();
    await editor.getByLabel('開始日時').fill('');
    await editor.getByLabel('終了日時').fill('2020-01-01T09:00');
    await save();
    await original.getByText('期間終了',{exact:true}).waitFor();
    assert.equal((await redirect.fetch(new Request(short),{CORE_DB:binding})).status,410);
    const preserved=width===320?'':'  行1\r\n行2  ';
    const {revision}=db.prepare('SELECT revision FROM links WHERE id=?').get(id);
    const metadata=await patch(id,{description:preserved},{'If-Match':'"sl-'+id+'-v'+revision+'"','Idempotency-Key':'metadata'});
    assert.equal(metadata.status,200);
    await page.reload();
    await original.getByText('期間終了',{exact:true}).waitFor();
    const parent='00000000-0000-7000-8000-000000000010';
    const folder='00000000-0000-7000-8000-000000000011';
    db.prepare("INSERT INTO folders VALUES (?,NULL,'業務','業務',0,0,0)").run(parent);
    db.prepare("INSERT INTO folders VALUES (?,?,'資料','資料',0,0,0)").run(folder,parent);
    for (const name of ['共有','確認済み']) {
      const tag=crypto.randomUUID().replace(/^(........-....-)4/,'$17');
      db.prepare('INSERT INTO tags VALUES (?,?,?,NULL,0)').run(tag,name,name);
    }
    const openClassification=async()=>{
      await openLink(page, original);
      await moreFields();
    };
    const picker=editor.getByRole('combobox',{name:'フォルダ'});
    if (width===320) await page.route('**/tags?limit=200',r=>r.fulfill({status:503}),{times:1});
    await openClassification();
    if (width===320) {
      await editor.getByText(/分類を取得できませんでした/).waitFor();
      await editor.getByRole('button',{name:'再試行'}).click();
    }
    await picker.selectOption({label:'業務 / 資料'});
    for (const name of ['共有','確認済み']) await editor.getByRole('checkbox',{name}).check();
    assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth));
    const assignment=page.waitForResponse(r=>r.request().method()==='PATCH');
    await save();
    const receipt=await assignment;
    assert.equal(receipt.status(),200);
    assert.deepEqual(Object.keys(receipt.request().postDataJSON()).sort(),['folderId','tagIds']);
    assert.equal(db.prepare('SELECT description FROM links WHERE id=?').get(id).description,preserved);
    await editor.waitFor({state:'hidden'});
    assert.equal(db.prepare('SELECT folder_id FROM links WHERE id=?').get(id).folder_id,folder);
    assert.equal(db.prepare('SELECT count(*) n FROM link_tags WHERE link_id=?').get(id).n,2);
    await openClassification();
    assert.equal(await picker.inputValue(),folder);
    for (const name of ['共有','確認済み']) assert.ok(await editor.getByRole('checkbox',{name}).isChecked());
    await closeLink(page);
    await openTool(page, original, '履歴');
    await dialog.getByText('業務 / 資料',{exact:true}).waitFor();
    await dialog.getByText(/共有、確認済み|確認済み、共有/).waitFor();
    await dialog.getByRole('button',{name:'閉じる'}).click();
    await closeLink(page);
    await filters();
    const choice=page.getByRole('combobox',{name:'フォルダ',exact:true});
    await choice.selectOption({label:'業務 / 資料'});
    for (const name of ['共有','確認済み']) await page.getByRole('checkbox',{name}).check();
    await applyFilters();
    await page.waitForURL(url=>url.searchParams.get('folderId')===folder);
    await page.reload();
    await original.waitFor();
    assert.equal(await page.getByRole('listitem').filter({hasText:'short.test/'}).count(),1);
    await filters();
    assert.equal(await choice.inputValue(),folder);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await button(page, '分類を解除').click();
    await applyFilters();
    const sort=page.getByRole('combobox',{name:'並び順',exact:true});
    const term=page.getByRole('searchbox',{name:'リンクを検索'});
    await term.fill(width===320?'確認済み':'行2');
    await sort.selectOption('updated');
    await page.waitForURL(url=>url.searchParams.get('sort')==='updated' && url.searchParams.has('q'));
    await original.waitFor();
    assert.equal(await row.count(), 1);
    assert.equal(await sort.inputValue(), 'updated');
    await page.reload();
    await original.waitFor();
    assert.equal(await sort.inputValue(),'updated');
    assert.equal(await term.inputValue(),width===320?'確認済み':'行2');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await term.fill('');
    await sort.selectOption('oldest');
    await row.nth(1).waitFor();
    assert.equal(await row.count(), 2);
    assert.equal(await sort.inputValue(), 'oldest');
    await page.getByRole('listitem').first().getByText(short.slice('https://'.length),{exact:true}).waitFor();
    await sort.selectOption('newest');
    await page.waitForURL(url=>!url.searchParams.has('sort')&&!url.searchParams.has('q'));
    await page.getByRole('listitem').filter({hasText:'short.test/'}).nth(1).waitFor();
    const selectAll=async()=>{
      await button(page,'複数選択').click();
      await page.getByRole('checkbox',{name:'このページをすべて選択'}).check();
    };
    await selectAll();
    await page.getByText('2件を選択',{exact:true}).waitFor();
    await button(page,'エクスポート').click();
    await page.getByText('選択したリンクを保存（2件）').waitFor();
    await button(dialog,'閉じる').click();
    await original.getByRole('checkbox').uncheck();
    await page.getByText('1件を選択',{exact:true}).waitFor();
    await button(page,'エクスポート').click();
    await page.getByText('選択したリンクを保存（1件）').waitFor();
    const download=page.waitForEvent('download');
    await page.getByRole('button',{name:'JSONを保存'}).click();
    const file=await download;
    const content=JSON.parse(await readFile(await file.path(),'utf8'));
    assert.equal(content.scope,'selection');
    assert.equal(content.items.length,1);
    assert.notEqual(content.items[0].shortUrl,short);
    await button(dialog,'閉じる').click();
    await button(page,'選択解除').click();
    await button(page,'エクスポート').click();
    await page.getByText('現在のページを保存（2件）').waitFor();
    await button(dialog,'閉じる').click();
    await selectAll();
    const batch=()=>button(page,'一括操作').click();
    const classify=async()=>{
      await batch();
      await page.getByRole('button',{name:/選択したリンクを分類/}).click();
    };
    const refresh=()=>dialog.getByRole('button',{name:'一覧を再取得'}).click();
    const apply=()=>dialog.getByRole('button',{name:'分類を適用'}).click();
    const operation=dialog.getByRole('combobox',{name:'操作'});
    const selectedTag=dialog.getByRole('combobox',{name:'対象タグ'});
    const currentRevision=()=>db.prepare('SELECT revision FROM links WHERE id=?').get(id).revision;
    const priorAssignment=currentRevision();
    const tagCount=()=>db.prepare('SELECT count(*) n FROM link_tags').get().n;
    await classify();
    await selectedTag.selectOption({label:'共有'});
    await dialog.getByText('変更対象 1 / 2 件').waitFor();
    await dialog.getByText(/変更不要/).waitFor();
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    losePatchResponse=true;
    await apply();
    await dialog.getByText(/結果未確認/).waitFor();
    assert.equal(tagCount(),3);
    assert.ok(await operation.isDisabled());
    const otherRevision=()=>db.prepare('SELECT revision FROM links WHERE id<>?').get(id).revision;
    const recorded=otherRevision();
    await dialog.getByRole('button',{name:'未確認・未実行分を再試行'}).click();
    await dialog.getByText('分類済み 1 / 1 件').waitFor();
    assert.equal(currentRevision(),priorAssignment);
    assert.equal(otherRevision(),recorded);
    await refresh();
    await selectAll();
    await classify();
    await operation.selectOption('remove');
    await selectedTag.selectOption({label:'共有'});
    await apply();
    await dialog.getByText('分類済み 2 / 2 件').waitFor();
    assert.equal(tagCount(),1);
    assert.equal(db.prepare('SELECT name FROM tags t JOIN link_tags lt ON t.id=lt.tag_id WHERE link_id=?').get(id).name,'確認済み');
    await refresh();
    await selectAll();
    await classify();
    await operation.selectOption('move');
    await dialog.getByRole('combobox',{name:'移動先'}).selectOption({label:'業務'});
    await apply();
    await dialog.getByText('分類済み 2 / 2 件').waitFor();
    assert.equal(db.prepare('SELECT count(*) n FROM links WHERE folder_id=?').get(parent).n,2);
    assert.equal(tagCount(),1);
    await refresh();
    await selectAll();
    await batch();
    await page.getByRole('button',{name:/選択した公開設定のリンクを停止/}).click();
    const current=db.prepare('SELECT revision FROM links WHERE id=?').get(id);
    const concurrent=await patch(id,{title:'並行編集'},{'If-Match':'"sl-'+id+'-v'+current.revision+'"','Idempotency-Key':'bulk-race'});
    assert.equal(concurrent.status,200);
    losePatchResponse=true;
    await dialog.getByRole('button',{name:'停止する'}).click();
    await dialog.getByText(/結果未確認/).waitFor();
    const firstRevision=db.prepare('SELECT revision FROM links WHERE id<>?').get(id).revision;
    await dialog.getByRole('button',{name:'未確認・未実行分を再試行'}).click();
    await dialog.getByText(/変更あり・再取得が必要/).waitFor();
    await dialog.getByText('停止済み 1 / 2 件').waitFor();
    await dialog.getByRole('button',{name:'一覧を再取得'}).click();
    assert.equal(db.prepare('SELECT status FROM links WHERE id=?').get(id).status,'active');
    assert.equal(db.prepare('SELECT status FROM links WHERE id<>?').get(id).status,'paused');
    assert.equal(db.prepare('SELECT revision FROM links WHERE id<>?').get(id).revision,firstRevision);
    // Change only expiry across a paused and a published link. The first
    // response is lost after commit. Replaying it must not add a revision.
    const statusFilter = page.getByRole('combobox',{name:'状態'});
    assert.equal(await statusFilter.inputValue(),'active');
    await original.waitFor();
    assert.equal(await row.count(),1);
    await statusFilter.selectOption('');
    await row.nth(1).waitFor();
    const expiry = async () => {
      await selectAll();
      await batch();
      await button(dialog,'公開期限を変更（2件）').click();
    };
    const beforeExpiry = [currentRevision(), otherRevision()];
    await expiry();
    const commitEnd = button(dialog,'期限を変更する');
    assert.ok(await commitEnd.isDisabled());
    const ends = dialog.getByLabel('終了日時（日本時間）');
    await ends.fill('2099-01-02T00:30');
    await dialog.getByText('変更対象 2 / 2 件').waitFor();
    assert.equal(await dialog.getByText(/→ 2099-01-02 00:30/).count(),2);
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
    losePatchResponse = true;
    await commitEnd.click();
    await dialog.getByText(/結果未確認/).waitFor();
    assert.ok(await ends.isDisabled());
    assert.equal(db.prepare('SELECT count(*) n FROM links WHERE expires_at=?').get(Date.parse('2099-01-01T15:30:00Z')).n,1);
    await button(dialog,'未確認・未実行分を再試行').click();
    await dialog.getByText('期限変更済み 2 / 2 件').waitFor();
    assert.deepEqual([currentRevision(), otherRevision()], beforeExpiry.map(r => r + 1));
    assert.equal(db.prepare('SELECT count(*) n FROM links WHERE expires_at=?').get(Date.parse('2099-01-01T15:30:00Z')).n,2);
    assert.equal(db.prepare("SELECT count(*) n FROM links WHERE status='paused'").get().n,1);
    await refresh();
    await selectAll();
    await batch();
    await button(dialog,'停止中のリンクを再開（1件）').click();
    await dialog.getByText(/2099-01-02 00:30/).waitFor();
    await button(dialog,'再開する').click();
    await dialog.getByText('再開済み 1 / 1 件').waitFor();
    assert.deepEqual([currentRevision(), otherRevision()], [beforeExpiry[0]+1, beforeExpiry[1]+2]);
    assert.equal(db.prepare("SELECT count(*) n FROM links WHERE status='active' AND expires_at IS NOT NULL").get().n,2);
    await refresh();
    await expiry();
    await dialog.getByLabel('終了日時の扱い').selectOption('clearExpiry');
    await button(dialog,'期限を解除する').click();
    await dialog.getByText('期限変更済み 2 / 2 件').waitFor();
    assert.equal(db.prepare("SELECT count(*) n FROM links WHERE status='active' AND expires_at IS NULL").get().n,2);
    assert.equal(tagCount(),1);
    await refresh();
    await startImport(page);
    await page.getByLabel('登録するURL').fill('https://one.test\nhttps://ONE.test/\ninvalid\nhttps://two.test/');
    await page.getByText('登録内容を確認',{exact:true}).click();
    await page.getByText(/2行目・入力内で重複/).waitFor();
    await page.getByText(/3行目・無効/).waitFor();
    const count=()=>db.prepare('SELECT count(*) n FROM links').get().n;
    const prior=count();
    await page.getByRole('button',{name:'2件を公開登録'}).click();
    await page.getByText(/処理が完了しました/).waitFor();
    assert.equal(count(),prior+2);
    for (const format of ['csv','json']) {
      await page.getByRole('button',{name:'結果を閉じる'}).click();

      const destination='https://'+format+'.test/item?q=1#part';
      const title='資料 '+format;
      const input=format==='csv'?'destinationUrl,status,title\r\n'+destination+',active,'+title+
        '\r\nhttps://skip.test/,paused,停止\r\nhttps://ONE.test,active,既存':
        JSON.stringify([{destinationUrl:destination,title},{destinationUrl:'https://skip.test/',expiresAt:'2020-01-01T00:00:00.000Z'},
          {destinationUrl:'https://one.test/',title:'既存'}]);
      await page.getByLabel(/ファイルを開く/).setInputFiles({
        name:'synthetic.'+format,mimeType:'text/plain',buffer:Buffer.from(input),
      });
      await page.waitForFunction(()=>document.querySelector('input[type=file]')?.disabled===false);
      assert.equal(await page.getByLabel('入力形式').inputValue(),format);
      await page.getByRole('checkbox',{name:'名前（title）も取り込む'}).check();
      await page.getByText('登録内容を確認',{exact:true}).click();
      await button(page,'登録済みの転送先を確認').click();
      await page.getByText(/照合完了・登録済みの1件を除外/).waitFor();
      await page.getByRole('button',{name:'1件を公開登録'}).click();
      await page.getByText(/処理が完了しました/).waitFor();
      assert.equal(db.prepare('SELECT count(*) n FROM links WHERE destination_url=?').get(destination).n,1);
      assert.equal(db.prepare('SELECT title FROM links WHERE destination_url=?').get(destination).title,title);
      assert.equal(db.prepare('SELECT count(*) n FROM links WHERE destination_url=?').get('https://one.test/').n,1);
    }
    assert.equal(count(),prior+4);
    // The sort persistence check reloaded without classification filters.
    await button(dialog,'閉じる').click();
    await filters();
    await page.getByText('分類を作成',{exact:true}).click();
    await page.getByLabel('分類名').fill('参考文献');
    await page.getByRole('button',{name:'最上位にフォルダを作成'}).click();
    await page.getByText('参考文献を作成しました。').waitFor();
    await choice.selectOption({label:'参考文献'});
    await page.getByText('分類を作成',{exact:true}).click();
    await page.getByLabel('分類名').fill('閲覧用');
    await page.getByRole('button',{name:'タグを作成'}).click();
    await page.getByRole('checkbox',{name:'閲覧用'}).waitFor();
    const manage=async label=>{
      await page.getByText('分類を管理',{exact:true}).click();
      await page.getByRole('combobox',{name:'編集・削除する分類'}).selectOption({label});
      await page.getByRole('button',{name:'分類の設定を開く'}).click();
    };
    await manage('参考文献');
    await dialog.getByLabel('フォルダ名').fill('資料');
    await dialog.getByLabel('親フォルダ').selectOption({label:'業務'});
    const updateCatalog=()=>dialog.getByRole('button',{name:'変更を保存'}).click();
    await updateCatalog();
    await dialog.getByText('同じ名前の分類があります。').waitFor();
    await dialog.getByLabel('フォルダ名').fill('文献');
    losePatchResponse=true;
    await updateCatalog();
    await dialog.getByText(/結果が未確認です/).waitFor();
    assert.ok(await dialog.getByLabel('フォルダ名').isDisabled());
    await dialog.getByRole('button',{name:'同じ操作を再試行'}).click();
    await page.getByText('フォルダを更新しました。').waitFor();
    assert.equal(db.prepare("SELECT count(*) n FROM audit_logs WHERE action='folder.update'").get().n,1);
    await choice.selectOption({label:'業務 / 文献'});
    await manage('業務');
    const parents=dialog.getByLabel('親フォルダ');
    await parents.waitFor();
    assert.equal(await parents.locator('option').count(),1);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    const removeFromCatalog=async()=>{
      await dialog.getByRole('button',{name:'削除を確認'}).click();
      await dialog.getByRole('button',{name:'削除する'}).click();
    };
    await removeFromCatalog();
    await dialog.getByText(/リンクや子フォルダがあるため削除できません/).waitFor();
    await dialog.getByRole('button',{name:'閉じる'}).click();
    await manage('閲覧用');
    await dialog.getByLabel('タグ名').fill('調査中');
    await dialog.getByLabel('タグの色').fill('#196ea2');
    await updateCatalog();
    await page.getByText('タグを更新しました。').waitFor();
    assert.equal(db.prepare("SELECT color FROM tags WHERE name='調査中'").get().color,'#196EA2');
    await manage('調査中');
    await removeFromCatalog();
    await page.getByText('タグを削除しました。').waitFor();
    await choice.waitFor();
    assert.equal(await page.getByRole('checkbox',{name:'調査中'}).count(),0);
    await button(dialog,'キャンセル').click();
    await button(page,'複数選択').click();
    await original.getByRole('checkbox').check();
    const trash=page.getByRole('button',{name:/選択したリンクをごみ箱に移動/});
    await batch();
    await trash.click();
    await dialog.getByRole('button',{name:'キャンセル'}).click();
    assert.equal(db.prepare('SELECT status FROM links WHERE id=?').get(id).status,'active');
    await batch();
    await trash.click();
    await dialog.getByRole('button',{name:'ごみ箱に移動する'}).click();
    await dialog.getByText('ごみ箱に移動済み 1 / 1 件').waitFor();
    await refresh();
    await original.waitFor({state:'detached'});
    assert.equal(db.prepare('SELECT status FROM links WHERE id=?').get(id).status,'deleted');
    assert.equal(db.prepare('SELECT count(*) n FROM public_urls WHERE link_id=?').get(id).n,1);
    await exerciseCreateOptions({page,db,origin:web.origin,width});
    await exerciseAliases({page,db,patch,binding,width,loseReply:()=>{losePatchResponse=true;}});
    await ruleFlow({page,web,post,db,binding,patch,loseSave:()=>{loseRuleResponse=true;}});
    // Use the signed document and asset entry for every optional page,
    // including a deep link and a hard reload. No SPA fallback in the test.
    const {store,one}=await analyticsFixture(t,core);
    env.ANALYTICS_API_ENABLED='true';
    env.ANALYTICS_DB=store.db;
    const navigate=name=>name==='リンク管理'?page.getByRole('link',{name,exact:true}).click():openManagement(page,name);
    // The analytics fixture creates a fixed seven-day window on module
    // load. Keep only the browser date in sync even if JST midnight passes
    // during the preceding CRUD scenarios. Worker authentication uses real time.
    await page.clock.setFixedTime(new Date(date(0) + 'T12:00:00+09:00'));
    await navigate('アクセス分析');
    // The live direct-counter report includes today by default. The fixture's
    // seven previous days include seven transfers on the now-excluded oldest day.
    await page.getByText('1 件',{exact:true}).waitFor();
    assert.equal(await page.getByLabel('開始日').inputValue(), date(-6));
    assert.equal(await page.getByLabel('終了日').inputValue(), date(0));
    await page.getByRole('button',{name:'昨日までの7日',exact:true}).click();
    await page.getByRole('button',{name:'分析を更新',exact:true}).click();
    await page.getByText('8 件',{exact:true}).waitFor();
    assert.equal(await page.getByLabel('開始日').inputValue(), date(-7));
    assert.equal(await page.getByLabel('終了日').inputValue(), date(-1));
    await page.getByRole('button',{name:'転送数の上位を表示'}).click();
    await page.getByRole('link',{name:/paper.*6件/}).click();
    assert.equal(new URL(page.url()).pathname,'/links/'+one+'/analytics');
    assert.equal((await page.reload()).status(),200);
    await page.getByText('6 件',{exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await navigate('リンクの状態');
    await page.getByText('リンクの状態は現在確認できません。').waitFor();
    assert.equal((await page.goto(web.origin+'/links/'+one+'/health')).status(),200);
    await page.getByRole('heading',{name:'確認履歴'}).waitFor();
    await page.getByText('リンクの状態は現在確認できません。').waitFor();
    await navigate('Webhook');
    await page.getByText('Webhook の設定は現在利用できません。').waitFor();
    await navigate('リンク管理');
    await page.getByRole('textbox',{name:'リンク先URL'}).waitFor();
    await searchFlow({page,db,origin:web.origin});
    await page.goto(web.origin+'/');
    const imported='https://import.test/lost?private=synthetic';
    await startImport(page);
    await page.getByLabel('登録するURL').fill(imported);
    await page.getByText('登録内容を確認',{exact:true}).click();
    loseImportResponse=true;
    await page.getByRole('button',{name:'1件を公開登録'}).click();
    await page.getByText(/登録を中断しました/).waitFor();
    const importedCount=()=>db.prepare('SELECT count(*) n FROM links WHERE destination_url=?').get(imported).n;
    assert.equal(importedCount(),1);
    await button(dialog, '閉じる').click();
    const importedSlug=db.prepare('SELECT normalized_slug FROM public_urls JOIN links ON links.id=public_urls.link_id WHERE is_primary=1 AND destination_url=?').get(imported).normalized_slug;
    await page.getByRole('listitem').filter({hasText:'short.test/'+importedSlug}).waitFor();
    // A successful single create must not clear the pending import.
    await page.getByRole('textbox',{name:'リンク先URL'}).fill('https://single.test/ok');
    await button(page, '作成オプション').click();
    const options = page.getByRole('dialog', { name: '作成オプション' });
    await options.getByLabel('名前', { exact: true }).fill('年次資料');
    await options.getByLabel('短縮名', { exact: true }).fill('Annual_Report');
    await button(options, '適用').click();
    await page.getByRole('button',{name:'短縮する',exact:true}).click();
    await page.getByText('短縮URLを作成しました').waitFor();
    assert.equal(await page.getByLabel('短縮URL', { exact: true }).inputValue(), 'https://short.test/annual_report');
    assert.equal(db.prepare('SELECT title FROM links WHERE destination_url=?').get('https://single.test/ok').title, '年次資料');
    assert.deepEqual(await page.evaluate(()=>({...sessionStorage})),{'shoug-link-review-import':'1'});
    await page.reload();
    const acknowledge=page.getByRole('button',{name:'一覧を確認しました'});
    await acknowledge.waitFor();
    await button(page,'設定').click();
    assert.equal(await button(page,'インポート').count(),0);
    await page.keyboard.press('Escape');
    await page.getByRole('searchbox',{name:'リンクを検索'}).fill(imported);
    await page.getByRole('searchbox').press('Enter');
    const recovered=page.getByRole('listitem').filter({hasText:'https://import.test/lost'});
    await recovered.waitFor();
    assert.doesNotMatch(await recovered.innerText(),/private=synthetic/);
    await acknowledge.click();
    await startImport(page);
    assert.equal(await page.getByLabel('登録するURL').inputValue(),'');
    assert.equal(await page.evaluate(()=>sessionStorage.length),0);
    assert.equal(importedCount(),1);
    db.exec("DELETE FROM principal_permissions WHERE permission='links:read'");
    const priorDocuments = documents.length;
    // Chromium may show its own error document for a bodyless HTTP denial.
    await page.reload({waitUntil:'commit'}).catch(error => {
      if (!error.message.includes('net::ERR_HTTP_RESPONSE_CODE_FAILURE')) throw error;
    });
    assert.deepEqual(documents.slice(priorDocuments), [403]);
    assert.deepEqual(unexpected,[]);
    await context.close();
  }
  assert.ok(jwks.mock.callCount() > 0);
  assert.deepEqual(blockedFetches, []);
});
