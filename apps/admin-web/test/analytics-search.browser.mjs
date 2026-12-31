import { disclose } from './analytics-disclosure.mjs';
import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';
import { build } from 'vite';
import { button } from './ui.mjs';

let browser, assets;
before(async ()=>{
  const result=await build({root:fileURLToPath(new URL('../',import.meta.url)),logLevel:'error',
    envFile:false, build:{write:false}, define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"',
      'import.meta.env.VITE_ANALYTICS_ENABLED':'"true"'}});
  assets=new Map(result.output.map(file=>['/'+file.fileName,file]));
  browser=await (process.env.SHOUG_WORKSPACE_BROWSER==='webkit' ? webkit : chromium).launch();
});
after(async ()=>browser?.close());

const origin='https://admin.test';
const id=n=>'019c181a-0000-7000-8000-'+String(n).padStart(12,'0');
const slug='poster';
const day='2026-01-07';
const quality={date:day,status:'complete',sampled:false};
const period='?from='+day+'&through='+day+'&dimension=device';
const rows=Array.from({length:12},(_,i)=>{
  const n=i+1;
  const host=n===5 ? 'preview'.repeat(8)+'.event5.test' : 'event'+n+'.test';
  const item={id:id(n),slug,revision:1,status:'active',shortUrl:'https://'+host+'/'+slug,
    destinationUrl:'https://private.test/hidden?query='+n,createdAt:day+'T00:00:00.000Z'};
  return {...item,title:n===12 ? '' : '上映会 '+n,description:null,etag:'"sl-'+item.id+'-v1"'};
});

async function open(t,width) {
  const context=await browser.newContext({viewport:{width,height:800},serviceWorkers:'block',
    colorScheme:width===320?'dark':'light',isMobile:width===320,hasTouch:width===320});
  const page=await context.newPage();
  page.setDefaultTimeout(6500);
  const errors=[], paths=[];
  page.on('pageerror',e=>errors.push(e.message));
  t.after(async ()=>{await context.close();assert.deepEqual(errors,[]);});
  const state={paths};
  await context.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if (url.origin!==origin || request.method()!=='GET') {
      errors.push('unexpected request');
      return route.abort();
    }
    if (!url.pathname.startsWith('/internal/api/')) {
      const file=assets.get(request.isNavigationRequest()?'/index.html':url.pathname);
      return file ? route.fulfill({body:file.code??file.source,
        contentType:file.fileName.endsWith('.html')?'text/html':file.fileName.endsWith('.css')?'text/css':'text/javascript'})
        : route.fulfill({status:404});
    }
    const path=url.pathname.slice('/internal/api/'.length);
    paths.push(path+url.search);
    const override=await state.reply?.(path,url);
    if (override) return route.fulfill(override);
    if (path==='links') {
      if (url.searchParams.get('q')==='遅い検索') {
        await state.hold;
        return route.fulfill({json:{items:[{...rows[0],title:'古い結果'}],nextCursor:null}});
      }
      const next=url.searchParams.has('cursor');
      if (next && state.fail) return route.fulfill({status:503});
      const items=next ? rows.slice(10) : rows.slice(0,10);
      return route.fulfill({json:{items,nextCursor:next ? null : 'next'}});
    }
    if (path==='analytics/top-links') return route.fulfill({json:{timeZone:'Asia/Tokyo',daily:[quality],
      links:rows.map(({id,slug})=>({id,slug,clicks:1})),truncated:false}});
    if (path==='analytics/overview' || path.endsWith('/analytics')) {
      const link=path==='analytics/overview' ? null : {id:path.split('/')[1],slug};
      return route.fulfill({json:{timeZone:'Asia/Tokyo',link,hourly:null,
        daily:[{...quality,date:url.searchParams.get('from'),clicks:link ? 1 : 12,botClicks:0,uniqueEstimate:null}],
        dimension:{name:url.searchParams.get('dimension'),values:[],truncated:false}}});
    }
    const row=rows.find(item=>path==='links/'+item.id);
    if (!row) { errors.push(path); return route.abort(); }
    const {title,description,etag,...link}=row;
    return route.fulfill({headers:{ETag:etag},json:state.mismatch ? {...link,id:id(99)} : link});
  });
  await page.goto(origin+'/analytics'+period);
  await page.getByLabel('リンク検索').waitFor();
  return {page,state};
}

async function fits(page) {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.doesNotMatch(await page.locator('body').innerText(),/private\.test|hidden\?query/);
}

