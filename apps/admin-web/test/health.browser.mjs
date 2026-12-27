import { manage, button as uiButton } from './ui.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {execFileSync} from 'node:child_process';
import {createHash,X509Certificate} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:https';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import {build} from 'vite';
import {setup,config,getKey,signed} from '../../admin-worker/test/fixture.mjs';
import {createInternalAdminApi} from '../../admin-worker/dist/index.js';
import {consumeHealth} from '../../jobs-worker/dist/index.js';

async function assets(enabled) {
  const result=await build({root:fileURLToPath(new URL('../',import.meta.url)),logLevel:'error',build:{write:false},
    define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"',
      'import.meta.env.VITE_HEALTH_ENABLED':JSON.stringify(String(enabled))}});
  return new Map(result.output.map(file=>['/'+file.fileName,file]));
}

test('health admission, lost receipt, offline 403 and history through HTTPS and a signed session at desktop/mobile widths',async t=>{
  const web={...config,audience:'b'.repeat(64)};
  const jwt=await signed({audience:web.audience});
  const secret=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
  const pem=execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=admin.test','-keyout','-','-out','-'],{stdio:['ignore','pipe','ignore']});
  const key=new X509Certificate(pem).publicKey.export({type:'spki',format:'der'});
  const pin=createHash('sha256').update(key).digest('base64');
  const off=await assets(false),on=await assets(true);
  for (const width of [1280,320]) {
    const {binding,db,post}=setup(t,{permissions:['links:read','links:create','health:check']});
    const created=await post({slug:'paper',destinationUrl:'https://catalog.example.org/hidden?token=synthetic'});
    assert.equal(created.status,201);
    let api=createInternalAdminApi(web,binding,secret,getKey);
    let lose=true;
    const checks=[],calls=[],errors=[];
    const server=createServer({key:pem,cert:pem},async(req,res)=>{
      try {
        calls.push(req.url);
        const response=await api.request(web.origin+req.url,{method:req.method,
          headers:{...req.headers,'cf-access-jwt-assertion':jwt}});
        if (req.method==='POST' && response.status===202) {
          checks.push(req.headers['idempotency-key']);
          if (lose) {lose=false;res.writeHead(503).end();return;}
        }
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
    let files=off;
    const context=await browser.newContext({viewport:{width,height:800},serviceWorkers:'block',hasTouch:width===320,
      timezoneId:'America/Los_Angeles',colorScheme:width===320?'dark':'light'});
    await context.addCookies([{name:'CF_Authorization',value:jwt,url:web.origin,secure:true,httpOnly:true}]);
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if (url.origin!==web.origin) {errors.push('external request');return route.abort();}
      if (url.pathname.startsWith('/internal/api/')) return route.continue();
      const file=files.get(route.request().isNavigationRequest()?'/index.html':url.pathname);
      if (!file) return route.fulfill({status:404});
      return route.fulfill({body:file.code??file.source,
        contentType:file.fileName.endsWith('.html')?'text/html':file.fileName.endsWith('.css')?'text/css':'text/javascript'});
    });
    const page=await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>errors.push(e.message));
    const button=name=>page.getByRole('button',{name,exact:true});
    const link=name=>page.getByRole('link',{name,exact:true});
    const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.goto(web.origin);
    await page.getByText('short.test/paper',{exact:true}).waitFor();
    await uiButton(page, '設定').click();
    assert.equal(await page.getByRole('link',{name:'リンクの状態'}).count(),0);
    await page.keyboard.press('Escape');
    assert.equal(calls.some(path=>path.includes('/health')),false);
    files=on;
    await page.reload();
    await manage(page, 'リンクの状態');
    await page.getByText('リンクの状態は現在確認できません。').waitFor();
    api=createInternalAdminApi({...web,healthRead:true,healthCheck:true},binding,secret,getKey);
    await button('再試行').click();
    await link('リンク切れ').click();
    await page.getByText('該当するリンクはありません。').waitFor();
    assert.equal(new URL(page.url()).search,'?status=broken');
    await page.goBack();
    await link('short.test/paper の確認履歴').waitFor();
    await fits();
    await link('short.test/paper の確認履歴').click();
    await page.getByText('まだ確認記録はありません。').waitFor();
    await button('今すぐ確認').click();
    await page.getByText(/受付結果を確認できません/).waitFor();
    await button('同じ依頼を再送').click();
    await page.getByText('確認待ち',{exact:true}).waitFor();
    assert.equal(checks.length,2);
    assert.ok(checks[0] && checks[0]===checks[1]);
    assert.equal(await button('今すぐ確認').count(),0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM jobs WHERE type='health'").get().n,1);
    const {id}=db.prepare("SELECT id FROM jobs WHERE type='health'").get();
    const notice={schemaVersion:1,type:'health',jobId:id};
    const outcome=[];
    await consumeHealth(binding,[{body:notice,ack:()=>outcome.push('ack'),retry:()=>outcome.push('retry')}],
      async()=>({protectedHosts:['short.test'],responses:[new Response(null,{status:403})]}),
      {usagePercent:20,remaining:1});
    assert.deepEqual(outcome,['ack']);
    await button('表示を更新').click();
    await page.getByText(/設定の版 1/).waitFor();
    assert.equal(await page.getByText('判断保留 · HTTP 403',{exact:true}).count(),2);
    assert.equal(await page.getByText(/JST/).count(),2);
    assert.doesNotMatch(await page.locator('main').innerText(),/catalog|hidden|synthetic/);
    await fits();
    await link('状態一覧へ').click();
    await link('判断保留').click();
    await page.reload();
    await link('short.test/paper の確認履歴').waitFor();
    assert.equal(new URL(page.url()).search,'?status=unconfirmed');
    assert.equal(db.prepare('SELECT status FROM links').get().status,'active');
    assert.deepEqual(errors,[]);
    await fits();
    await context.close();
    await browser.close();
  }
});
