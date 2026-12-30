import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { build } from 'vite';
import { verifyNamedResults, verifyResume } from './fixtures/resume.mjs';

// Use this workspace's existing Chromium and React DOM to exercise the sibling
// command's React state. The native host and all network I/O are replaced.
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

test('Raycast distinguishes retries for the same destination by the submitted name',async t=>{
  const {page,errors,script}=await host(t,'create');
  await page.evaluate(()=>{window.expectStatus=true;window.replies=[{kind:'status',connected:true}];});
  await page.addScriptTag({content:script});
  await page.evaluate(()=>window.renderCreate(window.Client.CreateLink));
  await verifyNamedResults(page);
  assert.deepEqual(errors,[]);
});

test('Raycast separates connection, field validation, destination review and copying',async t=>{
  const {page,errors,script}=await host(t,'create');
  const short='https://short.test/one';
  const destination='https://work.test:8443/internal-page?private=value#bookmark';
  await page.evaluate(short=>{
    window.expectStatus=true;
    window.replies=[{kind:'status',connected:false,hold:true},
      {kind:'error',error:'接続を確認してください。',hold:true},
      {kind:'status',connected:true},{kind:'created',shortUrl:short}];
  },short);
  await page.addScriptTag({content:script});
  await page.evaluate(()=>window.renderCreate(window.Client.CreateLink));
  const button=name=>page.getByRole('button',{name,exact:true});
  const release=()=>page.evaluate(()=>{window.release();window.release=undefined;});
  await page.getByText('接続状態を確認しています。').waitFor();
  await release();
  await page.getByText(/未接続です/).waitFor();
  await button('接続').click();
  await page.getByText('接続結果を待っています。').waitFor();
  assert.equal(await button('接続').count(),0);
  await release();
  await page.getByText('接続を確認してください。').waitFor();
  await button('接続').click();
  const create=button('短縮URLを作成');
  await create.click();
  assert.equal(await page.locator('#url').getAttribute('aria-invalid'),'true');
  await page.locator('#url').fill(destination);
  await page.getByText('転送先のホスト work.test:8443',{exact:true}).waitFor();
  await page.locator('#slug').fill('not valid');
  await page.getByRole('alert').filter({hasText:'64文字以内'}).waitFor();
  assert.equal(await page.locator('#slug').getAttribute('aria-invalid'),'true');
  await create.click();
  await page.locator('#slug').fill('');
  await page.locator('#title').fill('あ'.repeat(513));
  assert.equal(await page.locator('#title').getAttribute('aria-invalid'),'true');
  await create.click();
  assert.deepEqual(await page.evaluate(()=>[window.calls.map(call=>call.kind),window.copies]),[['status','login','login'],[]]);
  await page.locator('#title').fill('資料');
  await create.click();
  await button('短縮URLをコピー').waitFor();
  assert.equal(await page.evaluate(()=>window.copies.length),0);
  const result=await page.locator('#app').innerText();
  assert.match(result,/転送先のホスト work\.test:8443/);
  assert.doesNotMatch(result,/internal-page|private=value|bookmark/);
  await button('短縮URLをコピー').click();
  assert.deepEqual(await page.evaluate(()=>[window.calls.at(-1).destinationUrl,window.replies.length,window.copies]),[destination,0,[short]]);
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
  const shortcuts=async item=>(await row(item).getByRole('button').allTextContents()).slice(0,2);
  await button('短縮URLをコピー',row(second)).click();
  assert.deepEqual(await shortcuts(second),['短縮URLをコピー','リンクを確認']);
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
  assert.deepEqual(await shortcuts(first),['リンクを確認','一覧を更新']);
  assert.deepEqual(await shortcuts(second),['開始前のリンクを確認','一覧を更新']);
  await button('開始前のリンクを確認',row(second)).click();
  await button('開始前のURLをコピー').click();
  await input.fill('当日');
  await button('短縮URLをコピー',row(first)).waitFor();
  await page.evaluate(now=>{Date.now=()=>now;},at+3600000);
  await button('短縮URLをコピー',row(first)).click();
  await row(first).getByText('期限切れ').waitFor();
  assert.deepEqual(await shortcuts(first),['リンクを確認','一覧を更新']);
  assert.deepEqual(await page.evaluate(()=>window.copies),[second.shortUrl,second.shortUrl,second.shortUrl]);
  assert.equal(await page.evaluate(()=>window.replies.length),0);
  assert.deepEqual(errors,[]);
});

const analyticsRow={id:'01940000-0000-7000-8000-000000000001',shortUrl:'https://first.test/demo',
  title:'同じ名前',site:'site.test',favorite:true};
const otherRow={...analyticsRow,id:analyticsRow.id.slice(0,-1)+'2',shortUrl:'https://second.test/demo'};
const list={kind:'list',items:[analyticsRow,otherRow],cursor:null};
const week=(item,changes={})=>({body:{
  link:{id:item.id,slug:'demo'},timeZone:'Asia/Tokyo',hourly:null,dimension:null,
  daily:Array.from({length:7},(_,index)=>({date:'2025-01-0'+(index+1),status:'complete',sampled:false,
    clicks:0,botClicks:0,uniqueEstimate:null,...changes[index]})),
}});
const absent={status:'missing',sampled:null,clicks:null,botClicks:null};
const openReport='前日までの7日間の分析';
const refresh='分析を再読み込み';

