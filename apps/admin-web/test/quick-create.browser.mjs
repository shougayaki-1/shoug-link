import { button, rowCommand, startImport } from './ui.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readdirSync, readFileSync } from 'node:fs';
import { chromium, devices } from 'playwright';
import { createServer, preview } from 'vite';

test('isolated desktop and iPhone-size quick-create journeys', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const server = await createServer({
    root,
    server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false },
    logLevel: 'error',
  });
  t.after(() => server.close());
  await server.listen(0);
  const address = server.httpServer.address();
  assert.equal(address.address, '127.0.0.1');
  const origin = 'http://127.0.0.1:' + address.port;
  const browser = await chromium.launch();
  t.after(() => browser.close());

  async function pageFor(sub, profile = {}, scenario = '', path = '/test/browser-fixture/', pageOrigin = origin) {
    const context = await browser.newContext({ ...profile, serviceWorkers: path === '/' ? 'allow' : 'block' });
    sub.after(() => context.close());
    const external = [];
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin !== pageOrigin) {
        external.push(route.request().url());
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    sub.after(() => {
      assert.deepEqual(external, []);
      assert.deepEqual(pageErrors, []);
    });
    await page.goto(pageOrigin + path + (scenario ? '?scenario=' + scenario : ''));
    return page;
  }

  const destination = 'https://target.test/article?keep=1#fragment';
  const shortUrl = 'https://short.test/abc123';

  for (const [name, profile] of [
    ['desktop', { viewport: { width: 1280, height: 900 } }],
    ['iPhone-size/touch profile', { ...devices['iPhone 13'] }],
  ]) {
    await t.test(name + ': fill → submit → copy without touching host clipboard', async sub => {
      const page = await pageFor(sub, profile);
      await page.getByRole('note').waitFor();
      await page.getByRole('textbox', { name: 'リンク先URL' }).fill(destination);
      await page.getByRole('button', { name: '短縮する', exact: true }).click();
      await page.getByText('短縮URLを作成しました').waitFor();
      assert.equal(await page.getByRole('textbox', { name: '短縮URL', exact: true }).inputValue(), shortUrl);
      const copy = page.getByRole('button', { name: 'URLをコピー' });
      await copy.waitFor();
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'URLをコピー');
      assert.ok((await copy.boundingBox()).height >= 48);
      await copy.click();
      await page.getByText('コピーしました。', { exact: true }).waitFor();
      const state = await page.evaluate(() => window.quickCreateFixture);
      assert.equal(state.calls.length, 1);
      assert.equal(state.calls[0].destinationUrl, destination);
      assert.match(state.calls[0].idempotencyKey, /^[0-9a-f-]{36}$/);
      assert.equal(state.clipboard, shortUrl);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
      await page.getByRole('button', { name: '別のリンクを作る' }).click();
      assert.equal(await page.getByRole('textbox', { name: 'リンク先URL' }).inputValue(), '');
      assert.equal(await page.getByRole('textbox', { name: '短縮URL', exact: true }).count(), 0);
    });
  }

  for (const [width, size, ink] of [[1280, 512, '#000000'], [320, 256, '#182962']]) {
    await t.test('decode both QR downloads at width ' + width, async sub => {
      const page = await pageFor(sub, { viewport: { width, height: 800 }, colorScheme: 'dark' });
      await page.getByRole('textbox', { name: 'リンク先URL' }).fill(destination);
      await page.getByRole('button', { name: '短縮する', exact: true }).click();
      await page.getByRole('button', { name: 'QRコードを表示' }).click();
      await page.getByRole('combobox', { name: '保存サイズ' }).selectOption(String(size));
      await page.getByRole('combobox', { name: 'コードの色' }).selectOption(ink);
      const preview = page.getByRole('img', { name: '短縮URLのQRコード' });
      assert.equal(await preview.locator('path').getAttribute('fill'), ink);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      // Independent decoder is injected into this isolated fixture only.
      await page.addScriptTag({ path: fileURLToPath(import.meta.resolve('jsqr')) });
      for (const [format, mime] of [['png', 'image/png'], ['svg', 'image/svg+xml']]) {
        const saved = page.waitForEvent('download');
        await page.getByRole('button', { name: format.toUpperCase() + 'で保存' }).click();
        const download = await saved;
        assert.equal(download.suggestedFilename(), 'shoug-link.' + format);
        const file = readFileSync(await download.path());
        if (format === 'svg') assert.doesNotMatch(file.toString(), /target\.test|<script|href=/i);
        const decoded = await page.evaluate(async src => {
          const image = new Image();
          image.src = src;
          await image.decode();
          const canvas = document.createElement('canvas');
          const w = canvas.width = image.naturalWidth;
          const h = canvas.height = image.naturalHeight;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(image, 0, 0);
          const rgba = ctx.getImageData(0, 0, w, h).data;
          return [w, h, window.jsQR(rgba, w, h)?.data];
        }, 'data:' + mime + ';base64,' + file.toString('base64'));
        assert.deepEqual(decoded, [size, size, shortUrl]);
      }
      await button(page.getByRole('dialog'), '閉じる').click();
      await page.getByRole('button', { name: '別のリンクを作る' }).click();
      assert.equal(await preview.count(), 0);
      assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
    });
  }

  for (const width of [320,1280]) {
    await t.test('a logo on an existing link decodes locally at '+width, async sub=>{
      const page=await pageFor(sub,{viewport:{width,height:800}},'list');
      page.setDefaultTimeout(6000);
      await rowCommand(page, page.getByRole('listitem'), 'QRコード');
      const dialog=page.getByRole('dialog',{name:'QRコード'});
      await dialog.getByRole('button',{name:'カード'}).click();
      await dialog.getByRole('button',{name:/背景色・余白/}).click();
      const file=dialog.locator('input[type=file]');
      await file.setInputFiles({ name:'invalid.png', mimeType:'image/png',buffer:Buffer.from('<svg onload="bad"/>') });
      await dialog.getByText(/この画像は使用できません/).waitFor();
      const pixels = width===320 ? 256 : 1024;
      await dialog.getByLabel('保存サイズ').selectOption(String(pixels));
      await dialog.getByLabel('余白').selectOption('8');
      await dialog.getByLabel('背景色').selectOption('#FFF7E3');
      await file.setInputFiles(fileURLToPath(new URL('../public/link-180.png',import.meta.url)));
      await dialog.locator('svg image').waitFor();
      assert.equal(await dialog.getByLabel('誤り訂正').inputValue(),'H');
      assert.equal(await dialog.getByLabel('誤り訂正').isDisabled(),true);
      await dialog.getByText(/短縮URLとの一致を確認/).waitFor();
      assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth));
      await page.addScriptTag({path:fileURLToPath(import.meta.resolve('jsqr'))});
      for(const [ext,type] of [['PNG','image/png'],['SVG','image/svg+xml']]){
        const saving=page.waitForEvent('download');
        await dialog.getByRole('button',{name:ext+'で保存'}).click();
        const bytes=readFileSync(await (await saving).path());
        if(ext==='SVG'){
          assert.match(bytes.toString(),/href="data:image\/png;base64,/);
          assert.doesNotMatch(bytes.toString(),/target\.test|short\.test|link-180|<script|href="https?:/);
        }
        const result=await page.evaluate(async src=>{
          const image=new Image();
          image.src=src;
          await image.decode();
          const canvas=document.createElement('canvas');
          const w=canvas.width=image.naturalWidth;
          const h=canvas.height=image.naturalHeight;
          const ctx=canvas.getContext('2d');
          ctx.drawImage(image,0,0);
          const data=ctx.getImageData(0,0,w,h).data;
          return [w,h,window.jsQR(data,w,h)?.data,...data.slice(0,3)];
        },'data:'+type+';base64,'+bytes.toString('base64'));
        assert.deepEqual(result,[pixels,pixels,'https://short.test/one',255,247,227]);
      }
      await dialog.getByRole('button',{name:/ロゴを外す/}).click();
      assert.equal(await dialog.getByLabel('誤り訂正').inputValue(),'Q');
      await dialog.getByRole('button',{name:'閉じる',exact:true}).click();
      assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
    });
  }

  for (const width of [320, 900, 1280]) {
    await t.test('list navigation, copy and create refresh at ' + width, async sub => {
      const page = await pageFor(sub, { viewport: { width, height: 780 } }, 'list');
      page.setDefaultTimeout(4000);
      const list = page.getByRole('region', { name: 'リンク一覧' });
      await list.getByText('最初のリンク').waitFor();
      assert.doesNotMatch(await list.innerText(), /token=|#private/);
      await list.getByRole('button', { name: 'https://short.test/one をコピー' }).click();
      await page.getByText('コピーしました。').waitFor();
      assert.equal(await page.evaluate(() => window.quickCreateFixture.clipboard), 'https://short.test/one');
      await page.getByRole('searchbox').fill('検索語');
      await list.getByLabel('状態').selectOption('paused');
      await list.getByText('検索語').waitFor();
      assert.equal(new URL(page.url()).searchParams.get('q'), '検索語');
      assert.equal(new URL(page.url()).searchParams.get('status'), 'paused');
      await list.getByRole('button', { name: '次へ' }).click();
      await list.getByText('次のリンク').waitFor();
      assert.deepEqual(await page.evaluate(() => window.listFixture.queries.at(-1)),
        { q: '検索語', status: 'paused', cursor: 'synthetic-cursor' });
      assert.ok(!page.url().includes('synthetic-cursor'));
      await list.getByRole('button', { name: '前へ' }).click();
      await list.getByText('検索語').waitFor();
      await page.goBack();
      await list.getByText('最初のリンク').waitFor();
      await page.getByRole('textbox', { name: 'リンク先URL' }).fill(destination);
      await page.getByRole('button', { name: '短縮する' }).click();
      await list.getByText('新しいリンク').waitFor();
      await page.getByText('短縮URLを作成しました').waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
    });
  }

  await t.test('list rejects stale responses, redacts errors and distinguishes empty results', async sub => {
    const page = await pageFor(sub, { viewport: { width: 320, height: 750 } }, 'list');
    page.setDefaultTimeout(4000);
    const list = page.getByRole('region', { name: 'リンク一覧' });
    async function search(value) {
      const input = page.getByRole('searchbox');
      await input.fill(value);
      await input.press('Enter');
    }
    await search('遅い');
    await list.getByText('読み込み中…').waitFor();
    await search('空');
    await list.getByText('条件に合うリンクがありません。').waitFor();
    await page.evaluate(() => window.listFixture.finish());
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await list.getByRole('listitem').count(), 0);
    await search('失敗');
    await list.getByText('リンクを閲覧する権限がありません。').waitFor();
    assert.doesNotMatch(await list.innerText(), /hidden sample|条件に合う/);
    await list.getByRole('button', { name: '再試行' }).click();
    await list.getByText('失敗', { exact: true }).waitFor();
    await search('https://target.test/?token=hidden');
    await list.getByText('https://target.test/?token=hidden', { exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.has('q'), false);
    await search('a'.repeat(257));
    await page.getByText(/256文字以内/).waitFor();
    assert.equal(await page.evaluate(() => window.listFixture.queries.at(-1).q), 'https://target.test/?token=hidden');
  });

  await t.test('system changes, manual override and reload only persist the theme', async sub => {
    const page = await pageFor(sub, { viewport: { width: 320, height: 650 }, colorScheme: 'light' });
    const picker = page.getByRole('combobox', { name: '外観' });
    const settings = button(page, '設定');
    await settings.click();
    assert.equal(await picker.inputValue(), 'system');
    assert.ok((await picker.boundingBox()).height >= 48);
    const background = color => page.waitForFunction(expected =>
      getComputedStyle(document.body).backgroundColor === expected, color);
    await background('rgb(248, 250, 253)');
    await page.emulateMedia({ colorScheme: 'dark' });
    await background('rgb(19, 21, 23)');
    await page.keyboard.press('Escape');
    await page.getByRole('textbox', { name: 'リンク先URL' }).fill(destination);
    await settings.click();
    await picker.selectOption('light');
    await page.keyboard.press('Escape');
    await background('rgb(248, 250, 253)');
    assert.equal(await page.getByRole('textbox', { name: 'リンク先URL' }).inputValue(), destination);
    assert.deepEqual(await page.evaluate(() => ({ ...localStorage })), { 'shoug-link-theme': 'light' });
    await page.reload();
    await settings.click();
    assert.equal(await picker.inputValue(), 'light');
    await background('rgb(248, 250, 253)');
    await picker.selectOption('dark');
    await background('rgb(19, 21, 23)');
    await picker.selectOption('system');
    await page.emulateMedia({ colorScheme: 'light' });
    await background('rgb(248, 250, 253)');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  });

  await t.test('web adapter obtains fresh CSRF on retry but keeps the same creation key', async sub => {
    const page = await pageFor(sub, devices['iPhone 13'], 'web');
    const keys = [];
    let sessions = 0;
    await page.route(origin+'/internal/api/**', async route => {
      const request = route.request();
      assert.equal(request.headers()['x-shoug-web'], '1');
      assert.equal(request.headers().authorization, undefined);
      if (request.url().endsWith('/csrf')) {
        sessions++;
        return route.fulfill({json:{token:'180000000'+sessions+'.'+'a'.repeat(64)}});
      }
      assert.equal(request.headers()['x-csrf-token'],'180000000'+sessions+'.'+'a'.repeat(64));
      assert.deepEqual(request.postDataJSON(), {destinationUrl:destination});
      keys.push(request.headers()['idempotency-key']);
      if (keys.length === 1) return route.fulfill({status:401,body:'Session expired'});
      const id = '019c181a-0000-7000-8000-000000000099';
      return route.fulfill({status:201,headers:{etag:'"sl-'+id+'-v1"'},json:{
        id,shortUrl,slug:'abc123',revision:1,status:'active',destinationUrl:destination,createdAt:'2026-01-01T00:00:00.000Z',
      }});
    });
    await page.getByRole('textbox', { name: 'リンク先URL' }).fill(destination);
    const submit = page.getByRole('button', { name: '短縮する', exact:true });
    await submit.click();
    await page.getByText(/作成の結果を確認できませんでした/).waitFor();
    await page.getByRole('button', {name:'同じ操作を再試行'}).click();
    await page.getByText('短縮URLを作成しました').waitFor();
    assert.equal(sessions,2);
    assert.match(keys[0],/^[0-9a-f-]{36}$/);
    assert.equal(keys[0],keys[1]);
  });

  await t.test('text import reuses ambiguous keys and skips completed rows',async sub=>{
    const page=await pageFor(sub,{viewport:{width:320,height:800}},'interleaved');
    await startImport(page);
    await page.getByLabel('登録するURL').fill('https://one.test/\nhttps://two.test/');
    await page.getByText('登録内容を確認',{exact:true}).click();
    await page.getByText('2件を公開登録',{exact:true}).click();
    for (let i=0;i<2;i++) await page.getByRole('button',{name:'残りを再試行'}).click();
    await page.getByText(/処理が完了しました/).waitFor();
    const calls=await page.evaluate(()=>window.quickCreateFixture.calls);
    assert.equal(calls.length,4);
    assert.equal(await page.evaluate(()=>sessionStorage.length),0);
    assert.deepEqual(calls[0],calls[1]);
    assert.deepEqual(calls[0],calls[2]);
    assert.notEqual(calls[0].idempotencyKey,calls[3].idempotencyKey);
  });

  await t.test('offline input stays in memory until explicit online submission', async sub => {
    const page = await pageFor(sub, devices['iPhone 13']);
    const input = page.getByRole('textbox', { name: 'リンク先URL' });
    await input.fill(destination);
    await page.context().setOffline(true);
    await page.getByText(/オフラインです/).waitFor();
    const submit = page.getByRole('button', { name: '短縮する', exact: true });
    assert.equal(await submit.isDisabled(), true);
    await page.getByRole('form').evaluate(form => form.requestSubmit());
    await page.context().setOffline(false);
    await page.getByText(/オフラインです/).waitFor({ state: 'hidden' });
    assert.equal(await input.inputValue(), destination);
    assert.equal(await page.evaluate(() => window.quickCreateFixture.calls.length), 0);
    await submit.click();
    await page.getByText('短縮URLを作成しました').waitFor();
    assert.equal(await page.evaluate(() => window.quickCreateFixture.calls.length), 1);
    assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
    assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  });

  await t.test('invalid text never sends, and quick duplicate submission is suppressed', async sub => {
    const page = await pageFor(sub, {}, 'slow');
    const input = page.getByRole('textbox', { name: 'リンク先URL' });
    await input.fill('not a url');
    await input.press('Enter');
    await page.getByText('http:// または https://', { exact: false }).waitFor();
    assert.equal(await input.getAttribute('aria-invalid'), 'true');
    assert.equal(await page.evaluate(() => window.quickCreateFixture.calls.length), 0);

    const oversized = destination + 'a'.repeat(4096);
    await input.fill(oversized);
    assert.equal(await input.inputValue(), oversized);
    await input.press('Enter');
    await page.getByText('リンク先URLは4096文字以内で入力してください。').waitFor();
    assert.equal(await page.evaluate(() => window.quickCreateFixture.calls.length), 0);

    await input.fill(destination);
    await page.getByRole('form', { name: '短縮リンクの作成' }).evaluate(form => {
      form.requestSubmit();
      form.requestSubmit();
    });
    await page.getByText('短縮URLを作成しました').waitFor();
    assert.equal(await page.evaluate(() => window.quickCreateFixture.calls.length), 1);
  });

  for (const scenario of ['unknown', 'malformed']) {
    await t.test(scenario + ': redacted error and explicit retry reuses idempotency key', async sub => {
      const page = await pageFor(sub, {}, scenario);
      await page.getByRole('textbox', { name: 'リンク先URL' }).fill(destination);
      await page.getByRole('button', { name: '短縮する', exact: true }).click();
      await page.getByRole('alert').getByText('作成の結果を確認できませんでした。', { exact: false }).waitFor();
      assert.equal(await page.getByRole('textbox', { name: '短縮URL', exact: true }).count(), 0);
      assert.equal(await page.locator('body').innerText().then(body => body.includes('secret=synthetic')), false);
      assert.equal(await page.evaluate(() => window.quickCreateFixture.calls.length), 1);
      await page.getByRole('button', { name: '同じ操作を再試行' }).click();
      await page.getByText('短縮URLを作成しました').waitFor();
      const [first, second, ...other] = await page.evaluate(() => window.quickCreateFixture.calls);
      assert.deepEqual(first, second);
      assert.deepEqual(other, []);
      assert.equal(await page.evaluate(() => sessionStorage.length), 0);
    });
  }

  await t.test('an intervening different operation cannot discard an ambiguous operation key', async sub => {
    const page = await pageFor(sub, {}, 'interleaved');
    const input = page.getByRole('textbox', { name: 'リンク先URL' });
    await input.fill(destination);
    await page.getByRole('button', { name: '短縮する', exact: true }).click();
    await page.getByRole('alert').getByText('作成の結果を確認できませんでした。', { exact: false }).waitFor();
    await input.fill('https://target.test/other');
    await page.getByRole('button', { name: '短縮する', exact: true }).click();
    await page.getByRole('alert').getByText('リンク先URLを受け付けられませんでした。', { exact: false }).waitFor();
    await input.fill(destination);
    await page.getByRole('button', { name: '同じ操作を再試行' }).click();
    await page.getByText('短縮URLを作成しました').waitFor();
    const [first, second, retried, ...other] = await page.evaluate(() => window.quickCreateFixture.calls);
    assert.deepEqual(first, retried);
    assert.notEqual(first.idempotencyKey, second.idempotencyKey);
    assert.deepEqual(other, []);
  });

  await t.test('a denied retry does not settle the already ambiguous attempt', async sub => {
    const page = await pageFor(sub, {}, 'unknown-then-auth');
    await page.getByRole('textbox', { name: 'リンク先URL' }).fill(destination);
    await page.getByRole('button', { name: '短縮する', exact: true }).click();
    await page.getByRole('alert').getByText('作成の結果を確認できませんでした。', { exact: false }).waitFor();
    await page.getByRole('button', { name: '同じ操作を再試行' }).click();
    await page.getByRole('alert').getByText('ログインが必要です。', { exact: false }).waitFor();
    await page.getByRole('button', { name: '同じ操作を再試行' }).click();
    await page.getByText('短縮URLを作成しました').waitFor();
    const calls = await page.evaluate(() => window.quickCreateFixture.calls);
    assert.equal(calls.length, 3);
    assert.deepEqual(calls[0], calls[1]);
    assert.deepEqual(calls[0], calls[2]);
  });

  await t.test('a parked draft is cleared if typed again and a recovered expired intent never submits', async sub => {
    const page = await pageFor(sub, {}, 'unknown');
    const input = page.getByRole('textbox', { name:'リンク先URL' });
    const other = 'https://target.test/draft';
    const start = Date.now();
    await page.clock.setFixedTime(start);
    await input.fill(destination);
    await input.press('Enter');
    await button(page, '同じ操作を再試行').waitFor();
    const choose = button(page, '未確認の入力（1件）');
    await input.fill(other);
    await choose.click();
    await button(page, '入力に戻す').click();
    await button(page, '書きかけの入力を確認').waitFor();
    await input.fill(other);
    await input.press('Enter');
    await button(page, 'URLをコピー').waitFor();
    await choose.click();
    assert.equal(await page.getByRole('combobox', { name:'入力を選択' }).count(), 0);
    await page.clock.setFixedTime(start + 23 * 3600_000);
    await button(page, '入力に戻す').click();
    await page.getByText(/再試行期限を過ぎました/).waitFor();
    assert.equal(await input.inputValue(), destination);
    await input.press('Enter');
    assert.equal(await page.evaluate(() => window.quickCreateFixture.calls.length), 2);
  });

  await t.test('monotonic expiry blocks an uncertain creation even when the wall clock stands still', async sub => {
    const page = await pageFor(sub, { viewport: { width: 320, height: 800 } }, 'unknown');
    const input = page.getByRole('textbox', { name: 'リンク先URL' });
    const elapsed = value => page.evaluate(value => {
      Object.defineProperty(performance, 'now', { configurable:true, value:() => value });
    }, value);
    await page.clock.setFixedTime(Date.now());
    await elapsed(250);
    await input.fill(destination);
    await input.press('Enter');
    const retry = page.getByRole('button', { name:'同じ操作を再試行' });
    await retry.waitFor();
    await elapsed(250 + 23 * 3600_000);
    await retry.click();
    await page.getByText(/再試行期限を過ぎました/).waitFor();
    await elapsed(250);
    await input.fill('https://target.test/other');
    await input.fill(destination);
    await input.press('Enter');
    assert.ok(await page.getByRole('button', { name:'再試行期限切れ' }).isDisabled());
    assert.equal(await page.evaluate(() => window.quickCreateFixture.calls.length), 1);
  });

  await t.test('a denied retry cannot extend the first attempt window or allocate a new key on re-entry', async sub => {
    const page = await pageFor(sub, { viewport: { width: 320, height: 800 } }, 'unknown-then-auth');
    const input = page.getByRole('textbox', { name: 'リンク先URL' });
    const retry = page.getByRole('button', { name: '同じ操作を再試行' });
    const first = Date.now();
    await page.clock.setFixedTime(first);
    await input.fill(destination);
    await input.press('Enter');
    await retry.waitFor();
    await page.clock.setFixedTime(first + 23 * 3_600_000 - 1);
    await retry.click();
    await page.getByText(/ログインが必要です/).waitFor();
    await page.clock.setFixedTime(first + 23 * 3_600_000);
    await retry.click();
    await page.getByRole('alert').getByText(/再試行期限を過ぎました/).waitFor();
    await input.fill('https://target.test/other');
    await input.fill(destination);
    assert.ok(await page.getByRole('button', { name: '再試行期限切れ' }).isDisabled());
    await page.getByRole('form', { name: '短縮リンクの作成' }).evaluate(form => form.requestSubmit());
    const calls = await page.evaluate(() => window.quickCreateFixture.calls);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], calls[1]);
    assert.deepEqual(Object.keys(calls[0]).sort(), ['destinationUrl', 'idempotencyKey']);
    await input.fill('https://target.test/other');
    await input.press('Enter');
    await page.getByText('短縮URLを作成しました').waitFor();
    const after = await page.evaluate(() => window.quickCreateFixture.calls);
    assert.equal(after.length, 3);
    assert.notEqual(after[2].idempotencyKey, calls[0].idempotencyKey);
    await page.reload();
    await page.getByRole('button', { name: '一覧を確認しました' }).waitFor();
    assert.equal(await page.evaluate(() => window.quickCreateFixture.calls.length), 0);
  });

  await t.test('blocked storage cannot break creation or automatically resend on reload', async sub => {
    const page = await pageFor(sub, {}, 'unknown');
    await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', {
      get() { throw new DOMException('blocked', 'SecurityError'); },
    }));
    await page.reload();
    const review = page.getByRole('button', { name: '一覧を確認しました' });
    await review.click();
    await page.getByRole('textbox', { name: 'リンク先URL' }).fill(destination);
    await page.getByRole('button', { name: '短縮する', exact:true }).click();
    await page.getByRole('button', { name: '同じ操作を再試行' }).click();
    await page.getByText('短縮URLを作成しました').waitFor();
    const calls = await page.evaluate(() => window.quickCreateFixture.calls);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], calls[1]);
    await page.reload();
    await review.waitFor();
    assert.equal(await page.evaluate(() => window.quickCreateFixture.calls.length), 0);
  });

  await t.test('definitive authorization failure shows a useful message and no result', async sub => {
    const page = await pageFor(sub, {}, 'forbidden');
    await page.getByRole('textbox', { name: 'リンク先URL' }).fill(destination);
    await page.getByRole('button', { name: '短縮する', exact: true }).click();
    await page.getByRole('alert').getByText('短縮リンクを作成する権限がありません。').waitFor();
    assert.equal(await page.evaluate(() => sessionStorage.length), 0);
    assert.equal(await page.getByRole('textbox', { name: '短縮URL', exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.quickCreateFixture.calls.length), 1);
  });

  await t.test('clipboard denial offers manual copy, including on a small screen', async sub => {
    const page = await pageFor(sub, { viewport: { width: 320, height: 650 }, colorScheme: 'dark' }, 'copy-denied');
    await page.getByRole('textbox', { name: 'リンク先URL' }).fill(destination);
    await page.getByRole('button', { name: '短縮する', exact: true }).click();
    await page.getByRole('button', { name: 'URLをコピー' }).click();
    await page.getByText('自動でコピーできませんでした。', { exact: false }).waitFor();
    const result = page.getByRole('textbox', { name: '短縮URL', exact: true });
    assert.equal(await result.evaluate(input => input.selectionEnd - input.selectionStart), shortUrl.length);
    assert.equal(await page.evaluate(() => window.quickCreateFixture.clipboard), null);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  });

  await t.test('built production bundle has no fixture or real network mutation path', async sub => {
    const assetRoot = new URL('../dist/assets/', import.meta.url);
    const scripts = readdirSync(assetRoot).filter(name => name.endsWith('.js'));
    assert.ok(scripts.length > 0);
    for (const script of scripts) {
      assert.doesNotMatch(readFileSync(new URL(script, assetRoot), 'utf8'), /quickCreateFixture|short\.test\/(?:test-id|abc123)|合成テスト専用/);
    }
    const built = await preview({ root, preview: { host: '127.0.0.1', port: 0, strictPort: true } });
    // Vite also closes unfinished sockets that can outlive the preview page.
    sub.after(() => built.close());
    const addr = built.httpServer.address();
    assert.equal(addr.address, '127.0.0.1');
    const page = await pageFor(sub, {}, '', '/', 'http://127.0.0.1:' + addr.port);
    await page.getByText('管理APIは未接続です。', { exact: false }).waitFor();
    assert.equal(await page.getByRole('textbox', { name: 'リンク先URL' }).isDisabled(), true);
    assert.equal(await page.getByRole('button', { name: '短縮する', exact: true }).isDisabled(), true);
    await button(page,'設定').click();
    await button(page.getByRole('dialog',{name:'設定'}),'使い方').click();
    const guide=page.getByRole('dialog',{name:'使い方'});
    await guide.getByText('この画面では短縮や検索を利用できません。').waitFor();
    assert.equal(await guide.locator('summary').count(),0);
    await button(guide,'閉じる').click();
    assert.equal(await page.evaluate(() => 'quickCreateFixture' in window), false);
    assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length), 0);
    const manifest = page.locator('link[rel="manifest"]');
    assert.equal(await manifest.getAttribute('crossorigin'), 'use-credentials');
    const app = await manifest.evaluate(async link => (await fetch(link.href)).json());
    assert.equal(app.display, 'standalone');
    assert.equal(app.start_url, '/');
    assert.equal(app.id, '/');
    assert.equal(app.scope, '/');
    const icons = await page.evaluate(async icons => {
      const apple = document.querySelector('link[rel="apple-touch-icon"]');
      return Promise.all([...icons, { src: apple.href }].map(async ({ src }) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        return [image.naturalWidth, image.naturalHeight];
      }));
    }, app.icons);
    assert.deepEqual(icons, [[192, 192], [512, 512], [180, 180]]);
    assert.deepEqual(await page.evaluate(() => caches.keys()), []);
  });
});