for (const width of [1280,320]) test('find the right report across pages and recover the failed cursor at '+width,async t=>{
  const {page,state}=await open(t,width);
  const input=page.getByLabel('リンク検索');
  const hold=Promise.withResolvers();
  state.hold=hold.promise;
  await input.fill('遅い検索');
  const started=page.waitForRequest(request=>new URL(request.url()).searchParams.get('q')==='遅い検索');
  await input.press('Enter');
  await started;
  await input.fill('上映会');
  await button(page,'リンクを探す').click();
  await page.getByText(rows[0].shortUrl,{exact:true}).waitFor();
  hold.resolve();
  assert.equal(await page.getByText('上映会 1',{exact:true}).count(),1);
  await page.getByRole('link',{name:/上映会 2.*event2\.test/}).waitFor();
  if (width===320) await page.locator('html').evaluate(el=>{el.style.fontSize='125%';});
  await fits(page);
  state.fail=true;
  await button(page,'次のページ').click();
  await button(page,'続きを再試行').waitFor();
  assert.ok(await page.getByText('上映会 1',{exact:true}).isVisible());
  state.fail=false;
  await button(page,'続きを再試行').click();
  const heading=page.getByRole('heading',{name:/11〜12件目/});
  await heading.waitFor();
  assert.ok(await heading.evaluate(el=>document.activeElement===el && el.getBoundingClientRect().top>=0));
  assert.ok(await button(page,'次のページ').isDisabled());
  assert.ok(await button(page,'前のページ').isEnabled());
  await page.getByRole('link',{name:rows[11].shortUrl,exact:true}).waitFor();
  await fits(page);
  await button(page,'前のページ').click();
  assert.equal(await page.getByText('古い結果').count(),0);
  await button(page,'次のページ').click();
  const requests=state.paths.filter(path=>path.startsWith('links?'));
  assert.equal(requests.length,4);
  assert.equal(requests[2],requests[3]);
  assert.match(requests[2],/cursor=next/);
  assert.equal(page.url(),origin+'/analytics'+period);
  await page.getByRole('link',{name:/上映会 11.*event11\.test/}).click();
  await page.getByText(rows[10].shortUrl,{exact:true}).waitFor();
  assert.equal(page.url(),origin+'/links/'+id(11)+'/analytics'+period);
  await fits(page);
});

for (const width of [1280,320]) test('return to a fresh candidate page without another history entry at '+width,async t=>{
  const {page,state}=await open(t,width);
  const visit=target=>width===320 ? target.tap() : target.press('Enter');
  const input=page.getByLabel('リンク検索');
  const size=()=>page.evaluate(()=>history.length);
  const before=await size();
  if (width===320) await page.locator('html').evaluate(el=>{el.style.fontSize='125%';});
  await input.fill('上映会');
  await input.press('Enter');
  await button(page,'次のページ').click();
  await visit(page.getByRole('link',{name:/上映会 11.*event11\.test/}));
  await page.getByText(rows[10].shortUrl,{exact:true}).waitFor();
  assert.equal(await size(),before+1);
  assert.ok(await page.getByRole('heading',{level:1}).evaluate(el=>document.activeElement===el));
  const hold=Promise.withResolvers();
  state.reply=async(path,url)=>{
    if (path!=='links' || !url.searchParams.has('cursor')) return;
    await hold.promise;
    return {json:{items:[{...rows[10],title:'変更後の上映会'},rows[11]],nextCursor:null}};
  };
  await visit(page.getByRole('link',{name:'すべてのリンクの分析へ'}));
  await page.getByText('リンクを確認しています。').waitFor();
  assert.equal(await page.getByText(rows[10].shortUrl,{exact:true}).count(),0);
  hold.resolve();
  const refreshed=page.getByRole('link',{name:/変更後の上映会.*event11\.test/});
  await refreshed.waitFor();
  await page.getByRole('heading',{name:/前回の続き（2件）/}).waitFor();
  assert.equal(await input.inputValue(),'上映会');
  assert.equal(await size(),before+1);
  assert.equal(page.url(),origin+'/analytics'+period);
  assert.ok(await refreshed.evaluate(el=>document.activeElement===el && el.getBoundingClientRect().top>=0 &&
    el.getBoundingClientRect().top<innerHeight));
  const pages=state.paths.filter(path=>path.startsWith('links?'));
  assert.equal(pages.length,3);
  assert.equal(pages[1],pages[2]);
  assert.equal(await page.evaluate(()=>history.state),null);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage])),/上映会|event11|cursor/);
  await page.goForward();
  await page.getByText(rows[10].shortUrl,{exact:true}).waitFor();
  await page.goBack();
  await refreshed.waitFor();
  assert.ok(await refreshed.evaluate(el=>document.activeElement===el));
  await button(page,'前のページ').click();
  await page.getByRole('link',{name:/上映会 2.*event2\.test/}).waitFor();
  await button(page,'2件を比較').click();
  await selected(page,2).check();
  await button(page,'次のページ').click();
  await selected(page,11).check();
  await button(page,'比較する').click();
  await button(page,'比較した2件をJSONで保存').waitFor();
  await button(page,'比較対象を変更').click();
  assert.ok(await selected(page,11).isChecked());
  assert.ok(await button(page,'比較結果へ').isEnabled());
  assert.equal(await size(),before+1);
  await fits(page);
  await page.reload();
  assert.equal(await input.inputValue(),'');
  assert.equal(await comparison(page).count(),0);
});

