import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer as createHttps } from 'node:https';
import { createServer as createHttp } from 'node:http';
import { connect } from 'node:net';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { build } from 'vite';
import { setup, config, getKey, signed } from '../../admin-worker/test/fixture.mjs';
import { createDirectWorker } from '../../admin-worker/dist/direct-assets.js';
import { readWebAssets } from '../../admin-worker/scripts/embed-web.mjs';
import { button, openLink, pane } from './ui.mjs';

// Compiled UI with browser-generated security headers, a signed synthetic
// session and a fresh SQLite DB. Use a loopback-only TLS proxy on both engines.
test('edit preserves its draft on definite rejection and its key after an ambiguous write', {timeout:60_000}, async t => {
  const root=fileURLToPath(new URL('../',import.meta.url));
  const outDir=await mkdtemp(join(tmpdir(),'shoug-edit-rejections-'));
  t.after(()=>rm(outDir,{recursive:true,force:true}));
  await build({root,logLevel:'error',envFile:false,build:{outDir,emptyOutDir:false},
    define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"'}});
  const app=createDirectWorker(readWebAssets(outDir));
  const web={...config,audience:'b'.repeat(64)};
  const jwt=await signed({audience:web.audience});
  const pem=execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
    '-subj','/CN=admin.test','-keyout','-','-out','-'],{stdio:['ignore','pipe','ignore']});
  const blocked=[];
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const request=new Request(input,init);
    if(request.url!==web.issuer+'/cdn-cgi/access/certs' || request.method!=='GET') {
      blocked.push('Worker');throw Error('Unexpected Worker fetch');
    }
    return Response.json(getKey.jwks());
  });
  const browser=await (process.env.SHOUG_WORKSPACE_BROWSER==='webkit'?webkit:chromium).launch();
  t.after(()=>browser.close());
  for (const width of [1280,390]) await t.test('width '+width, async sub=>{
    const {binding,db}=setup(sub,{permissions:['links:read','links:create','links:update','links:delete','links:restore']});
    const env={CORE_DB:binding,ADMIN_ORIGIN:web.origin,ACCESS_ISSUER:web.issuer,
      ACCESS_OWNER_SUBJECT:web.ownerSubject,ACCESS_AUDIENCE:config.audience,
      WEB_API_ENABLED:'true',WEB_ACCESS_AUDIENCE:web.audience,
      WEB_CSRF_SECRET:Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('')};
    const requests=[],patchKeys=[];
    let csrfFailure,patchFailure,readUnavailable=false;
    const server=createHttps({key:pem,cert:pem},async(req,res)=>{
      try {
        if(req.headers.host!=='admin.test') {res.writeHead(421).end();return;}
        const chunks=[];
        for await(const chunk of req) chunks.push(chunk);
        if(req.url.startsWith('/internal/api/')) requests.push([req.method,req.url]);
        if(req.method==='GET' && req.url.startsWith('/internal/api/links') && readUnavailable) {
          // No authoritative read can settle an ambiguous receipt in this
          // scenario, even if a newer client attempts reconciliation.
          res.writeHead(503,{'Content-Type':'application/problem+json'}).end('{}');return;
        }
        if(req.method==='GET' && req.url==='/internal/api/csrf' && csrfFailure) {
          if(csrfFailure==='invalid') {res.writeHead(200,{'Content-Type':'application/json'}).end('{"token":"invalid"}');return;}
          res.writeHead(csrfFailure,{'Content-Type':'application/problem+json'}).end('{}');return;
        }
        if(req.method==='PATCH') {
          patchKeys.push(req.headers['idempotency-key']);
          if(patchFailure===413) {
            // Normally rejected locally. Exercise the explicit server
            // problem too, in case of a deployment-size mismatch.
            res.writeHead(413,{'Content-Type':'application/problem+json'})
              .end(JSON.stringify({code:'body_too_large',status:413}));return;
          }
        }
        const headers={...req.headers,'cf-access-jwt-assertion':jwt};
        const request=new Request(web.origin+req.url,{method:req.method,headers,
          body:chunks.length || req.method==='POST' ? Buffer.concat(chunks) : undefined});
        const response=await app.fetch(request,env,{access:{aud:web.audience}});
        if(req.method==='PATCH' && patchFailure==='lost' && response.status===200) {
          // The mutation was committed. Only the reply is lost.
          res.writeHead(503).end();return;
        }
        res.writeHead(response.status,Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } catch {res.writeHead(500).end();}
    });
    const sockets=new Set();
    function track(socket) {
      sockets.add(socket);socket.on('close',()=>sockets.delete(socket));socket.on('error',()=>{});
    }
    server.on('connection',track);
    server.listen(0,'127.0.0.1');await once(server,'listening');
    const proxy=createHttp((req,res)=>{blocked.push('plain');res.writeHead(403).end();});
    proxy.on('connection',track);
    proxy.on('connect',(req,client,head)=>{
      if(req.url!=='admin.test:443') {blocked.push('proxy');client.destroy();return;}
      const upstream=connect(server.address().port,'127.0.0.1',()=>{
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if(head.length) upstream.write(head);
        client.pipe(upstream).pipe(client);
      });
      track(upstream);upstream.once('error',()=>client.destroy());client.once('close',()=>upstream.destroy());
    });
    proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
    sub.after(()=>{for(const socket of sockets)socket.destroy();server.close();proxy.close();});
    const context=await browser.newContext({proxy:{server:'http://127.0.0.1:'+proxy.address().port},
      viewport:{width,height:844},isMobile:width<680,hasTouch:width<680,ignoreHTTPSErrors:true,serviceWorkers:'block'});
    sub.after(()=>context.close());
    await context.route('**/*',route=>{
      if(new URL(route.request().url()).origin!==web.origin) {blocked.push('browser');return route.abort();}
      return route.continue();
    });
    await context.addCookies([{name:'CF_Authorization',value:jwt,url:web.origin,secure:true,httpOnly:true}]);
    const page=await context.newPage();page.setDefaultTimeout(6000);
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    assert.equal((await page.goto(web.origin)).status(),200);
    await page.getByText('まだリンクがありません。').waitFor();
    await page.getByRole('textbox',{name:'リンク先URL'}).fill('https://destination.test/one');
    await button(page,'短縮する').click();
    await page.getByText(/短縮URLを作成しました/).waitFor();
    const row=page.getByRole('listitem').filter({hasText:'short.test/'});
    await row.waitFor();
    const editor=pane(page);
    const title=editor.getByLabel('名前',{exact:true});
    const description=editor.getByLabel('説明',{exact:true});
    const destination=editor.getByLabel('リンク先URL',{exact:true});
    const saved=()=>({...db.prepare('SELECT revision,title,description,destination_url FROM links').get()});
    const proofReads=()=>requests.filter(([method,path])=>method==='GET'&&path==='/internal/api/csrf').length;
    async function successful(name,revision) {
      await button(editor,'保存').click();
      await editor.waitFor({state:'detached'});
      await row.getByText(name,{exact:true}).waitFor();
      assert.equal(saved().title,name);assert.equal(saved().revision,revision);
      await openLink(page,row);
    }
    await openLink(page,row);
    await editor.getByText('説明・タグ・公開期間',{exact:true}).click();
    const before=saved(), reads=proofReads();
    await title.fill('明'.repeat(450));
    await description.fill('文'.repeat(4090));
    await destination.fill('https://destination.test/'+'a'.repeat(3700));
    await button(editor,'保存').click();
    await editor.getByText(/16 KiBを超えています/).waitFor();
    assert.equal(proofReads(),reads);assert.equal(patchKeys.length,0);assert.deepEqual(saved(),before);
    assert.equal(await title.isEditable(),true);assert.equal(await description.isEditable(),true);
    await title.fill('長文を修正');await description.fill('保つ説明');await destination.fill(before.destination_url);
    await successful('長文を修正',2);
    assert.equal(saved().description,'保つ説明');

    // A transient or malformed read-only proof must not send a PATCH
    // or lock the initial draft. The revised form can save immediately.
    let revision=2;
    for(const failure of [503,'invalid']) {
      const previous=saved(), count=patchKeys.length;
      csrfFailure=failure;await title.fill('送信前の下書き');
      await button(editor,'保存').click();
      await editor.getByText(/変更を送信していません/).waitFor();
      assert.equal(await title.inputValue(),'送信前の下書き');assert.equal(await title.isEditable(),true);
      assert.equal(patchKeys.length,count);assert.deepEqual(saved(),previous);
      csrfFailure=undefined;await title.fill('復旧 '+failure);
      await successful('復旧 '+failure,++revision);
      assert.equal(patchKeys.length,count+1);
    }

    const previous=saved(), initialCount=patchKeys.length;
    patchFailure=413;
    await title.fill('サーバー拒否');await button(editor,'保存').click();
    await editor.getByText(/16 KiBを超えています/).waitFor();
    assert.equal(await title.isEditable(),true);assert.deepEqual(saved(),previous);
    patchFailure=undefined;await title.fill('拒否後に修正');
    await successful('拒否後に修正',++revision);
    assert.notEqual(patchKeys[initialCount],patchKeys[initialCount+1]);

    // Neither a later pre-send failure nor an explicit rejection settles
    // an earlier unknown result. Keep the same key and the locked payload.
    readUnavailable=true;patchFailure='lost';
    await title.fill('結果不明');await button(editor,'保存').click();
    const retry=button(editor,'同じ内容で再試行');
    await retry.waitFor();
    const key=patchKeys.at(-1);
    revision++;
    assert.equal(saved().revision,revision);
    csrfFailure=503;const count=patchKeys.length;
    await retry.click();await retry.waitFor();
    assert.equal(await title.isEditable(),false);assert.equal(patchKeys.length,count);
    csrfFailure=undefined;patchFailure=413;
    await retry.click();await retry.waitFor();
    assert.equal(patchKeys.at(-1),key);assert.equal(await title.isEditable(),false);
    assert.equal(saved().revision,revision);
    readUnavailable=false;patchFailure=undefined;await retry.click();
    await editor.waitFor({state:'detached'});await row.getByText('結果不明',{exact:true}).waitFor();
    assert.equal(patchKeys.at(-1),key);assert.equal(saved().revision,revision);
    assert.equal(saved().title,'結果不明');

    // Real authentication/authorization failures retain the existing path.
    for(const failure of [401,403]) {
      await openLink(page,row);csrfFailure=failure;
      const count=patchKeys.length;
      await title.fill('認証を確認する');await button(editor,'保存').click();
      await editor.getByText(/ログイン状態と操作権限を確認/).waitFor();
      assert.equal(await title.isEditable(),false);
      assert.equal(patchKeys.length,count);
      csrfFailure=undefined;await button(editor,'一覧を再取得').click();await editor.waitFor({state:'detached'});
      await row.getByText('結果不明',{exact:true}).waitFor();
    }
    assert.equal(db.prepare('SELECT count(*) n FROM link_versions').get().n,revision);
    assert.deepEqual(errors,[]);assert.deepEqual(blocked,[]);
  });
});
