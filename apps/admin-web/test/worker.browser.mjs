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
import { createInternalAdminApi } from '../../admin-worker/dist/index.js';
import redirect from '../../redirect-worker/dist/index.js';

test('isolated web build → signed session → SQLite → public redirect', async t => {
  const root = fileURLToPath(new URL('../',import.meta.url));
  const result = await build({root, logLevel:'error', build:{write:false},
    define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"'}});
  const files = new Map(result.output.map(file=>['/'+file.fileName,file]));
  // Use a disposable certificate pinned only in this isolated browser.
  const pem = execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=admin.test','-keyout','-','-out','-'],{stdio:['ignore','pipe','ignore']});
  const publicKey = new X509Certificate(pem).publicKey.export({type:'spki',format:'der'});
  const pin = createHash('sha256').update(publicKey).digest('base64');
  const web = {...config,audience:'b'.repeat(64)};
  const jwt = await signed({audience:web.audience});
  for (const width of [1280,320]) {
    const {binding,db} = setup(t);
    const secret = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('hex');
    const app = createInternalAdminApi(web,binding,secret,getKey);
    const statuses = [];
    const unexpected = [];
    // Route interception precedes Chromium's Fetch Metadata headers. Use a
    // real loopback TLS listener so no browser security headers are forged.
    const server = createServer({key:pem,cert:pem},async (req,res)=>{
      try {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const headers = {...req.headers,'cf-access-jwt-assertion':jwt};
        const response = await app.request(web.origin+req.url,{method:req.method,headers,
          body:chunks.length ? Buffer.concat(chunks) : undefined});
        statuses.push(response.status);
        res.writeHead(response.status,Object.fromEntries(response.headers));
        res.end(await response.text());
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
      if (url.pathname.startsWith('/internal/api/')) return route.continue();
      const file = files.get(url.pathname === '/' ? '/index.html' : url.pathname);
      if (!file) return route.fulfill({status:404});
      return route.fulfill({body:file.code ?? file.source,
        contentType:file.fileName.endsWith('.html')?'text/html':file.fileName.endsWith('.css')?'text/css':'text/javascript'});
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(web.origin);
    const destination = 'https://destination.test/article?keep=1#part';
    await page.getByRole('textbox',{name:'リンク先URL'}).fill(destination);
    await page.getByRole('button',{name:'短縮する'}).click();
    await page.getByText(/短縮URLを作成しました|確認できません|ログインが必要/).first().waitFor();
    assert.deepEqual(statuses,[200,201]);
    const short = await page.getByRole('textbox',{name:'短縮URL',exact:true}).inputValue();
    assert.match(short,/^https:\/\/short\.test\/[a-z0-9]{6}$/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM links').get().n,1);
    const response = await redirect.fetch(new Request(short+'?drop=1'),{CORE_DB:binding});
    assert.equal(response.status,302);
    assert.equal(response.headers.get('Location'),destination);
    assert.deepEqual(unexpected,[]);
    await context.close();
  }
});