test('leaving a denied report or retrying a denied return forgets the search',async t=>{
  const {page,state}=await open(t,320);
  const input=page.getByLabel('リンク検索');
  for (const status of [401,403]) {
    await input.fill('上映会');
    await input.press('Enter');
    const item=page.getByRole('link',{name:/上映会 1.*event1\.test/});
    await item.waitFor();
    if (status===401) state.reply=path=>path===reportPath(1) ? {status} : undefined;
    await item.click();
    if (status===401) await page.getByText(/ログインの有効期限/).waitFor();
    else {
      await page.getByText(rows[0].shortUrl,{exact:true}).waitFor();
      state.reply=path=>path==='links' ? {status} : undefined;
    }
    await page.goBack();
    if (status===403) {
      await page.getByText(/権限がありません/).waitFor();
      assert.doesNotMatch(await page.locator('body').innerText(),/上映会|event1|poster/);
      await button(page,'再試行').click();
    }
    state.reply=undefined;
    assert.equal(await input.inputValue(),'');
    assert.equal(await item.count(),0);
  }
  assert.equal(state.paths.filter(path=>path.startsWith('links?')).length,3);
});

test('a changed return page restarts at the beginning and typing cancels a delayed return',async t=>{
  const {page,state}=await open(t,320);
  const input=page.getByLabel('リンク検索');
  await input.fill('上映会');
  await input.press('Enter');
  await button(page,'次のページ').click();
  await page.getByRole('link',{name:/上映会 11.*event11\.test/}).click();
  await page.getByText(rows[10].shortUrl,{exact:true}).waitFor();
  state.reply=(path,url)=>path==='links' && url.searchParams.has('cursor') ?
    {json:{items:rows.slice(11),nextCursor:null}} : undefined;
  await page.goBack();
  await page.getByText(/検索結果が変わりました/).waitFor();
  assert.equal(await page.getByText(rows[11].shortUrl,{exact:true}).count(),0);
  await button(page,'再試行').click();
  await page.getByRole('link',{name:/上映会 1.*event1\.test/}).click();
  await page.getByText(rows[0].shortUrl,{exact:true}).waitFor();
  const wait=Promise.withResolvers();
  state.reply=async path=>{if (path==='links') await wait.promise;};
  await page.goBack();
  await page.getByText('リンクを確認しています。').waitFor();
  await input.fill('別の検索');
  wait.resolve();
  await input.press('End');
  await input.press('1');
  assert.equal(await input.inputValue(),'別の検索1');
  assert.equal(await page.getByText(rows[0].shortUrl,{exact:true}).count(),0);
});

test('return from a ranked link follows its current rank and does not repeat its URL lookup',async t=>{
  const {page,state}=await open(t,320);
  await page.getByLabel('リンク検索').fill('上映会');
  await button(page,'転送数の上位を表示').click();
  await page.getByRole('link',{name:/^12位/}).click();
  await page.getByText(rows[11].shortUrl,{exact:true}).waitFor();
  state.reply=path=>path==='analytics/top-links' ? {json:{timeZone:'Asia/Tokyo',daily:[quality],
    links:[{id:id(12),slug,clicks:6}],truncated:false}} : undefined;
  await page.goBack();
  const first=page.getByRole('link',{name:/^1位.*6件/});
  await first.waitFor();
  assert.ok(await first.evaluate(el=>document.activeElement===el));
  await page.getByText(/検索語では絞り込みません/).waitFor();
  assert.equal(await page.getByText(rows[11].shortUrl,{exact:true}).count(),0);
  assert.deepEqual(state.paths.filter(path=>path.startsWith('links/') && !path.includes('?')),['links/'+id(12)]);
});

test('ranking resolves only requested URLs and does not substitute another link',async t=>{
  const {page,state}=await open(t,320);
  await button(page,'転送数の上位を表示').click();
  await page.getByText(/同じ短縮名/).waitFor();
  await button(page,'12位の主URLを確認').waitFor();
  assert.equal(state.paths.length,2);
  state.mismatch=true;
  await button(page,'2位の主URLを確認').click();
  await page.getByText(/主URLを確認できません/).waitFor();
  assert.equal(await page.getByText(rows[1].shortUrl).count(),0);
  state.mismatch=false;
  await button(page,'2位の主URLを再確認').click();
  await page.getByText(rows[1].shortUrl,{exact:true}).waitFor();
  assert.deepEqual(state.paths.slice(2),['links/'+id(2),'links/'+id(2)]);
  await fits(page);
  await page.getByLabel('リンク検索').fill('別のリンク');
  assert.equal(await page.getByText(rows[1].shortUrl).count(),0);
});

