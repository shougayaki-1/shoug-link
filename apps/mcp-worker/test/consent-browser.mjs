// Optional browser acceptance: simulated consent form and local HTTP callback.
// A fake private-use scheme verifies CSP allowance without opening a real app.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {chromium,webkit} from '../../admin-web/node_modules/playwright/index.mjs';
const bind=s=>new Promise(resolve=>s.listen(0,'127.0.0.1',resolve));
let hits=0;
const dest=createServer((q,s)=>{hits++;s.end('fixture callback complete')});
await bind(dest);const callback='http://127.0.0.1:'+dest.address().port+'/callback';
let extra='',target=callback,policy='strict-origin',postOrigin='';
const source=createServer((q,s)=>{
 if(q.method==='POST'){postOrigin=q.headers.origin??'';s.writeHead(303,{Location:target,'Content-Type':'text/html; charset=utf-8'});s.end('fixture');return;}
 s.setHeader('Content-Security-Policy',"default-src 'none'; form-action 'self' "+extra+"; frame-ancestors 'none'; base-uri 'none'");
 s.setHeader('Referrer-Policy',policy);s.setHeader('Content-Type','text/html');s.end('<form method="post"><button>Allow fixture</button></form>');
});
await bind(source);
const host='http://127.0.0.1:'+source.address().port;
try {
 const browser=await chromium.launch({headless:true});
 try {
   // 302 to registered loopback origin, not every loopback listener.
   for(const allowed of [false,true]) {
     target=callback;extra=allowed?new URL(callback).origin:'';policy=allowed?'strict-origin':'no-referrer';
     const page=await browser.newPage();await page.goto(host);
     const before=hits;await page.locator('button').click({noWaitAfter:true});
     try {await page.waitForURL(callback,{timeout:1200});} catch {}
     assert.equal(hits-before,allowed?1:0);
     assert.equal(postOrigin,allowed?host:'null');
     await page.close();
   }
   // Headless Chrome should no longer reject the fixed native scheme via
   // the form-action policy. No OS app launch or real callback is attempted.
   target='org.shoug.fixture:/oauth/callback';extra='org.shoug.fixture:';policy='strict-origin';
   const page=await browser.newPage();let cspBlocked=false;
   page.on('console',event=>{
     if(event.text().includes('form-action')&&/violat|refus|block/i.test(event.text()))cspBlocked=true;
   });
   await page.goto(host);await page.locator('button').click({noWaitAfter:true});
   await page.waitForTimeout(450);
   assert.equal(cspBlocked,false);assert.equal(postOrigin,host);
   await page.close();
 } finally {await browser.close();}
 // WebKit confirms the simulated private-use scheme is not CSP-blocked;
 // the actual custom-scheme delivery is verified separately on device.
 const safari=await webkit.launch({headless:true});
 try{
   target='org.shoug.fixture:/oauth/callback';extra='org.shoug.fixture:';policy='strict-origin';
   const page=await safari.newPage();let cspBlocked=false;
   page.on('console',event=>{if(event.text().includes('form-action')&&/violat|refus|block/i.test(event.text()))cspBlocked=true;});
   await page.goto(host);await page.locator('button').click({noWaitAfter:true});
   await page.waitForTimeout(450);
   assert.equal(cspBlocked,false);assert.equal(postOrigin,host);await page.close();
 }finally{await safari.close();}
 console.log('Consent browser: Chromium exact loopback redirect and Chromium/WebKit fixed fixture scheme CSP PASS (native app launch not tested)');
} finally {source.close();dest.close();}
