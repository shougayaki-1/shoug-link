import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import jsQR from 'jsqr';
import { origin } from '@shoug-link/quick-links/profile';

const issuer='https://synthetic.cloudflareaccess.com';
const shortUrl='https://short.test/demo';
const selected='https://chosen.test/selected';
const current='https://source.test/page';

// Only the disposable build copy gets these host fakes. No test routes or flags in a shipped entrypoint.
function syntheticHost() {
  const host=globalThis.browser ?? globalThis.chrome;
  globalThis.trace=[];
  globalThis.writeKeys=[];
  globalThis.pages=[];
  const tab={id:42,windowId:11,url:'https://source.test/page'};
  host.tabs.query=async()=>[tab];
  globalThis.navigate=url=>{tab.url=url;};
  const register=host.contextMenus.onClicked.addListener.bind(host.contextMenus.onClicked);
  host.contextMenus.onClicked.addListener=listener=>{
    globalThis.choose=value=>listener({menuItemId:'shorten',linkUrl:value,pageUrl:tab.url},tab);
    register(listener);
  };
  host.action.openPopup=async()=>{};
  host.identity.launchWebAuthFlow=async({interactive,url})=>{
    const auth=new URL(url);
    globalThis.trace.push(['authorize',interactive,auth.searchParams.get('code_challenge_method'),auth.searchParams.get('resource')]);
    return auth.searchParams.get('redirect_uri')+'?code=synthetic&state='+auth.searchParams.get('state');
  };
  globalThis.fetch=async request=>{
    const url=new URL(request.url);
    if (url.pathname==='/token') {
      const fields=await request.formData();
      globalThis.trace.push(['token',fields.get('resource'),fields.get('grant_type')]);
      return Response.json({access_token:'fake-access',refresh_token:'fake-refresh',token_type:'Bearer',expires_in:900});
    }
    if (url.pathname==='/revoke') {
      globalThis.trace.push(['revoke',(await request.formData()).get('token_type_hint')]);
      return new Response(null);
    }
    if(url.pathname!=='/api/v1/links' || request.headers.get('Authorization')!=='Bearer fake-access') throw Error();
    const item={id:'01940000-0000-7000-8000-000000000001',slug:'demo',shortUrl:'https://short.test/demo',
      destinationUrl:'https://chosen.test/selected',status:'active',revision:1,createdAt:'2026-12-01T00:00:00.000Z'};
    const etag='"sl-'+item.id+'-v1"';
    if(request.method==='POST') {
      const key=request.headers.get('Idempotency-Key');
      globalThis.trace.push(['POST',await request.json(),!!key]);
      globalThis.writeKeys.push(key);
      if(globalThis.writeKeys.length===1) {
        return Response.json({...item,destinationUrl:'https://other.test/private'},{status:201,headers:{ETag:etag}});
      }
      if(globalThis.writeKeys.length===2) throw Error('private diagnostics');
      return Response.json(item,{status:201,headers:{ETag:etag}});
    }
    const q=url.searchParams.get('q');
    const cursor=url.searchParams.get('cursor');
    const favorite=url.searchParams.get('favorite');
    globalThis.pages.push([q,favorite,cursor]);
    globalThis.trace.push(['GET',q]);
    if (q==='失敗') return new Response('private provider diagnostics',{status:403});
    if (favorite==='true') {
      if (cursor==='second' && !globalThis.failedOnce) {
        globalThis.failedOnce=true;
        return new Response('private diagnostics',{status:503});
      }
      const second=cursor==='second';
      const result={...item,title:second?'お気に入り B':'お気に入り A',isFavorite:true,description:null,etag};
      return Response.json(cursor==='empty'?{items:[],nextCursor:null}:
        {items:[result],nextCursor:second?'empty':'second'});
    }
    return Response.json({items:q==='空'?[]:[{...item,title:'記事 <script>',description:'private',etag}],nextCursor:null});
  };
}

async function launch(dir) {
  const context=await chromium.launchPersistentContext('',{
    channel:'chromium', headless:true, viewport:{width:380,height:590},
    args:['--disable-extensions-except='+dir,'--load-extension='+dir,'--host-resolver-rules=MAP * ~NOTFOUND'],
  });
  try {
    const blocked=[];
    await context.route(/^https?:/,route=>{blocked.push(route.request().url());return route.abort();});
    const worker=context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker',{timeout:10000});
    const base=new URL(worker.url()).host;
    const page=await context.newPage();
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{
        if (globalThis.rejectCopy) throw Error('denied');
        globalThis.copied=value;
      }}});
    });
    await page.goto('chrome-extension://'+base+'/popup.html');
    return {context,page,worker,base,errors,blocked};
  } catch(e) {await context.close();throw e;}
}

