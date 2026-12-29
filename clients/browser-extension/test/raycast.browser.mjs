import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { build } from 'vite';
import { verifyResume } from './fixtures/resume.mjs';

// Use this workspace's existing Chromium and React DOM to exercise the sibling
// command's React state. The native host and the API adapter are both replaced.
async function host(t,command) {
  const fake=resolve('test/fixtures/raycast-host.jsx');
  const buildResult=await build({
    configFile:false,envFile:false,publicDir:false,logLevel:'error',
    define:{'process.env.NODE_ENV':'"production"'},
    resolve:{dedupe:['react','react-dom'],alias:[
      {find:'@raycast/api',replacement:fake},{find:/^\.\/client$/,replacement:fake},
    ]},
    build:{write:false,lib:{entry:resolve('../raycast/src/'+command+'.tsx'),formats:['iife'],name:'Client'}},
  });
  const script=[buildResult].flat()[0].output.find(entry=>entry.type==='chunk').code;
  const browser=await chromium.launch({args:['--host-resolver-rules=MAP * ~NOTFOUND']});
  t.after(()=>browser.close());
  const page=await browser.newPage({serviceWorkers:'block'});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    if (route.request().isNavigationRequest() && route.request().url()==='https://fixture.test/')
      return route.fulfill({contentType:'text/html',body:'<main id="app"></main>'});
    errors.push('network');return route.abort();
  });
  await page.goto('https://fixture.test/');
  return {page,errors,script};
}

test('Raycast create restores the selected request without an implicit write or clipboard action',async t=>{
  const {page,errors,script}=await host(t,'create');
  await page.evaluate(()=>{
    const unknown={kind:'error',error:'未確認',uncertain:true};
    const refused={kind:'error',error:'競合',rejected:true};
    window.expectStatus=true;
    window.replies=[{kind:'status',connected:true},unknown,unknown,
      {kind:'created',shortUrl:'https://short.test/demo',hold:true},refused,refused,refused];
  });
  await page.addScriptTag({content:script});
  await page.evaluate(()=>window.renderCreate(window.Client.CreateLink));
  await verifyResume(page);
  assert.deepEqual(await page.evaluate(()=>[window.calls.map(c=>c.kind),window.replies.length,window.copies]),
    [['status',...Array(6).fill('create')],0,[]]);
  assert.deepEqual(errors,[]);
});

test('Raycast favorites discard late results and copy only the chosen URL during its allowed period',async t=>{
  const {page,errors,script}=await host(t,'search');
  const first={id:'one',title:'共通'.repeat(256),site:'site.test',shortUrl:'https://first.test/demo',favorite:true};
  const second={...first,id:'two',shortUrl:'https://second.test/demo'};
  const at=1800000000000;
  const list=(items,cursor=null)=>({kind:'list',items,cursor});
  await page.evaluate(({at,replies})=>{Date.now=()=>at;window.replies=replies;},{at,replies:[
    list([first,second]),{...list([first]),hold:true},list([]),list([],'cursor'),
    {kind:'error',error:'検索の失敗'},list([second]),
    list([{...first,expiresAt:at},{...second,startsAt:at+3600000}]),
    list([{...first,expiresAt:at+3600000}]),
  ]});
  await page.addScriptTag({content:script});
  await page.evaluate(()=>window.renderSearch(window.Client.Search));
  const row=item=>page.getByRole('region',{name:item.shortUrl,exact:true});
  const button=(name,root=page)=>root.getByRole('button',{name,exact:true});
  const input=page.getByRole('searchbox');
  await button('短縮URLをコピー',row(second)).click();
  await button('短縮URLをコピー',row(first)).evaluate(node=>{window.stale=node.invoke;});
  await input.fill('旧');
  assert.equal(await page.getByRole('region').count(),0);
  await page.evaluate(()=>window.stale());
  await page.waitForFunction(()=>typeof window.release==='function');
  await input.fill(second.shortUrl.toUpperCase());
  await button('短縮URLで探す').waitFor();
  await page.evaluate(()=>window.release());
  await button('短縮URLで探す').click();
  await button('続きを探す').click();
  await button('再試行').click();
  await button('短縮URLをコピー',row(second)).click();
  assert.deepEqual(await page.evaluate(()=>window.copies),[second.shortUrl,second.shortUrl]);
  const calls=await page.evaluate(()=>window.calls);
  assert.ok(calls.every(call=>call.favorite));
  assert.deepEqual(calls.slice(-3).map(({kind,shortUrl,cursor})=>[kind,shortUrl,cursor]),
    [undefined,'cursor','cursor'].map(cursor=>['primary',second.shortUrl,cursor]));

  await input.fill('期間');
  await row(first).getByText('期限切れ').waitFor();
  assert.equal(await button('短縮URLをコピー').count(),0);
  await button('開始前のリンクを確認',row(second)).click();
  await button('開始前のURLをコピー').click();
  await input.fill('当日');
  await button('短縮URLをコピー',row(first)).waitFor();
  await page.evaluate(now=>{Date.now=()=>now;},at+3600000);
  await button('短縮URLをコピー',row(first)).click();
  await row(first).getByText('期限切れ').waitFor();
  assert.deepEqual(await page.evaluate(()=>window.copies),[second.shortUrl,second.shortUrl,second.shortUrl]);
  assert.equal(await page.evaluate(()=>window.replies.length),0);
  assert.deepEqual(errors,[]);
});