test('changing the report filters cancels a pending search',async t=>{
  const {page,state}=await open(t,1280);
  const hold=Promise.withResolvers();
  state.hold=hold.promise;
  await page.getByLabel('リンク検索').fill('遅い検索');
  const started=page.waitForRequest(request=>new URL(request.url()).searchParams.get('q')==='遅い検索');
  await button(page,'リンクを探す').click();
  await started;
  await disclose(page,'options');
  await page.getByRole('combobox',{name:'内訳',exact:true}).selectOption('os');
  await button(page,'分析を更新').click();
  await page.getByText('OS別の推定転送数',{exact:true}).waitFor();
  hold.resolve();
  assert.equal(await page.getByLabel('リンク検索').inputValue(),'');
  assert.equal(await page.getByText('古い結果').count(),0);
  assert.doesNotMatch(page.url(),/q=/);
});

test('one primary URL check serves the individual report and its download, including a deleted link',async t=>{
  const {page,state}=await open(t,320);
  const download=async name=>{
    await disclose(page,'export');
    const saving=page.waitForEvent('download');
    await button(page,name).click();
    const file=await saving;
    const bytes=await readFile(await file.path(),'utf8');
    assert.doesNotMatch(bytes,/event5\.test|preview|private\.test|shortUrl|destination|title/);
    return {filename:file.suggestedFilename(),report:JSON.parse(bytes).current};
  };
  const overview=await download('表示中の分析をJSONで保存');
  assert.equal(overview.filename,'analytics-'+day+'-'+day+'.json');
  assert.equal(overview.report.link,null);
  const path='links/'+id(5);
  const hold=Promise.withResolvers();
  state.reply=async key=>{
    if (key!==path) return;
    await hold.promise;
    return {status:503};
  };
  await button(page,'転送数の上位を表示').click();
  await page.getByRole('link',{name:/^5位.*poster/}).click();
  await page.locator('html').evaluate(el=>{el.style.fontSize='125%';});
  await disclose(page,'export');
  const normal=button(page,'個別の分析をJSONで保存');
  await page.getByText(/主URLを確認中です。確認後に保存/).waitFor();
  assert.ok(await normal.isDisabled());
  hold.resolve();
  await page.getByText(/主URLは未確認/).waitFor();
  await disclose(page,'options');
  await page.getByLabel('開始日').fill('2026-01-06');
  await page.getByRole('combobox',{name:'内訳'}).selectOption('browser');
  await page.getByText(/設定は未適用/).waitFor();
  const target=await button(page,'このIDの分析をJSONで保存').evaluate(el=>
    document.getElementById(el.getAttribute('aria-describedby')).textContent);
  assert.match(target,/保存対象.*個別.*2026-01-07（JST）・端末別/);
  assert.ok(target.includes(id(5)) && target.includes('/poster'));
  const fallback=await download('このIDの分析をJSONで保存');
  assert.deepEqual(fallback.report.link,{id:id(5),slug});
  assert.equal(fallback.filename,'analytics-link-'+day+'-'+day+'.json');
  await fits(page);
  const {title,description,etag,...row}=rows[4];
  state.reply=key=>key===path ? {headers:{ETag:etag},json:{...row,status:'deleted'}} : undefined;
  await button(page,'保存対象の主URLを再確認').click();
  await page.getByText(row.shortUrl,{exact:true}).waitFor();
  await page.getByText('主URL　'+row.shortUrl,{exact:true}).waitFor();
  assert.deepEqual(await download('個別の分析をJSONで保存'),fallback);
  assert.deepEqual(state.paths.filter(key=>key===path),[path,path]);
  await fits(page);
});

test('an invalid primary URL never labels the file and a denied retry removes the download',async t=>{
  const {page,state}=await open(t,1280);
  state.mismatch=true;
  await page.goto(origin+'/links/'+id(2)+'/analytics'+period);
  await disclose(page,'export');
  await button(page,'このIDの分析をJSONで保存').waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(),/event2\.test/);
  state.reply=key=>key==='links/'+id(2) ? {status:403} : undefined;
  await button(page,'主URLを再確認').click();
  await page.getByText(/権限がありません/).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(),/poster|リンクID|JSONで保存/);
});

const selected=(page,n)=>page.getByRole('checkbox',{name:new RegExp('event'+n+'\\.test')});
const comparison=page=>page.getByRole('region',{name:'2件のリンクの比較'});
const counts=(page,name)=>comparison(page).getByRole('row',{name}).getByRole('cell').allTextContents();
const reportPath=n=>'links/'+id(n)+'/analytics';
function reply(n,clicks,values=[]) {
  return {json:{timeZone:'Asia/Tokyo',link:{id:id(n),slug},hourly:null,
    daily:[{...quality,clicks,sampled:clicks===null ? null : true,status:clicks===null?'missing':'complete',
      botClicks:clicks===null ? null : 0,uniqueEstimate:null}],
    dimension:{name:'device',values,truncated:false}}};
}

