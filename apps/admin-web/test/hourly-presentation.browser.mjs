import assert from 'node:assert/strict';
import {test,before,after} from 'node:test';
import {fileURLToPath} from 'node:url';
import {chromium,webkit} from 'playwright';
import {build} from 'vite';

let browser,files;
before(async()=>{
  const built=await build({root:fileURLToPath(new URL('../',import.meta.url)),logLevel:'error',
    envFile:false,build:{write:false},define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"',
      'import.meta.env.VITE_ANALYTICS_ENABLED':'"true"'}});
  files=new Map(built.output.map(file=>['/'+file.fileName,file]));
  browser=await (process.env.SHOUG_WORKSPACE_BROWSER==='webkit'?webkit:chromium).launch();
});
after(async()=>browser?.close());
const origin='https://analysis-ui.test';
const date='2026-12-20';
const DAY=86400000;
const start=Date.parse(date);
const daily=Array.from({length:9},(_,i)=>({date:new Date(start+i*DAY).toISOString().slice(0,10),
  status:'complete',sampled:false,clicks:0,botClicks:0,uniqueEstimate:null}));
const hourly=Array.from({length:9*24},(_,i)=>({hour:new Date(start-9*3600000+i*3600000).toISOString(),
  status:'complete',sampled:false,clicks:0,botClicks:0}));
Object.assign(hourly[1],{status:'partial',sampled:true,clicks:19});
Object.assign(hourly[2],{status:'missing',sampled:null,clicks:null,botClicks:null});
Object.assign(hourly[3],{status:'unrecorded',sampled:null,clicks:null,botClicks:null});
Object.assign(hourly[7*24],{status:'partial',sampled:null,clicks:4});
Object.assign(daily[0],{status:'partial',sampled:true,clicks:19});
Object.assign(daily[7],{status:'partial',sampled:null,clicks:4});
const report={timeZone:'Asia/Tokyo',link:null,daily,hourly,dimension:{name:'country',truncated:false,values:[]}};
for(const width of [1280,320]) test('hourly quality, missing counts and page changes use the same data at '+width,async t=>{
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block',
    colorScheme:width===320?'dark':'light',isMobile:width===320,hasTouch:width===320,timezoneId:'America/Los_Angeles'});
  t.after(()=>context.close());
  const calls=[],outside=[];
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url());
    if(req.method()!=='GET'||url.origin!==origin){outside.push(url.origin);return route.abort();}
    if(url.pathname.startsWith('/internal/api/')){
      calls.push(url.pathname);
      if(url.pathname==='/internal/api/analytics/overview')return route.fulfill({json:report});
      outside.push(url.pathname);return route.abort();
    }
    const item=files.get(req.isNavigationRequest()?'/index.html':url.pathname);
    return item?route.fulfill({body:item.code??item.source,
      contentType:item.fileName.endsWith('.html')?'text/html':item.fileName.endsWith('.css')?'text/css':'text/javascript'}):
      route.fulfill({status:404});
  });
  const page=await context.newPage();
  page.setDefaultTimeout(6500);
  await page.clock.setFixedTime(new Date('2026-12-29T12:00:00+09:00'));
  await page.goto(origin+'/analytics?from='+date+'&through=2026-12-28&hourly=true&dimension=country');
  const disclosure=page.locator('details[data-analytics-disclosure="hourly"]');
  await disclosure.waitFor();
  assert.equal(await disclosure.getAttribute('open'),null);
  const section=page.getByRole('region',{name:'時間帯別の転送数（JST）'});
  assert.equal(await section.count(),0);
  await disclosure.locator('summary').click();
  const matrix=section.getByRole('table',{name:'日付と時間ごとの推定転送数'});
  await matrix.waitFor();
  if(width===320)await page.locator('html').evaluate(el=>el.style.fontSize='125%');
  const button=name=>section.getByRole('button',{name,exact:true});
  const cell=h=>matrix.locator('tbody tr').nth(h).locator('td').first();
  assert.equal(await matrix.locator('tbody tr').count(),24);
  assert.equal(await matrix.getByRole('columnheader').count(),8);
  assert.match(await section.innerText(),/観測 166\/168時間/);
  assert.match(await section.innerText(),/サンプリングを検出 1時間・判定不明 2時間/);
  assert.equal(await cell(0).locator('[data-hour-count]').textContent(),'0');
  assert.match(await cell(0).innerText(),/集計済み/);
  assert.equal(await cell(1).locator('[data-hour-count]').textContent(),'19');
  assert.match(await cell(1).innerText(),/一部のみ・サンプリング/);
  assert.equal(await cell(2).locator('[data-hour-count]').textContent(),'—');
  assert.match(await cell(2).innerText(),/欠測・未観測・サンプリング判定不明/);
  assert.match(await cell(3).innerText(),/未集計・未観測/);
  assert.ok(await button('前の7日').isDisabled());
  await button('次の7日').click();
  assert.equal(await matrix.getByRole('columnheader').count(),3);
  assert.match(await section.innerText(),/2026-12-27 〜 2026-12-28/);
  assert.equal(await cell(0).locator('[data-hour-count]').textContent(),'4');
  assert.match(await cell(0).innerText(),/一部のみ・サンプリング判定不明/);
  assert.match(await section.innerText(),/観測 48\/48時間/);
  assert.ok(await button('次の7日').isDisabled());
  await button('前の7日').click();
  assert.equal(await matrix.getByRole('columnheader').count(),8);
  assert.equal(await cell(1).locator('[data-hour-count]').textContent(),'19');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(calls,['/internal/api/analytics/overview']);
  assert.deepEqual(outside,[]);
});
