import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const server=await createServer({root,envFile:false,define:Object.fromEntries(['WEB_API','ANALYTICS','HEALTH','WEBHOOKS','STRICT_LIMITS','REDIRECT_RULES','PASSWORD_PROTECTION','MCP_APPROVALS'].map(flag=>['import.meta.env.VITE_'+flag+'_ENABLED',JSON.stringify(String(['WEB_API','ANALYTICS'].includes(flag)))])),server:{host:'127.0.0.1',port:0,strictPort:true,hmr:false},logLevel:'error'});
await server.listen(0);
const origin='http://127.0.0.1:'+server.httpServer.address().port;
const id=n=>'019c181a-0000-7000-8000-'+String(n).padStart(12,'0');
const link=(n,folderId=null)=>({id:id(n),slug:'item-'+n,title:'資料 '+n,destinationUrl:'https://example.test/path/'+n,shortUrl:'https://short.test/item-'+n,createdAt:'2026-12-20T00:00:00Z',status:'active',etag:'"sl-'+id(n)+'-v1"',revision:1,description:null,folderId,tagIds:[],isFavorite:n===1,startsAt:null,expiresAt:null});
const folders=[{id:id(100),name:'学校',parentId:null,sortOrder:0},{id:id(101),name:'行事',parentId:id(100),sortOrder:0},{id:id(102),name:'旅行',parentId:null,sortOrder:0}];
const initialItems=()=>Array.from({length:12},(_,i)=>link(i+1,i===0?id(101):i===1?id(100):null));
let items=initialItems(), posts=[],keys=[],deny=false,errors=[];
async function context(browser,width,height){
 const c=await browser.newContext({viewport:{width,height},isMobile:width<680,hasTouch:width<680,locale:'ja-JP',serviceWorkers:'block',colorScheme:'light'});
 await c.route('**/*',async route=>{
   const request=route.request(),u=new URL(request.url()),p=u.pathname;
   if(u.origin!==origin){errors.push('external');return route.abort()}
   if(!p.startsWith('/internal/api/'))return route.continue();
   if(deny)return route.fulfill({status:401,json:{code:'auth_required'}});
   if(p.endsWith('/csrf'))return route.fulfill({json:{token:'1234567890.'+'a'.repeat(64)}});
   if(p.endsWith('/folders'))return route.fulfill({json:{items:folders,nextCursor:null}});
   if(p.endsWith('/tags'))return route.fulfill({json:{items:[{id:id(200),name:'旅行',color:null}],nextCursor:null}});
   if(p.endsWith('/domains'))return route.fulfill({json:{items:[],nextCursor:null}});
   if(p==='/internal/api/links' && request.method()==='GET'){
     let rows=items.filter(r=>!u.searchParams.get('folderId')||r.folderId===u.searchParams.get('folderId')).filter(r=>!u.searchParams.get('q')||[r.title,r.shortUrl,r.destinationUrl].some(s=>s.includes(u.searchParams.get('q')))).filter(r=>!u.searchParams.get('favorite')||r.isFavorite);
     return route.fulfill({json:{items:rows,nextCursor:null}})
   }
   if(p==='/internal/api/links'&&request.method()==='POST'){
      const body=request.postDataJSON();posts.push(body);keys.push(request.headers()['idempotency-key']);
      const {etag,title,description,isFavorite,startsAt,expiresAt,...out}=link(999+posts.length,body.folderId??null);
      const slug='ab'+String(posts.length).padStart(4,'0');
      const created={...out,slug,shortUrl:'https://short.test/'+slug,destinationUrl:body.destinationUrl};
      items.unshift({...created,title:body.title??'',description:body.description??null,isFavorite:false,startsAt:null,expiresAt:null,etag});
      return route.fulfill({status:201,headers:{etag,location:'/internal/api/links/'+created.id},json:created})
   }
   return route.fulfill({status:404,json:{code:'not_found'}});
 });
 const p=await c.newPage();p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(10000);return {p,c};
}

