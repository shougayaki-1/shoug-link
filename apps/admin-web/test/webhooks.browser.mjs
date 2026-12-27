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
import {verifyWebhook} from '../../../packages/webhooks/dist/index.js';
import {consumeWebhooks,dispatchWebhooks} from '../../jobs-worker/dist/index.js';

async function assets(enabled) {
  const result=await build({root:fileURLToPath(new URL('../',import.meta.url)),logLevel:'error',build:{write:false},
    define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"',
      'import.meta.env.VITE_WEBHOOKS_ENABLED':JSON.stringify(String(enabled))}});
  return new Map(result.output.map(file=>['/'+file.fileName,file]));
}

test('Webhook registration, lost receipt, redaction, failed delivery, retry and rotation in signed desktop/mobile sessions',async t=>{
  const web={...config,audience:'b'.repeat(64)};
  const jwt=await signed({audience:web.audience});
  const secret=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
  const pem=execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=admin.test','-keyout','-','-out','-'],{stdio:['ignore','pipe','ignore']});
  const key=new X509Certificate(pem).publicKey.export({type:'spki',format:'der'});
  const pin=createHash('sha256').update(key).digest('base64');
  const off=await assets(false),on=await assets(true);
  for (const width of [1280,320]) {
    const {binding,db}=setup(t,{permissions:['links:read','webhooks:manage']});
    const webhooks={keys:{active:1,versions:{1:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex')}},
      protectedHosts:['short.test','admin.test']};
    let api=createInternalAdminApi(web,binding,secret,getKey);
    let lose=true;
    const checks=[],calls=[],errors=[];
    const server=createServer({key:pem,cert:pem},async(req,res)=>{
      try {
        calls.push(req.url);
        const chunks=[];
        for await (const chunk of req) chunks.push(chunk);
        const response=await api.request(web.origin+req.url,{method:req.method,
          body:chunks.length?Buffer.concat(chunks):undefined,headers:{...req.headers,'cf-access-jwt-assertion':jwt}});
        if (req.method==='POST' && response.status===201) {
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
    const issue=async status=>{
      const options={config:webhooks,usagePercent:25,remaining:1};
      const notices=[],packets=[];
      await dispatchWebhooks(binding,{async send(notice){notices.push(notice);}},options);
      assert.equal(notices.length,1);
      await consumeWebhooks(binding,[{body:notices[0],ack(){},retry(){throw Error('unexpected retry');}}],
        async packet=>{packets.push(packet);return new Response(null,{status});},options);
      assert.equal(packets.length,1);
      return packets[0];
    };
    const generate=async()=>{
      await button('署名鍵を生成').click();
      const input=page.getByLabel(/署名鍵（小文字/);
      assert.equal(await input.getAttribute('type'),'password');
      const value=await input.inputValue();
      assert.match(value,/^[0-9a-f]{64}$/);
      await page.getByLabel('署名鍵を安全な場所に保存しました').check();
      return value;
    };
    await page.goto(web.origin);
    await page.getByText('まだリンクがありません。').waitFor();
    await uiButton(page, '設定').click();
    assert.equal(await page.getByRole('link',{name:'Webhook'}).count(),0);
    await page.keyboard.press('Escape');
    assert.equal(calls.some(path=>path.includes('webhook')),false);
    files=on;
    await page.reload();
    await manage(page, 'Webhook');
    await page.getByText('Webhook の設定は現在利用できません。').waitFor();
    api=createInternalAdminApi({...web,webhooks},binding,secret,getKey);
    await button('表示を更新').click();
    await button('Webhook を登録').click();
    await page.getByLabel('設定名').fill('Synthetic');
    await page.getByLabel('送信先 URL（HTTPS）').fill('https://receiver.example.org/private?token=hidden');
    await page.getByLabel('イベントを受け付ける').check();
    const signingSecret=await generate();
    await fits();
    await button('保存する').click();
    await button('同じ依頼を再送').click();
    await page.getByText('Webhook を登録しました。').waitFor();
    assert.equal(checks.length,2);
    assert.ok(checks[0] && checks[0]===checks[1]);
    assert.equal(db.prepare('SELECT count(*) n FROM webhooks').get().n,1);
    await link('配信履歴').waitFor();
    const visible=await page.locator('main').innerText();
    assert.doesNotMatch(visible,/private|hidden/);
    assert.ok(!visible.includes(signingSecret));
    await fits();
    await link('配信履歴').click();
    await button('テストを依頼').click();
    await page.getByText('テスト · 配信待ち').waitFor();
    const failed=await issue(403);
    assert.ok(await verifyWebhook(signingSecret,new Headers(failed.headers),Buffer.from(failed.body)));
    await button('表示を更新').click();
    await page.getByText('テスト · 失敗').waitFor();
    await fits();
    await link('設定一覧へ').click();
    await button('署名鍵を更新').click();
    const next=await generate();
    await button('保存する').click();
    await page.getByText(/鍵の版 2/).waitFor();
    await link('配信履歴').click();
    await button('再送を依頼').click();
    await page.getByText('テスト · 配信待ち').waitFor();
    const delivered=await issue(204);
    assert.equal(delivered.body,failed.body);
    assert.ok(await verifyWebhook(next,new Headers(delivered.headers),Buffer.from(delivered.body)));
    await button('表示を更新').click();
    await page.getByText('テスト · 成功').waitFor();
    await page.getByText(/合計 2 回の試行/).waitFor();
    await fits();
    await link('設定一覧へ').click();
    await button('購読を編集').click();
    await page.getByLabel('リンク切れ').check();
    await button('保存する').click();
    await page.getByText(/リンク作成、リンク切れ/).waitFor();
    await button('削除').click();
    await button('削除を確定').click();
    await page.getByText('登録済みの送信先はありません。').waitFor();
    assert.equal(db.prepare('SELECT ciphertext FROM webhooks').get().ciphertext,null);
    const saved=await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
    assert.ok(!saved.includes(signingSecret) && !saved.includes(next) && !saved.includes('private'));
    assert.deepEqual(errors,[]);
    await fits();
    await context.close();
    await browser.close();
  }
});