async function reports(t,favorites,replies) {
  const {page,errors,script}=await host(t,'search');
  await page.evaluate(replies=>{
    Date.now=()=>Date.parse('2025-01-07T15:00:00Z');
    window.replies=replies;
  },[list,...replies]);
  await page.addScriptTag({content:script});
  await page.evaluate(favorites=>window.renderSearch(window.Client.Search,favorites),favorites);
  const button=(name,item)=>(item?page.getByRole('region',{name:item.shortUrl}):page)
    .getByRole('button',{name,exact:true});
  await button(openReport,analyticsRow).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.calls.map(call=>[call.kind,!!call.favorite])),[['list',favorites]]);
  const finish=async rows=>{
    assert.deepEqual(await page.evaluate(()=>window.calls.slice(1)),rows.map(row=>({
      method:'GET',path:'/api/v1/links/'+row.id+'/analytics?from=2025-01-01&through=2025-01-07',
    })));
    assert.deepEqual(await page.evaluate(()=>[window.replies.length,window.copies,localStorage.length,sessionStorage.length]),
      [0,[],0,0]);
    assert.deepEqual(errors,[]);
  };
  return {page,button,article:page.getByRole('article'),finish};
}

test('Raycast search opens only the selected link and drops late counts on pop, refresh and denial',async t=>{
  const {page,article,button,finish}=await reports(t,false,[
    {...week(analyticsRow,{0:{clicks:9999}}),hold:true},
    week(otherRow,{1:absent,2:{...absent,status:'unrecorded'},3:{status:'partial',sampled:true,clicks:12,botClicks:2},
      4:{sampled:true,clicks:null,botClicks:null},5:{clicks:7,botClicks:1}}),
    {hold:true,status:403},{status:503},
  ]);
  await button('リンクを確認',analyticsRow).click();
  await button('戻る').click();
  assert.equal(await page.evaluate(()=>window.calls.length),1);
  await button(openReport,analyticsRow).press('Enter');
  await page.waitForFunction(()=>!!window.release);
  await button('戻る').click();
  await button(openReport,otherRow).click();
  await article.getByText(/集計を読み込んでいます/).waitFor();
  await page.evaluate(()=>{window.release();window.release=null;});
  await article.getByText(/観測分の転送数 19回 ・ うち推定ボット 3回/).waitFor();
  assert.equal(await page.evaluate(()=>window.aborted),true);
  const text=await article.innerText();
  assert.ok(text.includes(otherRow.shortUrl));
  assert.doesNotMatch(text,/first\.test|9,999/);
  assert.match(text,/日本時間.*2025-01-01 〜 2025-01-07/);
  assert.match(text,/2025-01-02 未観測 ・ 欠測/);
  assert.match(text,/2025-01-03 未観測 ・ 未集計/);
  assert.match(text,/2025-01-04 12回 ・ 一部のみ ・ サンプリングあり/);
  assert.match(text,/2025-01-05 未観測 ・ 集計済み ・ サンプリングあり/);
  await button(refresh).click();
  await page.waitForFunction(()=>!!window.release);
  assert.doesNotMatch(await article.innerText(),/19回|推定ボット/);
  await page.evaluate(()=>window.release());
  await article.getByText(/閲覧権限/).waitFor();
  assert.doesNotMatch(await article.innerText(),/19回|private/);
  await button(refresh).click();
  await article.getByText(/設定または集計/).waitFor();
  await finish([analyticsRow,otherRow,otherRow,otherRow]);
});

test('Raycast favorites distinguish measured zero from gaps and never show another link’s totals',async t=>{
  const {page,article,button,finish}=await reports(t,true,[
    week(analyticsRow),week(analyticsRow,{2:absent}),{...week(otherRow,{0:{clicks:453}}),hold:true},
  ]);
  await button(openReport,analyticsRow).click();
  await article.getByText(/転送数 0回 ・ うち推定ボット 0回/).waitFor();
  assert.equal(await article.getByText(/0回 ・ 集計済み/).count(),7);
  await button(refresh).evaluate(node=>{window.lateRefresh=node.invoke;});
  await button(refresh).click();
  await article.getByText(/観測分の転送数 不明 ・ うち推定ボット 不明/).waitFor();
  assert.equal(await article.getByText(/0回 ・ 集計済み/).count(),6);
  await button(refresh).click();
  await page.waitForFunction(()=>!!window.release);
  await page.evaluate(()=>window.lateRefresh());
  await article.getByText(/集計を読み込んでいます/).waitFor();
  assert.doesNotMatch(await article.innerText(),/転送数|推定ボット/);
  await page.evaluate(()=>window.release());
  await article.getByText(/選び直してください/).waitFor();
  assert.doesNotMatch(await article.innerText(),/453|転送数|推定ボット/);
  await finish([analyticsRow,analyticsRow,analyticsRow]);
});
