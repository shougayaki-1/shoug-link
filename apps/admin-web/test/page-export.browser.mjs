import { button , startExport } from './ui.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';

test('download only the currently admitted list page in an isolated synthetic browser', async t => {
  const root=fileURLToPath(new URL('../',import.meta.url));
  const server=await createServer({root,server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false},logLevel:'error'});
  t.after(()=>server.close());
  await server.listen(0);
  const origin='http://127.0.0.1:'+server.httpServer.address().port;
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  for (const width of [1280,320]) {
    await t.test('width '+width,async sub=>{
      const context=await browser.newContext({viewport:{width,height:800},serviceWorkers:'block',acceptDownloads:true});
      sub.after(()=>context.close());
      const blocked=[];
      await context.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin!==origin){blocked.push(url.origin);return route.abort();}
        return route.continue();
      });
      const page=await context.newPage();
      const errors=[];page.on('pageerror',e=>errors.push(e.message));
      page.setDefaultTimeout(5000);
      await page.goto(origin+'/test/browser-fixture/?scenario=list');
      const save=async name=>{
        await startExport(page);
        await page.getByRole('dialog').getByText(/主URLをリンクごとに1件出力/).waitFor();
        const promise=page.waitForEvent('download');
        await page.getByRole('button',{name}).click();
        const download=await promise;
        assert.ok(await button(page, name).evaluate(el=>el.getBoundingClientRect().height>=48));
        await button(page.getByRole('dialog'), '閉じる').click();
        return {filename:download.suggestedFilename(),text:await readFile(await download.path(),'utf8')};
      };
      const csv=await save('CSVを保存');
      assert.equal(csv.filename,'shoug-link-page.csv');
      assert.match(csv.text,/最初のリンク/);
      assert.ok(csv.text.includes('https://target.test/item?token=sample#private'));
      assert.ok(!csv.text.includes('次のリンク'));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
      await page.getByRole('button',{name:'次へ',exact:true}).click();
      await page.getByText('次のリンク',{exact:true}).waitFor();
      const json=await save('JSONを保存');
      const parsed=JSON.parse(json.text);
      assert.equal(json.filename,'shoug-link-page.json');
      assert.equal(parsed.scope,'current-page');
      assert.deepEqual(parsed.items.map(item=>item.title),['次のリンク']);
      // No stale previous page is downloadable during the next query.
      await page.getByRole('searchbox',{name:'リンクを検索'}).fill('遅い');
      await page.getByRole('searchbox').press('Enter');
      await button(page,'設定').click();
      assert.equal(await button(page.getByRole('dialog',{name:'設定'}),'エクスポート').count(),0);
      await button(page.getByRole('dialog',{name:'設定'}),'閉じる').click();
      await page.waitForFunction(()=>window.listFixture.queries.some(q=>q.q==='遅い'));
      await page.evaluate(()=>window.listFixture.finish());
      await page.getByText('遅い',{exact:true}).waitFor();
      assert.deepEqual(JSON.parse((await save('JSONを保存')).text).items.map(item=>item.title),['遅い']);
      await page.getByRole('searchbox',{name:'リンクを検索'}).fill('失敗');
      await page.getByRole('searchbox').press('Enter');
      await page.getByText('リンクを閲覧する権限がありません。').waitFor();
      assert.equal(await button(page, 'エクスポート').count(),0);
      assert.equal(await page.getByRole('button',{name:'CSVを保存'}).count(),0);
      await page.getByRole('searchbox',{name:'リンクを検索'}).fill('空');
      await page.getByRole('searchbox').press('Enter');
      await page.getByText('条件に合うリンクがありません。').waitFor();
      assert.equal(await button(page, 'エクスポート').count(),0);
      assert.equal(await page.getByRole('button',{name:'JSONを保存'}).count(),0);
      assert.deepEqual(await page.evaluate(()=>[localStorage.length,sessionStorage.length]),[0,0]);
      assert.deepEqual(blocked,[]);
      assert.deepEqual(errors,[]);
    });
  }
});