const browser=await chromium.launch({headless:true});
test('actual Web entry: folder context, explicit overrides and recovery',async t=>{
  t.after(async()=>{await browser.close();await server.close();});
  for(const width of [1440,390]) await t.test('width '+width,async sub=>{
    items=initialItems();posts=[];keys=[];errors=[];deny=false;
    const {p,c}=await context(browser,width,width===390?844:900);
    sub.after(()=>c.close());
    const folderURL=origin+'/?view=folders&folderId='+id(101);
    const field=p.getByRole('form',{name:'短縮リンクの作成'}).getByRole('textbox',{name:'リンク先URL'});
    const issue=p.getByRole('button',{name:'短縮する',exact:true});
    const receipt=p.getByRole('textbox',{name:'短縮URL',exact:true});
    const clear=()=>p.getByRole('button',{name:'別のリンクを作る'}).click();
    await p.goto(folderURL);
    await p.getByRole('button',{name:/保存先：学校 \/ 行事/}).waitFor();
    await field.fill('https://example.test/folder-'+width);
    await issue.click();
    await p.getByText('短縮URLを作成しました',{exact:true}).waitFor();
    assert.equal(posts.at(-1).folderId,id(101));
    await p.getByRole('listitem').filter({hasText:'ab0001'}).first().waitFor();
    assert.equal(await receipt.inputValue(),'https://short.test/ab0001');
    await clear();

    // Changing view while drafting cannot silently change the assignment.
    await field.fill('https://example.test/draft-'+width);
    await p.getByRole('navigation',{name:'フォルダの階層'}).getByRole('button',{name:'学校',exact:true}).click();
    await p.getByRole('button',{name:/保存先：学校 \/ 行事/}).waitFor();
    await issue.click();
    await p.getByText('短縮URLを作成しました',{exact:true}).waitFor();
    assert.equal(posts.at(-1).folderId,id(101));
    await clear();
    await p.getByRole('button',{name:/保存先：学校$/}).waitFor();

    // Explicit no-folder choice wins over the current view.
    await field.fill('https://example.test/unfiled-'+width);
    await p.getByRole('button',{name:'作成オプション'}).click();
    await p.getByRole('combobox',{name:'フォルダ',exact:true}).selectOption('');
    await p.getByRole('button',{name:'発行',exact:true}).click();
    await p.getByText('短縮URLを作成しました',{exact:true}).waitFor();
    assert.equal(posts.at(-1).folderId,undefined);
    await clear();

    // Import must bind the folder in the currently opened workspace and
    // confirm the destination before any write.
    await p.getByRole('main').getByRole('button',{name:'インポート',exact:true}).click();
    const dialog=p.getByRole('dialog',{name:'インポート'});
    await dialog.getByText('保存先：学校',{exact:true}).waitFor();
    await dialog.getByRole('textbox',{name:'登録するURL'}).fill('https://example.test/import-1-'+width+'\nhttps://example.test/import-2-'+width);
    await dialog.getByRole('button',{name:'登録内容を確認'}).click();
    await dialog.getByText('保存先：学校',{exact:true}).waitFor();
    await dialog.getByRole('button',{name:'2件を公開登録'}).click();
    await dialog.getByText('作成済み 2件・残り 0件・除外 0件',{exact:true}).waitFor();
    assert.deepEqual(posts.slice(-2).map(v=>v.folderId),[id(100),id(100)]);
    await dialog.getByRole('button',{name:'結果を閉じる'}).click();
    await dialog.getByRole('button',{name:'保存先を変更'}).click();
    await dialog.getByRole('combobox',{name:'インポート先フォルダ'}).selectOption(id(102));
    await dialog.getByRole('textbox',{name:'登録するURL'}).fill('https://example.test/import-override-'+width);
    await dialog.getByRole('button',{name:'登録内容を確認'}).click();
    await dialog.getByText('保存先：旅行',{exact:true}).waitFor();
    await dialog.getByRole('button',{name:'1件を公開登録'}).click();
    await dialog.getByText('作成済み 1件・残り 0件・除外 0件',{exact:true}).waitFor();
    assert.equal(posts.at(-1).folderId,id(102));
    assert.equal(new Set(keys).size,keys.length);

    // The auth action re-enters the exact current protected document;
    // no new mutation, credentials or login URL in client storage.
    deny=true;
    await p.goto(folderURL);
    await p.getByRole('button',{name:'再ログイン',exact:true}).waitFor();
    deny=false;
    const prior=posts.length;
    await Promise.all([p.waitForEvent('load'),p.getByRole('button',{name:'再ログイン',exact:true}).click()]);
    assert.equal(p.url(),folderURL);
    await p.getByRole('button',{name:/保存先：学校 \/ 行事/}).waitFor();
    assert.equal(posts.length,prior);
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(errors,[]);
  });
});
