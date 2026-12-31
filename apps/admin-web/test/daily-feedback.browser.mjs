import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {chromium,webkit} from 'playwright';
import {build} from 'vite';
import {button,openLink,rowCommand,pane} from './ui.mjs';

const origin='https://web-ui.test';
const id=n=>'019c181a-0000-7000-8000-'+String(n).padStart(12,'0');
const tag=(id,revision)=>'"sl-'+id+'-v'+revision+'"';
const make=(n,slug,title)=>({id:id(n),slug,title,description:null,shortUrl:'https://short.test/'+slug,
  destinationUrl:'https://destination.test/'+slug+'?private=fixture',status:'active',revision:1,
  etag:tag(id(n),1),createdAt:'2026-12-29T00:00:00.000Z',folderId:null,tagIds:[],isFavorite:false,
  startsAt:null,expiresAt:null});

test('normal create/copy/search/edit/trash/restore uses existing operations, with follow-up when list hides result',async t=>{
  const result=await build({root:fileURLToPath(new URL('../',import.meta.url)),logLevel:'error',
    envFile:false,build:{write:false},define:{'import.meta.env.VITE_WEB_API_ENABLED':'"true"'}});
  const assets=new Map(result.output.map(file=>['/'+file.fileName,file]));
  const browser=await (process.env.SHOUG_WORKSPACE_BROWSER==='webkit'?webkit:chromium).launch();
  t.after(()=>browser.close());
  for (const width of [1280,320]){
    const rows=[make(1,'secondary','別の資料')],created=make(2,'new123','');
    created.destinationUrl='https://destination.test/new';
    const writes=[],unexpected=[],errors=[];
    const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block',hasTouch:width===320,
      isMobile:width===320,colorScheme:width===320?'dark':'light'});
    const page=await context.newPage();
    page.setDefaultTimeout(6500);
    page.on('pageerror',e=>errors.push(e.message));
    await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
      async writeText(text){window.copied=text;}
    }}));
    await context.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url()),path=url.pathname;
      if(url.origin!==origin){unexpected.push('external');return route.abort();}
      if(!path.startsWith('/internal/api/')){
        const item=assets.get(req.isNavigationRequest()?'/index.html':path);
        return item?route.fulfill({body:item.code??item.source,
          contentType:item.fileName.endsWith('.html')?'text/html':item.fileName.endsWith('.css')?'text/css':'text/javascript'}):
          route.fulfill({status:404});
      }
      const method=req.method();
      if(path.endsWith('/csrf'))return route.fulfill({json:{token:'1234567890.'+'f'.repeat(64)}});
      if(method==='GET' && path==='/internal/api/links'){
        const q=url.searchParams.get('q');
        const status=url.searchParams.get('status');
        const matching=rows.filter(row=>(status?row.status===status:row.status!=='deleted')&&
          (!q||row.title.includes(q)||row.slug===q||row.destinationUrl.includes(q)));
        return route.fulfill({json:{items:matching,nextCursor:null}});
      }
      if(method==='GET' && ['/internal/api/folders','/internal/api/tags'].includes(path))return route.fulfill({json:{items:[],nextCursor:null}});
      function receipt(row,status=200){
        const {etag,...json}=row;
        return route.fulfill({status,json,headers:{etag}});
      }
      if(method==='POST'&&path==='/internal/api/links'){
        writes.push(method+' create');
        rows.unshift(created);
        const {id,slug,shortUrl,destinationUrl,revision,status,createdAt,etag}=created;
        return route.fulfill({status:201,headers:{etag},json:{id,slug,shortUrl,destinationUrl,revision,status,createdAt}});
      }
      if(path==='/internal/api/links/'+created.id&&method==='PATCH'){
        writes.push(method+' edit');
        Object.assign(created,req.postDataJSON(),{revision:created.revision+1});
        created.etag=tag(created.id,created.revision);
        return receipt(created);
      }
      if(path==='/internal/api/links/'+created.id&&method==='DELETE'){
        writes.push(method+' trash');
        created.status='deleted';
        created.etag=tag(created.id,++created.revision);
        return receipt(created);
      }
      if(path==='/internal/api/links/'+created.id+'/restore'&&method==='POST'){
        writes.push(method+' restore');
        created.status='active';
        created.etag=tag(created.id,++created.revision);
        return receipt(created);
      }
      unexpected.push(method+' '+path);return route.fulfill({status:404});
    });
    await page.goto(origin);
    if(width===320)await page.locator('html').evaluate(el=>el.style.fontSize='125%');
    const create=page.getByRole('region',{name:'リンクを短縮'});
    const list=page.getByRole('region',{name:'リンク一覧'});
    const target=()=>list.getByRole('listitem').filter({has:button(page,created.shortUrl+' をコピー')});
    const prompt=page.getByRole('region',{name:'直前の変更結果'});
    await list.getByRole('listitem').first().waitFor();
    await create.getByLabel('リンク先URL').fill(created.destinationUrl);
    await button(create,'短縮する').click();
    await button(create,'URLをコピー').click();
    assert.equal(await page.evaluate(()=>window.copied),created.shortUrl);
    await button(create,'詳細を開く').click();
    await pane(page).getByLabel('名前',{exact:true}).fill('資料旧');
    await button(pane(page),'保存').click();
    await target().getByText('資料旧',{exact:true}).waitFor();
    await pane(page).waitFor({state:'detached'});
    assert.equal(await prompt.count(),0);

    // A user can choose search before the next paint after starting another link.
    // Focus must not jump back to URL entry and capture the search keystrokes.
    const search=page.getByRole('searchbox');
    await page.evaluate(()=>{
      document.addEventListener('click',()=>{
        queueMicrotask(()=>{
          const input=document.querySelector('input[type="search"]');
          input.focus();
          window.searchKeepsFocus=new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(document.activeElement===input))));
        });
      },{once:true});
    });
    await button(create,'別のリンクを作る').click();
    assert.equal(await page.evaluate(()=>window.searchKeepsFocus),true,'search keeps focus across the next paint');

    await search.fill('資料旧');
    await search.press('Enter');
    // The target was visible before searching too: wait for evidence of the
    // requested filter, not just any old non-busy result.
    await list.getByText('別の資料',{exact:true}).waitFor({state:'hidden'});
    await target().getByText('資料旧',{exact:true}).waitFor();
    await button(target(),created.shortUrl+' をコピー').click();
    assert.equal(await page.evaluate(()=>window.copied),created.shortUrl);
    await openLink(page,target());
    await pane(page).getByLabel('名前',{exact:true}).fill('資料新');
    await button(pane(page),'保存').click();
    await prompt.waitFor();
    assert.equal(await search.inputValue(),'資料旧');
    assert.ok(await prompt.getByText(created.shortUrl,{exact:true}).isVisible());
    assert.equal(await target().count(),0);
    await button(prompt,'この短縮URLで絞り込む').click();
    await target().waitFor();
    assert.equal(await search.inputValue(),created.shortUrl);
    assert.ok(await target().getByText('資料新',{exact:true}).isVisible());
    assert.equal(await prompt.count(),0);

    await rowCommand(page,target(),'ごみ箱に移動');
    await button(page.getByRole('dialog'),'ごみ箱に移動').click();
    await prompt.waitFor();
    await button(prompt,'このURLをごみ箱で確認').click();
    await target().waitFor();
    assert.equal(await new URL(page.url()).searchParams.get('status'),'deleted');
    await rowCommand(page,target(),'復元');
    await button(page.getByRole('dialog'),'復元').click();
    await prompt.waitFor();
    await button(prompt,'この短縮URLで絞り込む').click();
    await target().waitFor();
    assert.equal(await new URL(page.url()).searchParams.get('status'),null);
    assert.equal(await prompt.count(),0);
    await search.fill('該当なし');
    await search.press('Enter');
    const empty=list.getByText('条件に合うリンクがありません。',{exact:true});
    await empty.waitFor();
    await button(page,'設定').click();
    await button(page.getByRole('dialog',{name:'設定'}),'使い方').click();
    const guide=page.getByRole('dialog',{name:'使い方'});
    await guide.getByText('短縮URLを探す',{exact:true}).click();
    await guide.getByText(/ドメインを含めて主URL/).waitFor();
    await button(guide,'設定に戻る').click();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog',{name:'設定'}).waitFor({state:'hidden'});
    assert.equal(await search.inputValue(),'該当なし');
    await button(list,'すべてのリンクを表示').click();
    await target().waitFor();
    assert.equal(await search.inputValue(),'');
    assert.equal(await empty.count(),0);
    assert.equal(await prompt.count(),0);
    assert.deepEqual(writes,['POST create','PATCH edit','PATCH edit','DELETE trash','POST restore']);
    assert.deepEqual(unexpected,[]);
    assert.deepEqual(errors,[]);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await context.close();
  }
});
