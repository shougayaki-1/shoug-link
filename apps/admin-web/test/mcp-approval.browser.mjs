import assert from 'node:assert/strict';
import test from 'node:test';
import {createServer as createHttps} from 'node:https';
import {createServer as createHttp} from 'node:http';
import {connect} from 'node:net';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium,webkit} from 'playwright';
import {build} from 'vite';
import {setup,config,actorId,getKey,signed} from '../../admin-worker/test/fixture.mjs';
import {createDirectWorker} from '../../admin-worker/dist/direct-assets.js';
import {proposeLinkChange} from '../../admin-worker/dist/mcp-approvals.js';
import {readWebAssets} from '../../admin-worker/scripts/embed-web.mjs';

test('owner approval page applies the exact proposal and reconciles a lost reply', {timeout:60_000}, async t=>{
  const root=fileURLToPath(new URL('../',import.meta.url)),outDir=await mkdtemp(join(tmpdir(),'shoug-approval-browser-'));
  t.after(()=>rm(outDir,{recursive:true,force:true}));
  await build({root,logLevel:'error',envFile:false,build:{outDir,emptyOutDir:false},define:{
    'import.meta.env.VITE_WEB_API_ENABLED':'"true"','import.meta.env.VITE_MCP_APPROVALS_ENABLED':'"true"'}});
  const app=createDirectWorker(readWebAssets(outDir)),web={...config,audience:'b'.repeat(64)},resource='https://tools.test/mcp';
  const jwt=await signed({audience:web.audience});
  const pem=execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=admin.test','-keyout','-','-out','-'],{stdio:['ignore','pipe','ignore']});
  const blocked=[];
  t.mock.method(globalThis,'fetch',async(input,init)=>{
    const request=new Request(input,init);
    if(request.url!==web.issuer+'/cdn-cgi/access/certs'||request.method!=='GET'){blocked.push('Worker');throw new Error('Unexpected Worker fetch');}
    return Response.json(getKey.jwks());
  });
  const browser=await (process.env.SHOUG_WORKSPACE_BROWSER==='webkit'?webkit:chromium).launch();t.after(()=>browser.close());
  for(const width of [1280,390])await t.test('width '+width,async sub=>{
    const f=setup(sub,{permissions:['links:read','links:create','links:update','links:delete','links:restore']});
    const created=await f.post({destinationUrl:'https://destination.test/old',slug:'synthetic-approval',title:'変更前'});
    assert.equal(created.status,201);const {id}=await created.json();
    const accessOwner={issuer:web.issuer,subject:web.ownerSubject,expiresAtSeconds:Math.floor(Date.now()/1000)+300};
    const create=async(key,revision,change)=>{
      const p=await proposeLinkChange(f.binding,accessOwner,actorId,{adminOrigin:web.origin,resource},{id,revision,idempotencyKey:key,change});
      assert.ok(p.ok);return p.data;
    };
    const proposal=await create('browser-approval-1',1,{kind:'edit',patch:{title:'変更後',destinationUrl:'https://destination.test/new?fixture=only'}});
    const env={CORE_DB:f.binding,ADMIN_ORIGIN:web.origin,ACCESS_ISSUER:web.issuer,ACCESS_OWNER_SUBJECT:web.ownerSubject,
      ACCESS_AUDIENCE:config.audience,WEB_ACCESS_AUDIENCE:web.audience,WEB_API_ENABLED:'true',WEB_CSRF_SECRET:'d'.repeat(64),
      MCP_ENABLED:'true',MCP_AUTH_MODE:'oauth-provider',MCP_ORIGIN:'https://tools.test',MCP_ACCESS_AUDIENCE:'c'.repeat(64),MCP_APPROVALS_ENABLED:'true'};
    let calls=0,lose=width===390;
    const server=createHttps({key:pem,cert:pem},async(req,res)=>{
      try{
        if(req.headers.host!=='admin.test'){res.writeHead(421).end();return;}
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const headers={...req.headers,'cf-access-jwt-assertion':jwt};
        const response=await app.fetch(new Request(web.origin+req.url,{method:req.method,headers,
          body:chunks.length||req.method==='POST'?Buffer.concat(chunks):undefined}),env,{access:{aud:web.audience}});
        if(req.method==='POST'&&req.url.endsWith('/approve')){
          calls++;
          if(lose&&response.status===200){lose=false;res.writeHead(503).end();return;}
        }
        res.writeHead(response.status,Object.fromEntries(response.headers));res.end(Buffer.from(await response.arrayBuffer()));
      }catch{res.writeHead(500).end();}
    });
    const sockets=new Set();function track(s){sockets.add(s);s.on('close',()=>sockets.delete(s));s.on('error',()=>{});}
    server.on('connection',track);server.listen(0,'127.0.0.1');await once(server,'listening');
    const proxy=createHttp((req,res)=>{blocked.push('plain');res.writeHead(403).end();});proxy.on('connection',track);
    proxy.on('connect',(req,client,head)=>{
      if(req.url!=='admin.test:443'){blocked.push('proxy');client.destroy();return;}
      const upstream=connect(server.address().port,'127.0.0.1',()=>{client.write('HTTP/1.1 200 Connection Established\r\n\r\n');if(head.length)upstream.write(head);client.pipe(upstream).pipe(client);});
      track(upstream);upstream.once('error',()=>client.destroy());client.once('close',()=>upstream.destroy());
    });
    proxy.listen(0,'127.0.0.1');await once(proxy,'listening');sub.after(()=>{for(const s of sockets)s.destroy();server.close();proxy.close();});
    const context=await browser.newContext({proxy:{server:'http://127.0.0.1:'+proxy.address().port},viewport:{width,height:844},ignoreHTTPSErrors:true,serviceWorkers:'block'});
    sub.after(()=>context.close());await context.route('**/*',route=>{if(new URL(route.request().url()).origin!==web.origin){blocked.push('browser');return route.abort();}return route.continue();});
    await context.addCookies([{name:'CF_Authorization',value:jwt,url:web.origin,secure:true,httpOnly:true}]);
    const page=await context.newPage();page.setDefaultTimeout(6000);
    assert.equal((await page.goto(proposal.approvalUrl)).status(),200);
    await page.getByRole('button',{name:'承認して実行',exact:true}).waitFor();
    await page.getByText('https://destination.test/old',{exact:true}).waitFor();
    await page.getByText('https://destination.test/new?fixture=only',{exact:true}).waitFor();
    assert.equal(f.db.prepare('SELECT revision FROM links WHERE id=?').get(id).revision,1);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    await page.getByRole('button',{name:'承認して実行',exact:true}).click();
    await page.getByText('変更が完了しました',{exact:true}).waitFor();
    assert.equal(calls,1);assert.equal(f.db.prepare('SELECT title,revision FROM links WHERE id=?').get(id).revision,2);
    assert.equal(f.db.prepare('SELECT title FROM links WHERE id=?').get(id).title,'変更後');
    const reject=await create('browser-approval-2',2,{kind:'trash'});
    assert.equal((await page.goto(reject.approvalUrl)).status(),200);
    await page.getByText('転送を停止してごみ箱に移動します。短縮URLは引き続き予約されます。',{exact:true}).waitFor();
    await page.getByRole('button',{name:'却下',exact:true}).click();await page.getByText('却下しました',{exact:true}).waitFor();
    assert.equal(f.db.prepare('SELECT revision,status FROM links WHERE id=?').get(id).revision,2);
    assert.equal(f.db.prepare('SELECT status FROM links WHERE id=?').get(id).status,'active');
    assert.equal(f.db.prepare('SELECT count(*) AS c FROM pending_actions WHERE payload_json IS NOT NULL').get().c,0);
  });
  assert.deepEqual(blocked,[]);
});
