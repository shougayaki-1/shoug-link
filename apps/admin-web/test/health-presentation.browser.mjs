import assert from 'node:assert/strict';
import {test,before,after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium,webkit} from 'playwright';
import {build} from 'vite';

let browser,files;
before(async()=>{
  const built=await build({root:fileURLToPath(new URL('../',import.meta.url)),logLevel:'error',
    envFile:false,build:{write:false},define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"',
      'import.meta.env.VITE_HEALTH_ENABLED':'"true"'}});
  files=new Map(built.output.map(file=>['/'+file.fileName,file]));
  browser=await (process.env.SHOUG_WORKSPACE_BROWSER==='webkit'?webkit:chromium).launch();
});
after(async()=>browser?.close());

const origin='https://health-ui.test';
const id=n=>'019c181a-0000-7000-8000-'+String(n).padStart(12,'0');
const at='2026-12-28T10:00:00.000Z';
const histories=[
  {id:id(11),result:'unconfirmed',statusCode:403,checkedAt:at,revision:3,attempt:1},
  {id:id(12),result:'broken',statusCode:404,checkedAt:'2026-12-27T10:00:00.000Z',revision:2,attempt:2},
  {id:id(13),result:'unconfirmed',statusCode:404,checkedAt:'2026-12-27T09:59:00.000Z',revision:2,attempt:1},
  {id:id(14),result:'timeout',statusCode:null,checkedAt:'2026-12-26T10:00:00.000Z',revision:1,attempt:1},
  {id:id(15),result:'healthy',statusCode:200,checkedAt:'2026-12-25T10:00:00.000Z',revision:1,attempt:1},
];
const current={linkId:id(1),slug:'test-link',domain:'short.test',status:'unconfirmed',statusCode:403,
  checkedAt:at,consecutiveFailures:0,pending:true,canCheck:false};
const list=[current,{...current,linkId:id(2),slug:'missing-page',status:'broken',statusCode:404,
  consecutiveFailures:2,pending:false},{...current,linkId:id(3),slug:'never-checked',status:'unchecked',
  statusCode:null,checkedAt:null,pending:false}];

for(const width of [1280,320]) test('read health outcomes without initiating checks, width '+width,async t=>{
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block',
    colorScheme:width===320?'dark':'light',isMobile:width===320,hasTouch:width===320,
    timezoneId:'America/Los_Angeles'});
  t.after(()=>context.close());
  const calls=[],unexpected=[];
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(request.method()!=='GET'||url.origin!==origin){unexpected.push(request.method());return route.abort();}
    const path=url.pathname;
    if(path.startsWith('/internal/api/')){
      calls.push(path);
      if(path==='/internal/api/health/links') return route.fulfill({json:{items:list,nextCursor:null}});
      if(path==='/internal/api/links/'+id(1)+'/health') return route.fulfill({json:current});
      if(path==='/internal/api/links/'+id(1)+'/health/checks') return route.fulfill({json:{items:histories,nextCursor:null}});
      unexpected.push(path);return route.abort();
    }
    const file=files.get(request.isNavigationRequest()?'/index.html':path);
    return file?route.fulfill({body:file.code??file.source,
      contentType:file.fileName.endsWith('.html')?'text/html':file.fileName.endsWith('.css')?'text/css':'text/javascript'}):
      route.fulfill({status:404});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(7000);
  const fit=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.goto(origin+'/health');
  await page.getByRole('link',{name:'short.test/test-link の確認履歴'}).waitFor();
  if(width===320)await page.locator('html').evaluate(el=>{el.style.fontSize='125%';});
  const cards=page.getByRole('article');
  assert.equal(await cards.count(),3);
  assert.match(await cards.nth(0).innerText(),/判断保留 · HTTP 403[\s\S]*閲覧が制限[\s\S]*前回の確認結果/);
  assert.match(await cards.nth(1).innerText(),/リンク切れ · HTTP 404[\s\S]*連続 2 回/);
  assert.match(await cards.nth(2).innerText(),/未確認[\s\S]*確認結果はまだありません/);
  await fit();

  await page.getByRole('link',{name:'short.test/test-link の確認履歴'}).click();
  await page.getByRole('region',{name:'過去 90 日の記録'}).waitFor();
  if(width===320)await page.locator('html').evaluate(el=>{el.style.fontSize='125%';});
  const history=page.getByRole('region',{name:'過去 90 日の記録'});
  const entries=history.getByRole('article');
  const summary=page.getByRole('region',{name:'現在表示されている確認結果'});
  assert.match(await summary.innerText(),/判断保留 · HTTP 403[\s\S]*前回の確認結果/);
  assert.match(await history.innerText(),/以前の設定の版も含まれます/);
  assert.equal(await entries.count(),5);
  assert.match(await entries.nth(0).innerText(),/HTTP 403[\s\S]*閲覧が制限[\s\S]*設定の版 3/);
  assert.match(await entries.nth(1).innerText(),/リンク切れ · HTTP 404[\s\S]*続いた結果[\s\S]*試行 2 回目/);
  assert.match(await entries.nth(2).innerText(),/判断保留 · HTTP 404[\s\S]*未確定[\s\S]*試行 1 回目/);
  assert.match(await entries.nth(3).innerText(),/タイムアウト[\s\S]*制限時間/);
  assert.match(await entries.nth(4).innerText(),/正常 · HTTP 200[\s\S]*確認時点/);
  assert.equal(await page.getByRole('button',{name:'今すぐ確認',exact:true}).count(),0);
  await fit();
  await page.getByRole('link',{name:'状態一覧へ'}).click();
  await page.getByRole('link',{name:'short.test/test-link の確認履歴'}).waitFor();
  assert.equal(calls.filter(path=>path==='/internal/api/health/links').length,2);
  assert.equal(calls.length,4);
  assert.deepEqual(unexpected,[]);
});