async function choose(page,n=1) {
  await page.getByLabel('リンク検索').fill('上映会');
  await button(page,'リンクを探す').click();
  await page.getByText('上映会 1',{exact:true}).waitFor();
  await button(page,'2件を比較').click();
  await selected(page,n).check();
}

for (const width of [1280,320]) test('compare across pages, retry one side and reset when dates change at '+width,async t=>{
  const {page,state}=await open(t,width);
  let failure=true;
  state.reply=path=>{
    if (path===reportPath(5)) return reply(5,null);
    if (path===reportPath(11)) return failure ? {status:503} : reply(11,7,[{value:'mobile',clicks:7}]);
  };
  if (width===320) await page.locator('html').evaluate(el=>{el.style.fontSize='125%';});
  await choose(page,5);
  await button(page,'次のページ').click();
  await selected(page,11).check();
  assert.ok(await selected(page,12).isDisabled());
  await button(page,'比較する').click();
  await button(page,'Bを再試行').waitFor();
  const save=button(page,'比較した2件をJSONで保存');
  assert.equal(await save.count(),0);
  await fits(page);
  failure=false;
  await button(page,'Bを再試行').click();
  const report=comparison(page);
  await report.getByText('モバイル',{exact:true}).waitFor();
  await report.getByText('Aに表示できる端末別の内訳はありません。',{exact:true}).waitFor();
  assert.deepEqual(await counts(page,/推定転送（件）/),['—','7']);
  assert.deepEqual(await counts(page,/推定ボット/),['—','0']);
  assert.deepEqual(await counts(page,/サンプリング検出/),['—','1']);
  assert.deepEqual(await counts(page,/サンプリング判定不明/),['1','0']);
  assert.deepEqual(await counts(page,/モバイル/),['—','7']);
  assert.deepEqual(state.paths.filter(path=>path.includes('/analytics?')),
    [5,11,11].map(n=>reportPath(n)+period));
  assert.ok(await report.evaluate(el=>[el,...el.querySelectorAll('table,td,th')].every(row=>row.scrollWidth<=row.clientWidth+1)));
  assert.equal(page.url(),origin+'/analytics'+period);
  await fits(page);
  const downloading=page.waitForEvent('download');
  await save.click();
  const download=await downloading;
  assert.equal(download.suggestedFilename(),'analytics-comparison-'+day+'-'+day+'.json');
  const bytes=await readFile(await download.path(),'utf8');
  assert.doesNotMatch(bytes,/上映会|private\.test|event5\.test|event11\.test|destination|shortUrl|title|previous|current/);
  const data=JSON.parse(bytes);
  assert.equal(data.scope,'comparison');
  assert.equal(data.estimated,true);
  assert.equal(data.comparison.A.link.id,id(5));
  assert.equal(data.comparison.B.link.id,id(11));
  assert.equal(data.comparison.A.daily[0].clicks,null);
  assert.equal(data.comparison.B.daily[0].clicks,7);
  assert.equal(data.comparison.B.daily[0].botClicks,0);
  await disclose(page,'export');
  await button(page,'全体の分析をJSONで保存').waitFor();
  await disclose(page,'options');
  await page.getByLabel('開始日').fill('2026-01-06');
  await page.getByLabel('終了日').fill('2026-01-06');
  await page.getByText(/設定は未適用です/).waitFor();
  await report.getByText(/2026-01-07 〜 2026-01-07/).waitFor();
  await button(page,'分析を更新').click();
  await button(page,'2件を比較').waitFor();
  assert.equal(await comparison(page).count(),0);
  assert.equal(await save.count(),0);
  assert.equal(await page.getByText(rows[10].shortUrl).count(),0);
});

test('changing either selection drops pending data and losing access clears the report',async t=>{
  const {page,state}=await open(t,320);
  const gate=Promise.withResolvers();
  state.reply=async path=>{
    if (path===reportPath(2)) {await gate.promise;return reply(2,999);}
    if (path===reportPath(3)) return reply(3,8);
  };
  await choose(page);
  await selected(page,2).check();
  const started=page.waitForRequest(request=>new URL(request.url()).pathname.endsWith(reportPath(2)));
  await button(page,'比較する').click();
  await started;
  await button(page,'Bを外す').click();
  assert.equal(await comparison(page).count(),0);
  await page.getByLabel('リンク検索').fill('poster');
  await button(page,'リンクを探す').click();
  await selected(page,3).check();
  assert.ok(await selected(page,1).isChecked());
  await button(page,'比較する').click();
  await comparison(page).getByText('8',{exact:true}).waitFor();
  gate.resolve();
  assert.deepEqual(await counts(page,/推定転送（件）/),['1','8']);
  state.reply=path=>path==='links'?{status:403}:undefined;
  await page.getByLabel('リンク検索').fill('表示不可');
  await button(page,'リンクを探す').click();
  await page.getByText(/権限がありません/).waitFor();
  assert.equal(await comparison(page).count(),0);
  assert.doesNotMatch(await page.locator('body').innerText(),/poster|上映会|999|12 件/);
  await button(page,'再試行').click();
  await button(page,'2件を比較').waitFor();
  assert.equal(await page.getByLabel('リンク検索').inputValue(),'');
});

