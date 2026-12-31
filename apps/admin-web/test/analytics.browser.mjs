import { disclose } from './analytics-disclosure.mjs';
import { manage, button as uiButton } from './ui.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {createHash,X509Certificate} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:https';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {build} from 'vite';
import {config,getKey,signed} from '../../admin-worker/test/fixture.mjs';
import redirect from '../../redirect-worker/dist/index.js';
import {analyticsFixture,date} from '../../admin-worker/test/analytics-fixture.mjs';
import {createInternalAdminApi} from '../../admin-worker/dist/index.js';

async function assets(enabled) {
  const result=await build({root:fileURLToPath(new URL('../',import.meta.url)),logLevel:'error',build:{write:false},
    define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"',
      'import.meta.env.VITE_ANALYTICS_ENABLED':JSON.stringify(String(enabled))}});
  return new Map(result.output.map(file=>['/'+file.fileName,file]));
}

test('local HTTPS analytics through a signed session, isolated D1s and desktop/mobile Chromium',async t=>{
  const {core,store,one,two}=await analyticsFixture(t);
  // Persist a real synthetic GET via the redirect handler, not a UI mock.
  const pending=[];
  const response=await redirect.fetch(new Request('https://short.test/paper'),{
    CORE_DB:core.binding,ANALYTICS_ENABLED:'true',ANALYTICS_DB:store.db,
  },{waitUntil(task){pending.push(task);}});
  assert.equal(response.status,302);
  assert.equal(pending.length,1);
  await Promise.all(pending);
  // Bring this synthetic day's quota to its last slot and consume it through
  // the Worker so the public flow and the visible cap warning are integrated.
  store.sql.exec('UPDATE analytics_direct_budget SET accepted=999');
  await redirect.fetch(new Request('https://short.test/paper'),{
    CORE_DB:core.binding,ANALYTICS_ENABLED:'true',ANALYTICS_DB:store.db,
  },{waitUntil(task){pending.push(task);}});
  await pending.at(-1);
  const web={...config,audience:'b'.repeat(64)};
  const jwt=await signed({audience:web.audience});
  const secret=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
  const disabled=createInternalAdminApi(web,core.binding,secret,getKey);
  const enabled=createInternalAdminApi(web,core.binding,secret,getKey,store.db);
  let api=disabled;
  const pem=execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=admin.test','-keyout','-','-out','-'],{stdio:['ignore','pipe','ignore']});
  const key=new X509Certificate(pem).publicKey.export({type:'spki',format:'der'});
  const pin=createHash('sha256').update(key).digest('base64');
  const calls=[];
  const server=createServer({key:pem,cert:pem},async(req,res)=>{
    try {
      calls.push(req.url);
      const response=await api.request(web.origin+req.url,{method:req.method,
        headers:{...req.headers,'cf-access-jwt-assertion':jwt}});
      res.writeHead(response.status,Object.fromEntries(response.headers));
      res.end(await response.text());
    } catch {res.writeHead(500).end();}
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const browser=await chromium.launch({args:['--no-proxy-server',
    '--host-resolver-rules=MAP admin.test:443 127.0.0.1:'+server.address().port,
    '--ignore-certificate-errors-spki-list='+pin]});
  t.after(()=>browser.close());
  const external=[];
  const off=await assets(false);
  const on=await assets(true);
  for (const width of [1280,320]) {
    let files=off;
    const context=await browser.newContext({viewport:{width,height:800},serviceWorkers:'block',
      timezoneId:'America/Los_Angeles',colorScheme:width===320?'dark':'light'});
    await context.addCookies([{name:'CF_Authorization',value:jwt,url:web.origin,secure:true,httpOnly:true}]);
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if (url.origin!==web.origin) {external.push(url.origin);return route.abort();}
      if (url.pathname.startsWith('/internal/api/')) return route.continue();
      const file=files.get(route.request().isNavigationRequest()?'/index.html':url.pathname);
      if (!file) return route.fulfill({status:404});
      return route.fulfill({body:file.code??file.source,
        contentType:file.fileName.endsWith('.html')?'text/html':file.fileName.endsWith('.css')?'text/css':'text/javascript'});
    });
    const page=await context.newPage();
    // Match the fixture's JST day even if the run crosses midnight.
    await page.clock.setFixedTime(new Date(date(0) + 'T12:00:00+09:00'));
    page.setDefaultTimeout(7000);
    const button=name=>page.getByRole('button',{name,exact:true});
    const summary=page.getByRole('region',{name:'選択期間の転送数（推定）',exact:true});
    const priorSummary=page.getByRole('region',{name:'前の同期間の転送数（推定）',exact:true});
    const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const first=calls.length;
    await page.goto(web.origin);
    await page.getByText('short.test/paper',{exact:true}).waitFor();
    await uiButton(page, '設定').click();
    assert.equal(await page.getByRole('link',{name:'アクセス分析'}).count(),0);
    await page.keyboard.press('Escape');
    assert.equal(calls.slice(first).some(path=>path.includes('/analytics')),false);
    files=on;
    api=disabled;
    await page.reload();
    const destination = page.getByLabel('リンク先URL', { exact: true });
    await destination.fill('https://example.test/draft');
    await page.getByRole('listitem').first().getByRole('button', { name: /の詳細（/ }).focus();
    await page.keyboard.press('g');
    const leave = page.waitForEvent('dialog').then(async dialog => {
      assert.equal(dialog.type(), 'beforeunload');
      await dialog.dismiss();
    });
    await page.keyboard.press('a');
    await leave;
    assert.equal(await destination.inputValue(), 'https://example.test/draft');
    await destination.fill('');
    await manage(page, 'アクセス分析');
    await page.getByText(/分析サービスは現在利用できません/).waitFor();
    await fits();
    api=enabled;
    await button('再試行').click();
    await summary.getByText('3 件',{exact:true}).waitFor(); // one older + two new GETs
    assert.equal(await page.getByRole('button',{name:'7日',exact:true}).getAttribute('aria-pressed'),'true');
    assert.equal(await page.locator('[data-observation]').count(),7);
    assert.equal(await page.getByLabel('終了日').count(),0);
    await button('今日').click();
    await summary.getByText('2 件',{exact:true}).waitFor();
    await summary.getByText(/上限後の分は未計測/).waitFor();
    assert.equal(await page.locator('[data-observation]').count(),24);
    await disclose(page,'options');
    await button('昨日までの7日').click();
    await button('分析を更新').click();
    await summary.getByText('8 件',{exact:true}).waitFor();
    await disclose(page,'daily');
    await page.getByText('欠測',{exact:true}).waitFor();
    await page.getByText('集計済み・サンプリング',{exact:true}).waitFor();
    await fits();
    await disclose(page,'options');
    await page.getByRole('combobox',{name:'内訳',exact:true}).selectOption('referrer');
    await page.getByLabel('時間帯別も表示',{exact:false}).check();
    await page.getByLabel('前の同期間と比較').check();
    await button('分析を更新').click();
    await page.getByText('site.test',{exact:true}).waitFor();
    await priorSummary.getByText('件数不明',{exact:true}).waitFor();
    await disclose(page,'hourly');
    const heatmap=page.getByRole('table',{name:'日付と時間ごとの推定転送数'});
    assert.equal(await heatmap.locator('tbody tr').count(),24);
    assert.equal(await heatmap.locator('tbody tr').first().locator('td').first().locator('[data-hour-count]').textContent(),'7');
    await fits();
    await disclose(page,'daily');
    await button('週別').click();
    await page.getByText(/週の始まりは月曜日/).waitFor();
    await disclose(page,'export');
    const download=page.waitForEvent('download');
    await button('表示中の分析をJSONで保存').click();
    const data=JSON.parse(await readFile(await (await download).path(),'utf8'));
    assert.equal(data.current.daily[0].sampled,true);
    assert.equal(data.previous.daily[0].clicks,null);
    assert.doesNotMatch(JSON.stringify(data),/destination|secret|Authorization/);
    await button('2件を比較').click();
    for (const name of ['paper','slides']) {
      await page.getByLabel('リンク検索').fill(name);
      await button('リンクを探す').click();
      await page.getByRole('checkbox',{name:'https://short.test/'+name,exact:true}).check();
    }
    const start=calls.length;
    await button('比較する').click();
    const report=page.getByRole('region',{name:'2件のリンクの比較'});
    const count=report.getByRole('row',{name:/推定転送（件）/}).getByRole('cell');
    await count.nth(0).filter({hasText:/^6$/}).waitFor();
    await count.nth(1).filter({hasText:/^2$/}).waitFor();
    assert.deepEqual(await count.allTextContents(),['6','2']);
    assert.equal(calls.slice(start).length,2);
    assert.ok(calls.slice(start).every(path=>path.includes('dimension=referrer') && !path.includes('hourly')));
    assert.equal(await heatmap.locator('tbody tr').count(),24);
    await priorSummary.getByText('件数不明',{exact:true}).waitFor();
    await fits();
    await button('比較対象を変更').click();
    await button('比較を終了').click();
    assert.equal(await report.count(),0);
    await button('転送数の上位を表示').click();
    await button('1位の主URLを確認').click();
    await page.getByText('https://short.test/paper',{exact:true}).waitFor();
    await page.getByRole('link',{name:/paper.*6件/}).click();
    await page.getByText('対象リンク　/paper',{exact:true}).waitFor();
    await page.getByText('https://short.test/paper',{exact:true}).waitFor();
    assert.ok(page.url().includes('/links/'+one+'/analytics?'));
    await summary.getByText('6 件',{exact:true}).waitFor();
    await fits();
    await page.getByRole('link',{name:'すべてのリンクの分析へ'}).click();
    await page.getByLabel('リンク検索').fill('slides');
    await button('リンクを探す').click();
    await page.getByRole('link',{name:'https://short.test/slides',exact:true}).click();
    await page.getByText('対象リンク　/slides',{exact:true}).waitFor();
    await page.getByText('https://short.test/slides',{exact:true}).waitFor();
    assert.ok(page.url().includes('/links/'+two+'/analytics?'));
    await disclose(page,'options');
    await page.getByLabel('開始日').fill(date(-100));
    await button('分析を更新').click();
    await page.getByText(/時間別に表示できるのは/).waitFor();
    await page.reload();
    await summary.getByText('2 件',{exact:true}).waitFor();
    await disclose(page,'options');
    assert.equal(await page.getByLabel('開始日').inputValue(),date(-7));
    await fits();
    await context.close();
  }
  assert.deepEqual(external,[]);
});
