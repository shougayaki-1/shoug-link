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
import { createDirectWorker } from '../../admin-worker/dist/direct-assets.js';
import { readWebAssets } from '../../admin-worker/scripts/embed-web.mjs';
import redirect from '../../redirect-worker/dist/index.js';

test('isolated web build → signed session → SQLite → public redirect', async t => {
  const root = fileURLToPath(new URL('../',import.meta.url));
  const outDir = await mkdtemp(join(tmpdir(), 'shoug-web-browser-'));
  t.after(() => rm(outDir, {recursive:true, force:true}));
  await build({root, logLevel:'error', build:{outDir, emptyOutDir:false},
    define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"'}});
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
    const {binding,db,patch} = setup(t,{permissions:[
      'links:read','links:create','links:update','links:delete','links:restore','folders:create','tags:create',
    ]});
    const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
    const env = {
      CORE_DB:binding, ADMIN_ORIGIN:web.origin, ACCESS_ISSUER:web.issuer,
      ACCESS_OWNER_SUBJECT:web.ownerSubject, ACCESS_AUDIENCE:config.audience,
      WEB_API_ENABLED:'true', WEB_ACCESS_AUDIENCE:web.audience, WEB_CSRF_SECRET:secret,
    };
    const ctx = {access:{aud:web.audience}};
    let losePauseResponse=false;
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
        const request = new Request(web.origin+req.url,{method:req.method,headers,
          body:chunks.length ? Buffer.concat(chunks) : undefined});
        const response = await app.fetch(request, env, ctx);
        const url = new URL(request.url);
        if (url.pathname.startsWith('/internal/api/')) statuses.push(response.status);
        if (url.pathname === '/') documents.push(response.status);
        if (loseHistoryResponse && url.pathname.endsWith('/versions') && url.search === '?limit=1') {
          loseHistoryResponse=false;
          res.writeHead(503).end();
          return;
        }
        if (losePauseResponse && req.method==='PATCH' && response.status===200) {
          losePauseResponse=false;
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
    await page.getByText(/短縮URLを作成しました|確認できません|ログインが必要/).first().waitFor();
    const row = page.getByRole('listitem').filter({hasText:'short.test/'});
    await row.waitFor();
    assert.deepEqual(statuses,[200,200,201,200]);
    const short = await page.getByRole('textbox',{name:'短縮URL',exact:true}).inputValue();
    assert.match(short,/^https:\/\/short\.test\/[a-z0-9]{6}$/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM links').get().n,1);
    for (const method of ['GET','HEAD']) {
      const response = await redirect.fetch(new Request(short+'?drop=1',{method}),{CORE_DB:binding});
      assert.equal(response.status,302);
      assert.equal(response.headers.get('Location'),destination);
      assert.equal(response.headers.get('Cache-Control'),'no-store');
      assert.equal(response.body,null);
    }
    const dialog = page.getByRole('dialog');
    const edit = () => row.getByRole('button',{name:'編集',exact:true}).click();
    const save = () => dialog.getByRole('button',{name:'保存'}).click();
    await edit();
    await dialog.getByRole('textbox',{name:'タイトル'}).fill('試験用');
    await dialog.locator('select').selectOption('paused');
    await save();
    await row.getByText('試験用',{exact:true}).waitFor();
    for (const method of ['GET','HEAD']) {
      const stopped = await redirect.fetch(new Request(short,{method}),{CORE_DB:binding});
      assert.equal(stopped.status,410);
      assert.equal(stopped.headers.get('Location'),null);
      if (method === 'HEAD') assert.equal(stopped.body,null);
    }
    await row.getByRole('button',{name:'履歴'}).click();
    await dialog.getByText('変更された項目 2 件').waitFor();
    await dialog.getByText('試験用',{exact:true}).waitFor();
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await dialog.getByRole('button',{name:'閉じる'}).click();
    await edit();
    const {id} = db.prepare('SELECT id FROM links').get();
    const race = await patch(id,{title:'別の変更'},{'If-Match':'"sl-'+id+'-v2"'});
    assert.equal(race.status,200);
    loseHistoryResponse = width === 320;
    await dialog.getByRole('textbox',{name:'タイトル'}).fill('古い編集');
    await save();
    await dialog.getByText(/別の変更があるため/).waitFor();
    if (width === 320) {
      await dialog.getByText(/変更履歴を読み込めませんでした/).waitFor();
      await dialog.getByRole('button',{name:'再試行'}).click();
    }
    await dialog.getByText('保存済みの内容 ・ 第3版').waitFor();
    await dialog.getByText('別の変更', {exact:true}).waitFor();
    const draft = dialog.getByRole('textbox',{name:'タイトル'});
    assert.equal(await draft.inputValue(), '古い編集');
    assert.equal(await draft.isEditable(), false);
    assert.equal(await dialog.getByRole('button',{name:'保存'}).count(), 0);
    assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await dialog.getByRole('button',{name:'一覧を再取得'}).click();
    await row.getByText('別の変更',{exact:true}).waitFor();
    const confirm = async name=>{
      await row.getByRole('button',{name,exact:true}).click();
      await dialog.getByRole('button',{name,exact:true}).click();
      await row.waitFor({state:'detached'});
    };
    await confirm('ゴミ箱に移動');
    await page.getByRole('combobox',{name:'状態'}).selectOption('deleted');
    await page.getByRole('button',{name:'検索',exact:true}).click();
    await confirm('復元');
    await page.getByText('条件に合うリンクがありません。').waitFor();
    assert.deepEqual({...db.prepare('SELECT status,revision FROM links').get()},{status:'paused',revision:5});
    const search = () => page.getByRole('button',{name:'検索',exact:true}).click();
    await page.getByRole('combobox',{name:'状態'}).selectOption('paused');
    await search();
    await edit();
    await dialog.getByRole('checkbox',{name:'お気に入り'}).check();
    const favoriteResponse = page.waitForResponse(r=>r.request().method()==='PATCH');
    await save();
    assert.equal((await favoriteResponse).status(),200);
    await dialog.waitFor({state:'hidden'});
    await row.getByRole('img',{name:'お気に入り'}).waitFor();
    await page.getByRole('checkbox',{name:'お気に入りのみ'}).check();
    await search();
    await page.waitForURL(url => url.searchParams.get('favorite') === 'true');
    await page.reload();
    await row.getByRole('img',{name:'お気に入り'}).waitFor();
    assert.ok(await page.getByRole('checkbox',{name:'お気に入りのみ'}).isChecked());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await row.getByRole('button',{name:'履歴'}).click();
    await dialog.getByRole('heading',{name:'お気に入り'}).waitFor();
    await dialog.getByText('登録済み',{exact:true}).waitFor();
    await dialog.getByRole('button',{name:'閉じる'}).click();
    await edit();
    await dialog.getByRole('checkbox',{name:'お気に入り'}).uncheck();
    await save();
    await page.getByText('条件に合うリンクがありません。').waitFor();
    assert.deepEqual({...db.prepare('SELECT is_favorite,revision FROM links').get()},{is_favorite:0,revision:7});
    await page.getByRole('checkbox',{name:'お気に入りのみ'}).uncheck();
    await search();
    await row.getByRole('button',{name:'履歴'}).click();
    await dialog.getByRole('combobox',{name:'比較元'}).selectOption('1');
    await dialog.getByRole('button',{name:'第1版に戻す'}).click();
    const versionResponse = page.waitForResponse(r=>r.url().endsWith('/versions/1/restore'));
    await dialog.getByRole('button',{name:'過去の版に戻す'}).click();
    assert.equal((await versionResponse).status(),200);
    await dialog.waitFor({state:'hidden'});
    await row.waitFor({state:'detached'});
    assert.equal((await redirect.fetch(new Request(short),{CORE_DB:binding})).status,302);
    await page.getByRole('combobox',{name:'状態'}).selectOption('active');
    await page.getByRole('button',{name:'検索',exact:true}).click();
    await row.getByRole('button',{name:'複製',exact:true}).click();
    await dialog.getByRole('button',{name:'複製',exact:true}).click();
    await dialog.getByText(/新しい短縮URL　https:/).waitFor();
    await dialog.getByRole('button',{name:'閉じる'}).click();
    await page.getByRole('listitem').filter({hasText:'short.test/'}).nth(1).waitFor();
    assert.equal(db.prepare('SELECT count(*) n FROM public_urls').get().n,2);
    const original=page.getByRole('listitem').filter({hasText:short});
    await original.getByRole('button',{name:'編集',exact:true}).click();
    await dialog.getByLabel('開始日時').fill('2099-01-01T09:00');
    await dialog.getByLabel('終了日時').fill('2099-01-01T08:00');
    await save();
    await dialog.getByText('終了日時は開始日時より後にしてください。').waitFor();
    await dialog.getByLabel('終了日時').fill('2099-01-02T09:00');
    const periodResponse=page.waitForResponse(r=>r.request().method()==='PATCH');
    await save();
    assert.equal((await periodResponse).status(),200);
    await dialog.waitFor({state:'hidden'});
    assert.equal(db.prepare('SELECT starts_at FROM links WHERE id=?').get(id).starts_at,Date.parse('2099-01-01T00:00:00Z'));
    assert.equal((await redirect.fetch(new Request(short),{CORE_DB:binding})).status,410);
    await original.getByText('公開予定',{exact:true}).waitFor();
    await original.getByRole('button',{name:'編集',exact:true}).click();
    await dialog.getByLabel('開始日時').fill('');
    await dialog.getByLabel('終了日時').fill('2020-01-01T09:00');
    await save();
    await original.getByText('期間終了',{exact:true}).waitFor();
    assert.equal((await redirect.fetch(new Request(short),{CORE_DB:binding})).status,410);
    const parent='00000000-0000-7000-8000-000000000010';
    const folder='00000000-0000-7000-8000-000000000011';
    db.prepare("INSERT INTO folders VALUES (?,NULL,'業務','業務',0,0,0)").run(parent);
    db.prepare("INSERT INTO folders VALUES (?,?,'資料','資料',0,0,0)").run(folder,parent);
    db.prepare('UPDATE links SET folder_id=? WHERE id=?').run(folder,id);
    for (const name of ['共有','確認済み']) {
      const tag=crypto.randomUUID().replace(/^(........-....-)4/,'$17');
      db.prepare('INSERT INTO tags VALUES (?,?,?,NULL,0)').run(tag,name,name);
      db.prepare('INSERT INTO link_tags VALUES (?,?,0)').run(id,tag);
    }
    await page.getByRole('button',{name:'フォルダ・タグ'}).click();
    const choice=page.getByRole('combobox',{name:'フォルダ'});
    await choice.selectOption({label:'業務 / 資料'});
    for (const name of ['共有','確認済み']) await page.getByRole('checkbox',{name}).check();
    await search();
    await page.waitForURL(url=>url.searchParams.get('folderId')===folder);
    await page.reload();
    await original.waitFor();
    assert.equal(await choice.inputValue(),folder);
    assert.equal(await page.getByRole('listitem').filter({hasText:'short.test/'}).count(),1);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.getByRole('button',{name:'分類を解除'}).click();
    await search();
    await page.getByRole('listitem').filter({hasText:'short.test/'}).nth(1).waitFor();
    await page.getByRole('checkbox',{name:'このページをすべて選択'}).check();
    await page.getByText('選択したリンクを保存（2件）').waitFor();
    await original.getByRole('checkbox').uncheck();
    await page.getByText('選択したリンクを保存（1件）').waitFor();
    const download=page.waitForEvent('download');
    await page.getByRole('button',{name:'JSONを保存'}).click();
    const file=await download;
    const content=JSON.parse(await readFile(await file.path(),'utf8'));
    assert.equal(content.scope,'selection');
    assert.equal(content.items.length,1);
    assert.notEqual(content.items[0].shortUrl,short);
    await search();
    await page.getByText('現在のページを保存（2件）').waitFor();
    await page.getByRole('checkbox',{name:'このページをすべて選択'}).check();
    await page.getByRole('button',{name:/選択した公開設定のリンクを停止/}).click();
    const current=db.prepare('SELECT revision FROM links WHERE id=?').get(id);
    const concurrent=await patch(id,{title:'並行編集'},{'If-Match':'"sl-'+id+'-v'+current.revision+'"','Idempotency-Key':'bulk-race'});
    assert.equal(concurrent.status,200);
    losePauseResponse=true;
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
    await page.getByText('URLをまとめて登録',{exact:true}).click();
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
      const input=format==='csv'?'destinationUrl,status\r\n'+destination+',active\r\nhttps://skip.test/,paused':
        JSON.stringify([{destinationUrl:destination},{destinationUrl:'https://skip.test/',expiresAt:'2020-01-01T00:00:00.000Z'}]);
      await page.getByLabel(/ファイルを開く/).setInputFiles({
        name:'synthetic.'+format,mimeType:'text/plain',buffer:Buffer.from(input),
      });
      await page.waitForFunction(()=>document.querySelector('input[type=file]')?.disabled===false);
      assert.equal(await page.getByLabel('入力形式').inputValue(),format);
      await page.getByText('登録内容を確認',{exact:true}).click();
      await page.getByRole('button',{name:'1件を公開登録'}).click();
      await page.getByText(/処理が完了しました/).waitFor();
      assert.equal(db.prepare('SELECT count(*) n FROM links WHERE destination_url=?').get(destination).n,1);
    }
    assert.equal(count(),prior+4);
    await page.getByText('分類を作成',{exact:true}).click();
    await page.getByLabel('分類名').fill('参考文献');
    await page.getByRole('button',{name:'最上位にフォルダを作成'}).click();
    await page.getByText('参考文献を作成しました。').waitFor();
    await choice.selectOption({label:'参考文献'});
    await page.getByText('分類を作成',{exact:true}).click();
    await page.getByLabel('分類名').fill('閲覧用');
    await page.getByRole('button',{name:'タグを作成'}).click();
    await page.getByRole('checkbox',{name:'閲覧用'}).waitFor();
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
