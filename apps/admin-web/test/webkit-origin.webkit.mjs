import { openLink, rowCommand } from './ui.mjs';
// Explicit offline WebKit test: node --test test/webkit-origin.webkit.mjs
// Requires prebuilt workspace dependencies and the installed Playwright WebKit.
// Keep outside the Chromium browser glob; no real Access, D1, or remote network.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createHttps } from 'node:https';
import { createServer as createHttp } from 'node:http';
import { connect } from 'node:net';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { webkit } from 'playwright';
import { build } from 'vite';
import { setup, config, getKey, signed } from '../../admin-worker/test/fixture.mjs';
import { createDirectWorker } from '../../admin-worker/dist/direct-assets.js';
import { readWebAssets } from '../../admin-worker/scripts/embed-web.mjs';

test('WebKit signed management: browser-generated Origin, CSRF, and exactly-once CRUD', {timeout:60_000}, async t => {
  const root = fileURLToPath(new URL('../',import.meta.url));
  const outDir = await mkdtemp(join(tmpdir(), 'shoug-webkit-origin-'));
  t.after(() => rm(outDir,{recursive:true,force:true}));
  await build({root,logLevel:'error',build:{outDir,emptyOutDir:false},
    define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"'}});
  const app = createDirectWorker(readWebAssets(outDir));
  const web={...config,audience:'b'.repeat(64)};
  const jwt=await signed({audience:web.audience});
  const {binding,db}=setup(t,{permissions:['links:read','links:create','links:update','links:delete','links:restore']});
  const env={CORE_DB:binding,ADMIN_ORIGIN:web.origin,ACCESS_ISSUER:web.issuer,
    ACCESS_OWNER_SUBJECT:web.ownerSubject,ACCESS_AUDIENCE:config.audience,
    WEB_API_ENABLED:'true',WEB_ACCESS_AUDIENCE:web.audience,
    WEB_CSRF_SECRET:Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('')};
  const forbiddenFetches=[];
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const request=new Request(input,init);
    if (request.url!==web.issuer+'/cdn-cgi/access/certs' || request.method!=='GET') {
      forbiddenFetches.push('blocked');
      throw Error('Unexpected worker fetch');
    }
    return Response.json(getKey.jwks());
  });
  const pem=execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=admin.test','-keyout','-','-out','-'],{stdio:['ignore','pipe','ignore']});
  const observed=[];
  let receiptMode;
  const server=createHttps({key:pem,cert:pem},async(req,res)=>{
    try {
      if(req.headers.host!=='admin.test') {res.writeHead(421).end();return;}
      const chunks=[];
      for await(const chunk of req) chunks.push(chunk);
      // Simulate Access injecting a signed assertion, but leave every browser
      // Origin, Referer, Sec-Fetch-* and Cookie unchanged.
      const headers={...req.headers,'cf-access-jwt-assertion':jwt};
      const request=new Request(web.origin+req.url,{method:req.method,headers,
        body:chunks.length || req.method==='POST' ? Buffer.concat(chunks) : undefined});
      const response=await app.fetch(request,env,{access:{aud:web.audience}});
      if(req.url.startsWith('/internal/api/')) {
        observed.push({method:req.method,path:req.url.split('?')[0],status:response.status,
          origin:req.headers.origin??null,referer:req.headers.referer??null,site:req.headers['sec-fetch-site']??null});
      }
      const outgoing=Object.fromEntries(response.headers);
      if(req.method==='PATCH' && response.status===200 && receiptMode) {
        const mode=receiptMode;receiptMode=undefined;
        assert.equal(outgoing['cache-control'],'no-store, no-transform');
        if(mode==='lost') { res.writeHead(503).end(); return; }
        if(mode==='weak') outgoing.etag='W/'+outgoing.etag;
        if(mode==='missing') delete outgoing.etag;
        if(mode==='wrong') {
          const payload=await response.json();
          res.writeHead(200,outgoing).end(JSON.stringify({...payload,title:'別の編集結果'}));
          return;
        }
      }
      res.writeHead(response.status,outgoing);
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {res.writeHead(500).end();}
  });
  const sockets=new Set();
  function track(socket) {
    sockets.add(socket);
    socket.on('close',()=>sockets.delete(socket));
    socket.on('error',()=>{});
  }
  server.on('connection',track);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  // WebKit has no Chromium host-resolver-rules. CONNECT is strictly local:
  // never resolve a client-supplied hostname or forward another destination.
  const blockedProxy=[];
  const proxy=createHttp((req,res)=>{blockedProxy.push('plain');res.writeHead(403).end();});
  proxy.on('connection',track);
  proxy.on('connect',(req,client,head)=>{
    if(req.url!=='admin.test:443') {blockedProxy.push('other');client.destroy();return;}
    const upstream=connect(server.address().port,'127.0.0.1',()=>{
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if(head.length) upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
    track(upstream);
    upstream.once('error',()=>client.destroy());
    client.once('close',()=>upstream.destroy());
  });
  proxy.listen(0,'127.0.0.1');
  await once(proxy,'listening');
  t.after(()=>{
    for(const socket of sockets) socket.destroy();
    server.close();proxy.close();
  });
  const browser=await webkit.launch({proxy:{server:'http://127.0.0.1:'+proxy.address().port}});
  t.after(()=>browser.close());
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
    serviceWorkers:'block',ignoreHTTPSErrors:true});
  t.after(()=>context.close());
  // Test TLS certificate exception is confined to this context and exact
  // synthetic host; proxy independently rejects all other destinations.
  const unexpected=[];
  await context.route('**/*',async route=>{
    if(new URL(route.request().url()).origin!==web.origin) {
      unexpected.push('blocked');return route.abort();
    }
    return route.continue();
  });
  await context.addCookies([{name:'CF_Authorization',value:jwt,url:web.origin,secure:true,httpOnly:true}]);
  const page=await context.newPage();
  page.setDefaultTimeout(5000);
  assert.equal((await page.goto(web.origin)).status(),200);
  await page.getByText('まだリンクがありません。').waitFor();
  const effects=()=>['links','public_urls','link_versions','audit_logs','outbox_events','idempotency_keys']
    .map(table=>db.prepare('SELECT count(*) AS n FROM '+table).get().n);

  // Reproduce the old request options exactly in genuine browser Fetch.
  const denied=await page.evaluate(async()=>{
    const options={credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'};
    const headers={'X-Shoug-Web':'1'};
    const csrf=await fetch('/internal/api/csrf',{...options,headers});
    const {token}=await csrf.json();
    const result=await fetch('/internal/api/links',{...options,method:'POST',
      headers:{...headers,'X-CSRF-Token':token,'Idempotency-Key':'old-policy-control','Content-Type':'application/json'},
      body:JSON.stringify({destinationUrl:'https://example.test/old-policy'})});
    return [csrf.status,result.status];
  });
  assert.deepEqual(denied,[200,403]);
  const control=observed.filter(r=>r.method==='POST').at(-1);
  assert.equal(control.origin,'null');
  assert.equal(control.referer,null);
  assert.equal(control.site,'same-origin');
  assert.deepEqual(effects(),[0,0,0,0,0,0]);

  // Correct Origin alone is insufficient: the session-bound CSRF proof is
  // mandatory. Do not weaken the backend to make the browser pass.
  const missingCsrf=await page.evaluate(async()=>{
    const result=await fetch('/internal/api/links',{
      credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',referrerPolicy:'strict-origin',
      method:'POST',headers:{'X-Shoug-Web':'1','Idempotency-Key':'missing-csrf-control','Content-Type':'application/json'},
      body:JSON.stringify({destinationUrl:'https://example.test/no-csrf'})});
    return result.status;
  });
  assert.equal(missingCsrf,403);
  assert.equal(observed.filter(r=>r.method==='POST').at(-1).origin,web.origin);
  assert.deepEqual(effects(),[0,0,0,0,0,0]);

  // Exercise current compiled application UI, not a handcrafted positive POST.
  // Synthetic query must never leave the document in a Referer header.
  await page.evaluate(()=>history.replaceState(null,'','/?qa=synthetic-referrer'));
  await page.getByRole('textbox',{name:'リンク先URL'}).fill('https://example.test/created');
  await page.getByRole('button',{name:'短縮する'}).click();
  await page.getByText(/短縮URLを作成しました/).waitFor();
  assert.match(await page.getByRole('textbox',{name:'短縮URL',exact:true}).inputValue(),/^https:\/\/short\.test\/[a-z0-9]{6}$/);
  const row=page.getByRole('listitem').filter({hasText:'short.test/'});
  await row.waitFor();
  assert.deepEqual(effects(),[1,1,1,1,1,1]);
  const dialog=page.getByRole('dialog');
  const editor = await openLink(page, row);
  await editor.getByRole('textbox',{name:'名前'}).fill('WebKit 合成');
  await editor.getByRole('button',{name:'保存',exact:true}).click();
  await row.getByText('WebKit 合成',{exact:true}).waitFor();
  assert.equal(db.prepare('SELECT revision FROM links').get().revision,2);

  await rowCommand(page, row, 'ごみ箱に移動');
  const deletion=page.waitForResponse(r=>r.request().method()==='DELETE' && r.url().includes('/internal/api/links/'));
  await dialog.getByRole('button',{name:'ごみ箱に移動',exact:true}).click();
  assert.equal((await deletion).status(),200);
  await row.waitFor({state:'detached'});
  assert.equal(db.prepare('SELECT status FROM links').get().status,'deleted');
  await page.getByRole('combobox',{name:'状態'}).selectOption('deleted');
  await rowCommand(page, row, '復元');
  const restoration=page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/restore'));
  await dialog.getByRole('button',{name:'復元',exact:true}).click();
  assert.equal((await restoration).status(),200);
  await row.waitFor({state:'detached'});
  assert.deepEqual({...db.prepare('SELECT status,revision FROM links').get()},{status:'active',revision:4});
  assert.deepEqual(effects(),[1,1,4,4,4,4]);
  const writes=observed.filter(r=>r.method!=='GET').slice(2);
  assert.deepEqual(writes.map(r=>[r.method,r.status]),[['POST',201],['PATCH',200],['DELETE',200],['POST',200]]);
  for(const r of writes) {
    assert.equal(r.origin,web.origin);
    assert.equal(r.referer,web.origin+'/');
    assert.equal(r.site,'same-origin');
  }
  assert.ok(observed.filter(r=>r.path==='/internal/api/csrf').every(r=>r.referer===null));
  // Real signed writes still commit once even if a transport strips or
  // weakens the ETag or loses the response. The UI confirms using a fresh
  // regular list read, not a second mutation or a fabricated write token.
  await page.goto(web.origin);
  await row.waitFor();
  const originalSlug = db.prepare('SELECT normalized_slug FROM public_urls').get().normalized_slug;
  for(const mode of ['weak','missing','lost']) {
    const previous=effects(), offset=observed.length;
    await rowCommand(page,row,'編集');
    const name='通信確認 '+mode;
    await editor.getByRole('textbox',{name:'名前'}).fill(name);
    receiptMode=mode;
    await editor.getByRole('button',{name:'保存',exact:true}).click();
    await row.getByText(name,{exact:true}).waitFor();
    await page.getByText('保存済みの変更を確認しました。',{exact:true}).waitFor();
    const actual=observed.slice(offset);
    assert.equal(actual.filter(r=>r.method==='PATCH').length,1);
    assert.equal(actual.filter(r=>r.method==='GET'&&r.path==='/internal/api/links').length,2);
    assert.deepEqual(effects(),previous.map((n,index)=>index<2?n:n+1));
    assert.equal(db.prepare('SELECT normalized_slug FROM public_urls').get().normalized_slug,originalSlug);
    assert.equal(db.prepare('SELECT title FROM links').get().title,name);
  }
  // A complete but contradictory receipt is not a missing receipt.
  // Even when a server-side write occurred, do not mask the mismatch.
  await rowCommand(page,row,'編集');
  await editor.getByRole('textbox',{name:'名前'}).fill('不一致の応答');
  receiptMode='wrong';
  const offset=observed.length;
  await editor.getByRole('button',{name:'保存',exact:true}).click();
  await editor.getByText(/変更結果を確認できません/).waitFor();
  const actual=observed.slice(offset);
  assert.equal(actual.filter(r=>r.method==='PATCH').length,1);
  assert.equal(actual.filter(r=>r.method==='GET'&&r.path==='/internal/api/links').length,0);
  assert.equal(db.prepare('SELECT title FROM links').get().title,'不一致の応答');
  assert.equal(await editor.getByRole('textbox',{name:'名前'}).isEditable(),false);
  await editor.getByRole('button',{name:'一覧を再取得'}).click();
  await row.getByText('不一致の応答',{exact:true}).waitFor();
  assert.deepEqual(forbiddenFetches,[]);
  assert.deepEqual(unexpected,[]);
  assert.deepEqual(blockedProxy,[]);
});