test('wrong report identity cannot fill a slot and a missing target clears both slots',async t=>{
  const {page,state}=await open(t,320);
  state.reply=path=>path===reportPath(2) ? reply(1,999) : undefined;
  await choose(page);
  await selected(page,2).check();
  await button(page,'比較する').click();
  await button(page,'Bを再試行').waitFor();
  assert.equal(await page.getByText('999').count(),0);
  state.reply=path=>path===reportPath(2) ? {status:404} : undefined;
  await button(page,'Bを再試行').click();
  await page.getByText(/対象のリンクを確認できません/).waitFor();
  assert.equal(await comparison(page).count(),0);
  assert.doesNotMatch(await page.locator('body').innerText(),/poster|上映会|12 件/);
});

test('a forbidden retry removes the already visible side and both selected names',async t=>{
  const {page,state}=await open(t,320);
  state.reply=path=>path===reportPath(2) ? {status:503} : path===reportPath(1) ? reply(1,42) : undefined;
  await choose(page);
  await selected(page,2).check();
  await button(page,'比較する').click();
  await comparison(page).getByText('42',{exact:true}).waitFor();
  state.reply=path=>path===reportPath(2) ? {status:403} : undefined;
  await button(page,'Bを再試行').click();
  await page.getByText(/権限がありません/).waitFor();
  assert.equal(await comparison(page).count(),0);
  assert.doesNotMatch(await page.locator('body').innerText(),/poster|上映会|42|12 件/);
});

test('two complete days can have different observed days for the selected links', async t=>{
  const {page,state}=await open(t,320);
  const date='2026-01-06';
  state.reply=path=>{
    if (!path.endsWith('/analytics') && path!=='analytics/overview') return;
    const n=path===reportPath(1) ? 1 : path===reportPath(2) ? 2 : null;
    const first=n===1 ? null : 2;
    const last=n===1 ? 7 : n===2 ? 6 : 13;
    return {json:{timeZone:'Asia/Tokyo',link:n ? {id:id(n),slug} : null,hourly:null,
      daily:[{...quality,date,clicks:first,botClicks:first===null ? null : 0,sampled:true,uniqueEstimate:null},
        {...quality,clicks:last,botClicks:0,uniqueEstimate:null}],
      dimension:{name:'device',values:[],truncated:false}}};
  };
  await disclose(page,'options');
  await page.getByLabel('開始日').fill(date);
  await button(page,'分析を更新').click();
  await page.getByText('15 件',{exact:true}).waitFor();
  await choose(page);
  await selected(page,2).check();
  await button(page,'比較する').click();
  await comparison(page).getByText(/AとBで転送数を観測できた日が異なります/).waitFor();
  assert.deepEqual(await counts(page,/推定転送（件）/),['7','8']);
  assert.deepEqual(await counts(page,/観測できた日数/),['1','2']);
  assert.deepEqual(await counts(page,/欠測・未集計/),['0','0']);
  assert.deepEqual(await counts(page,/サンプリング検出/),['1','1']);
  await comparison(page).getByText('A・Bに表示できる端末別の内訳はありません。',{exact:true}).waitFor();
  await fits(page);
});

test('partial-day bot zeros agree across daily rows, comparison and saved data',async t=>{
  const {page,state}=await open(t,320);
  state.reply=path=>{
    const n=path===reportPath(1) ? 1 : path===reportPath(2) ? 2 : null;
    if (!n && path!=='analytics/overview') return;
    const clicks=n===1 ? 7 : n===2 ? 3 : 10;
    const {json}=reply(n,clicks,[{value:'mobile',clicks}]);
    if (!n) json.link=null;
    Object.assign(json.daily[0],{status:'partial',sampled:false});
    return {json};
  };
  await page.reload();
  await disclose(page,'daily');
  await page.getByText(/一部のみ集計した日の0件/).waitFor();
  const daily=page.getByRole('table',{name:'期間別の転送数と集計の状態'});
  assert.deepEqual(await daily.getByRole('cell').allTextContents(),['10','0']);
  await choose(page);
  await selected(page,2).check();
  await button(page,'比較する').click();
  const save=button(page,'比較した2件をJSONで保存');
  await save.waitFor();
  assert.deepEqual(await counts(page,/推定転送（件）/),['7','3']);
  assert.deepEqual(await counts(page,/推定ボット/),['0','0']);
  assert.deepEqual(await counts(page,/一部のみ・欠測/),['1','1']);
  const downloading=page.waitForEvent('download');
  await save.click();
  const {comparison:pair}=JSON.parse(await readFile(await (await downloading).path(),'utf8'));
  assert.deepEqual([pair.A,pair.B].map(report=>report.daily[0].botClicks),[0,0]);
  await fits(page);
});

