import assert from 'node:assert/strict';
import {test,before,after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {createServer} from 'vite';

let server,browser,origin;
before(async()=>{
  server=await createServer({root:fileURLToPath(new URL('../',import.meta.url)),envFile:false,
    server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false},logLevel:'error'});
  await server.listen(0);
  origin='http://127.0.0.1:'+server.httpServer.address().port;
  browser=await chromium.launch();
});
after(async()=>{await browser?.close();await server?.close();});

for (const width of [320,1280]) test('review fixed import results without sending another request at '+width,async t=>{
  const context=await browser.newContext({viewport:{width,height:740},serviceWorkers:'block'});
  t.after(()=>context.close());
  const errors=[];
  await context.route('**/*',route=>{
    if (new URL(route.request().url()).origin!==origin || route.request().method()!=='GET') {
      errors.push('unexpected request');return route.abort();
    }
    return route.continue();
  });
  const page=await context.newPage();
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(origin+'/test/browser-fixture/import-results.html');
  const filter=page.getByRole('combobox',{name:'結果を絞り込む'});
  await page.getByText('41行目・無効',{exact:true}).waitFor();
  const pages=page.getByRole('combobox',{name:'結果の表示範囲'});
  await page.getByRole('button',{name:'前の結果',exact:true}).click();
  await page.getByText('21行目・作成済み',{exact:true}).waitFor();
  await pages.selectOption('0');
  await page.getByText('1行目・作成済み',{exact:true}).waitFor();
  await filter.selectOption('remaining');
  await page.getByText('45件中 10件を表示',{exact:true}).waitFor();
  await page.getByText('26行目・要再試行',{exact:true}).waitFor();
  await page.getByText('35行目・登録予定',{exact:true}).waitFor();
  assert.equal(await page.getByRole('listitem').count(),10);
  assert.equal(await page.getByText('1行目・作成済み',{exact:true}).count(),0);
  await filter.selectOption('excluded');
  await page.getByText('45件中 10件を表示',{exact:true}).waitFor();
  await page.getByText('36行目・登録済みのため除外',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.resultFixture.copies),[]);
  await page.getByRole('button',{name:'短縮URLをコピー（25件）',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.resultFixture.copies),[
    Array.from({length:25},(_,i)=>'https://short.test/item-'+(i+1)).join('\n')]);
  await filter.selectOption('created');
  await page.getByText('45件中 25件を表示',{exact:true}).waitFor();
  await page.getByRole('button',{name:'次の結果',exact:true}).click();
  await page.getByText('25行目・作成済み',{exact:true}).waitFor();
  await page.getByRole('button',{name:'合成進捗を切り替える'}).click();
  await page.getByText('23行目・登録中…',{exact:true}).waitFor();
  assert.equal(await filter.count(),0);
  assert.equal(await page.getByText('41行目・無効',{exact:true}).count(),0);
  await page.getByRole('button',{name:'合成進捗を切り替える'}).click();
  assert.equal(await filter.inputValue(),'all');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  assert.equal(await page.evaluate(()=>sessionStorage.length),0);
  assert.doesNotMatch(await page.locator('body').innerText(),/private=1/);
  assert.deepEqual(errors,[]);
});