test('real Chromium MV3 popup, synthetic host adapters, no network or OS clipboard',async t=>{
  mkdirSync('private',{recursive:true});
  const root=mkdtempSync(resolve('private/popup-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=resolve(root,'.output/chrome-mv3');
  cpSync('.output/chrome-mv3',dir,{recursive:true});
  const disabled=await launch(dir);
  const id=disabled.base;
  try {
    await disabled.page.getByText(/接続設定がありません/).waitFor();
    assert.equal(await disabled.page.getByRole('button',{name:'短縮URLを作成'}).isDisabled(),true);
    assert.deepEqual(disabled.blocked,[]);
    assert.deepEqual(disabled.errors,[]);
  } finally {await disabled.context.close();}

  for(const file of ['entrypoints','lib','public','wxt.config.ts','tsconfig.json','package.json'])
    cpSync(file,resolve(root,file),{recursive:true});
  const config=JSON.parse(readFileSync('tsconfig.json','utf8'));
  config.extends=resolve(config.extends);
  writeFileSync(resolve(root,'tsconfig.json'),JSON.stringify(config));
  const profile={issuer,clientId:'synthetic-client',resource:origin+'/api/v1',
    redirectUri:'https://'+id+'.chromiumapp.org/oauth',
    authorizationEndpoint:issuer+'/authorize',tokenEndpoint:issuer+'/token',revocationEndpoint:issuer+'/revoke'};
  execFileSync(resolve('node_modules/.bin/wxt'),['build','-b','chrome'],{
    cwd:root,env:{...process.env,SHOUG_LINK_BROWSER_PUBLIC_METADATA:JSON.stringify(profile)},
  });
  const manifest=JSON.parse(readFileSync(resolve(dir,'manifest.json'),'utf8'));
  assert.deepEqual(manifest.permissions.sort(),['activeTab','contextMenus','identity','storage']);
  assert.deepEqual(manifest.host_permissions.sort(),[origin+'/*',issuer+'/*'].sort());
  const script=resolve(dir,manifest.background.service_worker);
  writeFileSync(script,'('+syntheticHost.toString()+')();\n'+readFileSync(script,'utf8'));
  const {worker,page,context,errors,blocked,base}=await launch(dir);
  t.after(()=>context.close());
  assert.equal(base,id);
  const button=name=>page.getByRole('button',{name,exact:true});
  const trace=()=>worker.evaluate(()=>globalThis.trace);
  await button('接続').waitFor();
  assert.equal(await page.getByLabel('現在のページのURL').inputValue(),current);
  assert.deepEqual(await trace(),[]);
  await button('接続').click();
  await button('ログアウト').waitFor();
  assert.deepEqual(await trace(),[['authorize',true,'S256',profile.resource],['token',profile.resource,'authorization_code']]);
  const next='https://source.test/page?moved';
  await worker.evaluate(([url,next])=>{globalThis.choose(url); globalThis.navigate(next);},[selected,next]);
  await page.reload();
  assert.equal(await page.getByLabel('現在のページのURL').inputValue(),next);
  await worker.evaluate(url=>globalThis.navigate(url),current);
  await page.reload();
  assert.equal(await page.getByLabel('現在のページのURL').inputValue(),current);
  await worker.evaluate(url=>globalThis.choose(url),selected);
  await page.reload();
  assert.equal(await page.getByLabel('選択したリンクのURL').inputValue(),selected);
  const overlong=selected+'?q='+'x'.repeat(4096);
  await page.getByLabel('選択したリンクのURL').fill(overlong);
  assert.equal(await page.getByLabel('リンクのURL').inputValue(),overlong);
  assert.ok(await button('短縮URLを作成').isDisabled());
  await page.getByLabel('リンクのURL').fill(selected);
  await page.getByLabel('スラッグ').fill('bad slug');
  await page.getByLabel('スラッグ').press('Enter');
  assert.ok(await button('短縮URLを作成').isDisabled());
  await page.getByLabel('スラッグ').fill('a'.repeat(65));
  assert.ok(await button('短縮URLを作成').isDisabled());
  assert.equal((await trace()).length,2);
  await page.getByLabel('名前').fill(' 資料 ');
  await page.getByLabel('スラッグ').fill('demo');
  // Chromium applies a smaller default body font to extension pages.
  assert.ok(await page.getByLabel('名前').evaluate(input=>parseFloat(getComputedStyle(input).fontSize)>=14));
  await page.locator('form').evaluate(form=>{form.requestSubmit();form.requestSubmit();});
  await page.getByText(/作成結果を確認できません/).waitFor();
  assert.equal(await button('コピー').count(),0);
  assert.equal(await worker.evaluate(()=>globalThis.writeKeys.length),1);
  await button('検索・最近のリンク').click();
  await page.getByText('記事 <script>').waitFor();
  await button('リンクを短縮').click();
  assert.equal(await page.getByLabel('名前').inputValue(),' 資料 ');
  await button('同じ内容で再試行').click();
  await page.getByText(/作成結果を確認できません/).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(),/private/);
  await page.getByLabel('スラッグ').fill('other');
  assert.ok(await button('短縮URLを作成').isEnabled());
  await page.getByLabel('スラッグ').fill('Demo');
  await button('同じ内容で再試行').click();
  await page.getByText(shortUrl).waitFor();
  assert.equal(await button('短縮URLを作成').count(),0);
  assert.deepEqual((await trace()).filter(([method])=>method==='POST'),
    Array(3).fill(['POST',{destinationUrl:selected,slug:'demo',title:'資料'},true]));
  assert.equal(await worker.evaluate(()=>new Set(globalThis.writeKeys).size),1);
  await page.evaluate(()=>{globalThis.rejectCopy=true;});
  await button('コピー').click();
  await page.getByText(/手動でコピー/).waitFor();
  assert.equal(await page.evaluate(()=>window.getSelection().toString()),shortUrl);
  await page.evaluate(()=>{globalThis.rejectCopy=false;});
  await button('コピー').click();
  await page.getByRole('status').filter({hasText:'コピーしました'}).waitFor();
  assert.equal(await page.evaluate(()=>globalThis.copied),shortUrl);
  await button('QRコード').click();
  const pixels=await page.getByAltText('短縮URLのQRコード').evaluate(async img=>{
    await img.decode();
    const rect=img.getBoundingClientRect();
    if (rect.bottom>innerHeight || rect.top<0 || document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)!==img)
      throw Error('QR must remain in view and unobscured');
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=img.naturalWidth;
    const ctx=canvas.getContext('2d');
    ctx.drawImage(img,0,0);
    return {width:canvas.width,pixels:[...ctx.getImageData(0,0,canvas.width,canvas.height).data]};
  });
  assert.equal(jsQR(Uint8ClampedArray.from(pixels.pixels),pixels.width,pixels.width)?.data,shortUrl);
  await page.setViewportSize({width:320,height:550});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
  await button('検索・最近のリンク').click();
  await page.getByText('記事 <script>').waitFor();
  const query=page.getByRole('searchbox');
  for(const [term,expected] of [['空','該当するリンクはありません'],['失敗','許可されていません'],['記事','記事 <script>']]) {
    await query.fill(term);
    await button('検索').click();
    await page.getByText(expected,{exact:false}).waitFor();
    assert.deepEqual((await trace()).at(-1),['GET',term]);
  }
  const favorite=page.getByRole('checkbox',{name:'お気に入りのみ'});
  await favorite.check();
  assert.equal(await button('コピー').count(),0);
  await button('検索').click();
  await page.getByText('お気に入り A').waitFor();
  assert.ok(await button('前の10件').isDisabled());
  await button('次の10件').click();
  await page.getByText(/一覧を読み込めません/).waitFor();
  assert.equal(await button('コピー').count(),0);
  await button('再試行').click();
  await page.getByText('お気に入り B').waitFor();
  await page.getByText('2ページ目・1件').waitFor();
  const qr=page.getByAltText('短縮URLのQRコード');
  await button('QRコード').click();
  await qr.evaluate(img=>img.decode());
  await button('コピー').click();
  await page.getByText('短縮URLをコピーしました。').waitFor();
  assert.ok(await qr.evaluate(img=>{
    const rect=img.getBoundingClientRect();
    return rect.bottom<=innerHeight && rect.top>=0;
  }),'copy notice must not push the QR code below the popup');
  await button('QRコードを閉じる').click();
  const enlargedWidth=await page.evaluate(()=>{
    const root=document.documentElement;
    root.style.fontSize='17.5px';
    const width=root.scrollWidth;
    root.style.fontSize='';
    return width;
  });
  assert.equal(enlargedWidth,320);
  await button('次の10件').click();
  await page.getByText(/該当するリンクはありません/).waitFor();
  await button('前の10件').click();
  await page.getByText('お気に入り B').waitFor();
  await button('リンクを短縮').click();
  await page.getByText(shortUrl).waitFor();
  await button('検索・最近のリンク').click();
  assert.ok(await favorite.isChecked());
  assert.equal(await query.inputValue(),'記事');
  await page.getByText('お気に入り B').waitFor();
  await button('前の10件').click();
  await page.getByText('お気に入り A').waitFor();
  assert.deepEqual(await worker.evaluate(()=>globalThis.pages.slice(-6)),
    [null,'second','second','empty','second',null].map(cursor=>['記事','true',cursor]));
  const before=(await trace()).length;
  await query.fill('長'.repeat(257));
  await button('検索').click();
  await page.getByText(/256文字以内/).waitFor();
  assert.equal((await trace()).length,before);
  await query.fill('新しい検索');
  await favorite.uncheck();
  await query.press('Enter');
  await page.getByText('記事 <script>').waitFor();
  assert.deepEqual(await worker.evaluate(()=>globalThis.pages.at(-1)),['新しい検索',null,null]);
  assert.doesNotMatch(await page.locator('body').innerText(),/fake-|private/);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
  await button('ログアウト').click();
  await button('接続').waitFor();
  await button('リンクを短縮').click();
  assert.equal(await page.getByLabel('リンクのURL').inputValue(),'');
  assert.equal(await page.getByLabel('名前').inputValue(),'');
  assert.equal(await page.getByLabel('スラッグ').inputValue(),'');
  assert.deepEqual((await trace()).slice(-2),[['revoke','refresh_token'],['revoke','access_token']]);
  assert.deepEqual(await worker.evaluate(async()=>[await chrome.storage.session.get(),await chrome.storage.local.get()]),[{},{}]);
  assert.deepEqual(errors,[]);
  assert.deepEqual(blocked,[]);
});