test('returning to search while loading keeps the next keystroke and honors an ended comparison',async t=>{
  const {page,state}=await open(t,320);
  await choose(page);
  const gate=Promise.withResolvers();
  state.reply=async path=>{
    if (path!=='links') return;
    await gate.promise;
    return {json:{items:[{...rows[0],title:'変更後',revision:2,etag:'"sl-'+id(1)+'-v2"'}],nextCursor:null}};
  };
  const input=page.getByLabel('リンク検索');
  await input.fill('poster');
  const sent=page.waitForRequest(request=>new URL(request.url()).searchParams.get('q')==='poster');
  try {
    await button(page,'リンクを探す').click();
    await sent;
    await button(page,'比較を終了').click();
    await input.click();
  } finally { gate.resolve(); }
  await page.getByText('変更後',{exact:true}).waitFor();
  assert.equal(await page.getByText(/検索結果が変わりました/).count(),0);
  assert.ok(await input.evaluate(el=>document.activeElement===el));
  await page.keyboard.press('End');
  await page.keyboard.type('X');
  assert.equal(await input.inputValue(),'posterX');
});

test('a long title cannot push the keyboard target for the comparison below the phone viewport',async t=>{
  const {page,state}=await open(t,320);
  const items=rows.slice(0,2).map((row,index)=>({...row,title:'あ'.repeat(500)+(index+1)}));
  state.reply=path=>path==='links' ? {json:{items,nextCursor:null}} : undefined;
  await page.locator('html').evaluate(el=>{el.style.fontSize='125%';});
  await page.getByLabel('リンク検索').fill('あ');
  await button(page,'リンクを探す').click();
  await page.getByText(items[0].shortUrl,{exact:true}).waitFor();
  await button(page,'2件を比較').click();
  await selected(page,1).press('Space');
  await selected(page,2).press('Space');
  assert.ok(await button(page,'比較する').evaluate(el=>{
    const box=el.getBoundingClientRect();
    return document.activeElement===el && box.top>=-1 && box.bottom<=innerHeight+1;
  }));
  await page.keyboard.press('Enter');
  await comparison(page).waitFor();
  await fits(page);
});

test('a delayed URL for a higher-ranked link cannot scroll back over the latest request',async t=>{
  const {page,state}=await open(t,320);
  const first=Promise.withResolvers(),last=Promise.withResolvers();
  state.reply=async path=>{
    if (path==='links/'+id(1)) await first.promise;
    if (path==='links/'+id(12)) await last.promise;
  };
  await button(page,'転送数の上位を表示').click();
  try {
    await button(page,'1位の主URLを確認').click();
    await button(page,'12位の主URLを確認').click();
    first.resolve();
    await page.getByText(rows[0].shortUrl,{exact:true}).waitFor();
    last.resolve();
    const low=page.getByText(rows[11].shortUrl,{exact:true});
    await low.waitFor();
    const box=await low.boundingBox();
    assert.ok(box.y>=-1 && box.y+box.height<=page.viewportSize().height+1);
  } finally {
    first.resolve();
    last.resolve();
  }
});

for (const width of [320,1280]) test('read prior-period trends and categories without new requests at '+width,async t=>{
  const {page,state}=await open(t,width);
  if (width===320) await page.locator('html').evaluate(el=>{el.style.fontSize='125%';});
  const start='2026-05-31',end='2026-06-04',previous='2026-05-26';
  state.reply=(path,url)=>{
    if (path!=='analytics/overview') return;
    const from=url.searchParams.get('from');
    const now=from===start;
    assert.ok(now || from===previous);
    const counts=now?[0,1,2,3,4]:[null,10,4,4,2];
    const daily=counts.map((n,i)=>({
      date:new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10),
      clicks:n,botClicks:n===null?null:0,uniqueEstimate:null,status:n===null?'missing':'complete',sampled:n===null?null:false,
    }));
    const values=now?[{value:'desktop',clicks:10},{value:'mobile',clicks:0}]:
      [{value:'tablet',clicks:20},{value:'desktop',clicks:0}];
    return {json:{timeZone:'Asia/Tokyo',daily,link:null,hourly:null,dimension:{name:'device',truncated:!now,values}}};
  };
  await disclose(page,'options');
  await page.getByLabel('開始日').fill(start);
  await page.getByLabel('終了日').fill(end);
  await page.getByLabel('前の同期間と比較').check();
  const count=state.paths.length;
  await button(page,'分析を更新').click();
  await disclose(page,'daily');
  const trend=page.getByRole('table',{name:'前の同期間と比べた転送数の推移'});
  await trend.waitFor();
  assert.equal(await trend.locator('tbody tr').count(),5);
  const first=trend.getByRole('row',{name:/^1日目/});
  assert.match(await first.getByRole('cell').nth(0).innerText(),/0 件/);
  assert.match(await first.getByRole('cell').nth(1).innerText(),/—[\s\S]*欠測・サンプリング判定不明[\s\S]*0\/1日/);
  await button(page,'月別').click();
  assert.equal(await trend.locator('tbody tr').count(),2);
  const aligned=trend.getByRole('row',{name:/^2〜5日目/}).getByRole('cell');
  assert.match(await aligned.nth(0).innerText(),/2026-06-01 〜 2026-06-04[\s\S]*10 件/);
  assert.match(await aligned.nth(1).innerText(),/2026-05-27 〜 2026-05-30[\s\S]*20 件/);
  const bars=await aligned.locator('[aria-hidden=true]').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().width));
  assert.equal(bars.length,2);
  assert.ok(Math.abs(bars[0]*2-bars[1])<=2,'both periods must use the same bar scale');
  const categories=page.getByRole('table',{name:'端末別の推定転送数'});
  assert.deepEqual(await categories.getByRole('row',{name:/パソコン/}).getByRole('cell').allTextContents(),['10','0']);
  assert.deepEqual(await categories.getByRole('row',{name:/モバイル/}).getByRole('cell').allTextContents(),['0','—']);
  assert.deepEqual(await categories.getByRole('row',{name:/タブレット/}).getByRole('cell').allTextContents(),['—','20']);
  assert.ok(await page.getByText('各期間の上位200件までを照合しています。').isVisible());
  await fits(page);
  assert.deepEqual(state.paths.slice(count).map(p=>new URL(p,origin).searchParams.get('from')).sort(),[previous,start]);
  await disclose(page,'options');
  await page.getByLabel('前の同期間と比較').uncheck();
  await button(page,'分析を更新').click();
  await disclose(page,'daily');
  await page.getByRole('table',{name:'期間別の転送数と集計の状態'}).waitFor();
  assert.equal(await trend.count(),0);
  assert.equal(await categories.getByRole('row',{name:/タブレット/}).count(),0);
});

test('overview graph and date tabs use one report per action, distinguish missing and measured zero', async t=>{
  const {page,state}=await open(t,320);
  await page.clock.setFixedTime(new Date(day+'T12:00:00+09:00'));
  state.reply=(path,url)=>{
    if (path!=='analytics/overview') return;
    const from=url.searchParams.get('from'),through=url.searchParams.get('through');
    const n=(Date.parse(through)-Date.parse(from))/86400000+1;
    const point=(i)=>({clicks:i%3===0?null:i%3===1?0:3,botClicks:i%3===0?null:0,
      status:i%3===0?'missing':'complete',sampled:i%3===0?null:false});
    const daily=Array.from({length:n},(_,i)=>({date:new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10),
      ...point(i),uniqueEstimate:null}));
    // One-day hourly view has its actual observed total, not the synthetic daily cycle.
    const hourly=url.searchParams.get('hourly')==='true'?Array.from({length:n*24},(_,i)=>({
      hour:new Date(Date.parse(from+'T00:00:00+09:00')+i*3600000).toISOString(),...point(i),
    })):null;
    if(hourly) daily[0]={...daily[0],clicks:24,botClicks:0,status:'partial',sampled:false};
    return {json:{timeZone:'Asia/Tokyo',daily,hourly,link:null,dimension:{name:'country',values:[],truncated:false}}};
  };
  state.paths.length=0;
  await page.goto(origin+'/analytics');
  const chart=page.getByRole('img',{name:/転送数グラフ/});
  await chart.waitFor();
  assert.equal(await chart.locator('[data-observation]').count(),7);
  assert.equal(await chart.locator('[data-observation=missing]').count(),3);
  assert.equal(await chart.locator('[data-observation=zero]').count(),2);
  assert.equal(await page.locator('details[data-analytics-disclosure=options][open]').count(),0);
  assert.equal(await page.getByRole('table',{name:'期間別の転送数と集計の状態'}).count(),0);
  assert.equal(state.paths.length,1);
  assert.equal(await button(page,'7日').getAttribute('aria-pressed'),'true');
  await button(page,'今日').click();
  await page.getByText('24 件',{exact:true}).waitFor();
  assert.equal(await chart.locator('[data-observation]').count(),24);
  assert.equal(state.paths.length,2);
  assert.match(state.paths.at(-1),/hourly=true/);
  await button(page,'30日').click();
  await page.getByText('30 件',{exact:true}).waitFor();
  assert.equal(await chart.locator('[data-observation]').count(),30);
  assert.equal(await button(page,'30日').getAttribute('aria-pressed'),'true');
  assert.equal(state.paths.length,3);
  await disclose(page,'daily');
  await page.getByRole('table',{name:'期間別の転送数と集計の状態'}).waitFor();
  assert.equal(state.paths.length,3);
  await fits(page);
});
