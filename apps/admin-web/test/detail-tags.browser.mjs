import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { build } from 'vite';
import { button, closeLink, openLink } from './ui.mjs';

let files, browser;
before(async () => {
  const web = await build({
    root:fileURLToPath(new URL('../', import.meta.url)), envFile:false, logLevel:'error', build:{ write:false },
    define:{ 'import.meta.env.VITE_WEB_API_ENABLED':'"true"' },
  });
  files = new Map(web.output.map(asset=>['/'+asset.fileName,asset]));
  browser = await (process.env.SHOUG_WORKSPACE_BROWSER === 'webkit' ? webkit : chromium).launch();
});
after(async () => { await browser?.close(); });

const id = n => '019c181a-0000-7000-8000-' + String(n).padStart(12,'0');
const etag = item => '"sl-' + item.id + '-v' + item.revision + '"';
const folder = detail => detail.getByRole('combobox',{name:'フォルダ',exact:true});
const toggle = detail => detail.getByText('説明・タグ・公開期間',{exact:true});
const field = detail => detail.getByLabel('名前',{exact:true});
const checks = detail => detail.locator('.sl-tags input[type=checkbox]');
const check = (detail,n) => detail.getByRole('checkbox',{name:'タグ '+n,exact:true});
const frame = page => page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
const focusedInView = input => input.evaluate(el=>{
  const rect=el.getBoundingClientRect();
  return document.activeElement===el && document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2)===el;
});

async function workspace(t, width=1440, legacy=false) {
  const origin = 'https://fixture.test';
  const context = await browser.newContext({viewport:{width,height:width===320 ? 640 : 900},
    isMobile:width===320,hasTouch:width===320,serviceWorkers:'block'});
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors=[], requests=[], writes=[];
  const folders = [{id:id(20),name:'計画中',parentId:null,sortOrder:0}];
  const tags = Array.from({length:240}, (_,i)=>({id:id(101+i),name:'タグ '+(i+1),color:null}));
  const items = [1,2].map(n=>{
    const item = {id:id(n),slug:'item'+n, title:'資料 '+n,description:null,
      shortUrl:'https://short.test/item'+n, destinationUrl:'https://destination.test/'+n,
      status:'active',revision:1,createdAt:'2026-12-01T00:00:00.000Z',startsAt:null,expiresAt:null,
      isFavorite:false,folderId:null,tagIds:n===1 ? [tags[0].id,tags.at(-1).id] : []};
    return {...item,etag:etag(item)};
  });
  if (legacy) delete items[0].tagIds;
  page.on('pageerror',e=>errors.push(e.message));
  t.after(async()=>{ await context.close(); assert.deepEqual(errors,[]); });
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin) { errors.push('external request');return route.abort(); }
    if(!url.pathname.startsWith('/internal/api/')) {
      const asset=files.get(req.isNavigationRequest()?'/index.html':url.pathname);
      if (!asset) return route.fulfill({status:404});
      return route.fulfill({body:asset.code??asset.source,
        contentType:asset.fileName.endsWith('.html')?'text/html':asset.fileName.endsWith('.css')?'text/css':'text/javascript'});
    }
    const resource=url.pathname.split('/').at(-1);
    if(req.method()==='GET') {
      if(resource==='csrf') return route.fulfill({json:{token:'1234567890.'+'f'.repeat(64)}});
      if(resource==='links'||resource==='folders')
        return route.fulfill({json:{items:resource==='links'?items:folders,nextCursor:null}});
      if(resource==='tags') {
        const cursor=url.searchParams.get('cursor');
        requests.push(cursor);
        const data=cursor?tags.slice(200):tags.slice(0,200);
        return route.fulfill({json:{ items:data, nextCursor:!cursor&&tags.length>200?'tags.'+data.at(-1).id:null }});
      }
    }
    const tagIndex=tags.findIndex(tag=>tag.id===resource);
    if(tagIndex>=0 && url.pathname.includes('/tags/')) {
      const tag=tags[tagIndex];
      if(req.method()==='GET') return route.fulfill({json:tag,headers:{etag:'"tag-v1"'}});
      if(req.method()==='DELETE') tags.splice(tagIndex,1);
      else if(req.method()==='PATCH') Object.assign(tag,req.postDataJSON());
      else errors.push('unexpected tag operation');
      return route.fulfill({json:{id:tag.id}});
    }
    const item=items.find(entry=>entry.id===resource);
    if(req.method()==='PATCH' && item) {
      const patch=req.postDataJSON();
      writes.push(patch);
      Object.assign(item,patch,{revision:item.revision+1});
      item.etag=etag(item);
      const {etag:tag,...body}=item;
      return route.fulfill({json:body,headers:{etag:tag}});
    }
    errors.push('unexpected operation');
    return route.fulfill({status:404});
  });
  await page.goto(origin);
  const open=async(index=0)=>{
    const detail=await openLink(page,page.getByRole('listitem').nth(index));
    await folder(detail).waitFor();
    await frame(page);
    return detail;
  };
  return {page,folders,tags,items,writes,requests,open};
}

for (const width of [320,1440]) test('load 240 tags only on expansion and keep changes within one detail at '+width,async t=>{
  const {page,open,requests,tags,writes,folders}=await workspace(t,width);
  const detail=await open();
  assert.deepEqual(requests,[]);
  assert.equal(await checks(detail).count(),0);
  await field(detail).fill('作業中');
  await folder(detail).selectOption(folders[0].id);
  assert.deepEqual(requests,[]);
  await toggle(detail).click();
  await check(detail,240).waitFor();
  assert.deepEqual(requests,[null,'tags.'+tags[199].id]);
  assert.equal(await checks(detail).count(),240);
  assert.ok(await check(detail,240).isChecked());
  assert.ok(await check(detail,1).isChecked());
  await check(detail,2).check();
  await check(detail,1).uncheck();
  await toggle(detail).click();
  await checks(detail).first().waitFor({state:'detached'});
  await toggle(detail).click();
  await check(detail,2).waitFor();
  assert.ok(await check(detail,2).isChecked());
  assert.ok(await check(detail,240).isChecked());
  assert.ok(!await check(detail,1).isChecked());
  assert.equal(await field(detail).inputValue(),'作業中');
  assert.equal(await folder(detail).inputValue(),folders[0].id);
  assert.equal(requests.length,2);
  assert.ok(await detail.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await toggle(detail).click();
  await button(detail,'保存').click();
  await page.getByText('変更を保存しました。').waitFor();
  assert.deepEqual(writes,[{title:'作業中',folderId:folders[0].id,tagIds:[tags[1].id,tags[239].id]}]);
  await open(1);
  assert.equal(requests.length,2);
  await toggle(detail).click();
  await check(detail,240).waitFor();
  assert.ok(!await check(detail,240).isChecked());
  assert.equal(requests.length,4);
  await closeLink(page);
});

test('a folder-only edit preserves the original tags without loading any tag page',async t=>{
  const {page,open,folders,writes,items,requests,tags}=await workspace(t);
  const detail=await open();
  await folder(detail).selectOption(folders[0].id);
  await button(detail,'保存').click();
  await page.getByText('変更を保存しました。').waitFor();
  assert.deepEqual(writes,[{folderId:folders[0].id}]);
  assert.deepEqual(requests,[]);
  assert.deepEqual(items[0].tagIds,[tags[0].id,tags.at(-1).id]);
});

test('revealing an invalid date keeps the field in view when all 240 tags remount',async t=>{
  const {page,open,writes}=await workspace(t,320);
  const detail=await open();
  await toggle(detail).click();
  await check(detail,240).waitFor();
  await detail.getByLabel('開始日時').fill('2099-01-11T09:00');
  const end=detail.getByLabel('終了日時');
  await end.fill('2099-01-10T10:00');
  await toggle(detail).click();
  await checks(detail).first().waitFor({state:'detached'});
  await button(detail,'保存').click();
  await detail.getByRole('alert').filter({hasText:'終了日時は開始日時より後にしてください。'}).waitFor();
  await check(detail,240).waitFor();
  await frame(page);
  assert.ok(await focusedInView(end));
  assert.deepEqual(writes,[]);
});

test('a late second tag page leaves the date being edited visible on a phone',async t=>{
  const {page,open,tags}=await workspace(t,320);
  const release=Promise.withResolvers();
  await page.route('**/tags?*cursor=*',async route=>{
    await release.promise;
    await route.fulfill({json:{items:tags.slice(200),nextCursor:null}});
  },{times:1});
  const detail=await open();
  const end=detail.getByLabel('終了日時');
  try {
    await toggle(detail).click();
    await detail.getByText('タグを読み込み中…').waitFor();
    await end.fill('2099-01-10T10:00');
    await end.focus();
    await end.scrollIntoViewIfNeeded();
    assert.ok(await focusedInView(end));
  } finally { release.resolve(); }
  await check(detail,240).waitFor();
  await frame(page);
  assert.ok(await focusedInView(end));
  assert.equal(await end.inputValue(),'2099-01-10T10:00');
});

test('a partial or failed tag page never replaces an existing set, even when collapsed',async t=>{
  const {page,open,folders,writes,tags}=await workspace(t,320);
  const release=Promise.withResolvers();
  await page.route('**/tags?*cursor=*',async route=>{
    await release.promise;
    await route.fulfill({status:503});
  },{times:1});
  const detail=await open();
  const ready=page.waitForRequest('**/tags?*cursor=*');
  await toggle(detail).click();
  try {
    await ready;
    await field(detail).fill('下書き');
    await folder(detail).selectOption(folders[0].id);
    await toggle(detail).click();
    assert.equal(await checks(detail).count(),0);
    assert.ok(await button(detail,'保存').isDisabled());
    await field(detail).press('Control+Enter');
    assert.deepEqual(writes,[]);
  } finally { release.resolve(); }
  await detail.getByText(/分類を取得できませんでした/).waitFor();
  assert.ok(await button(detail,'保存').isDisabled());
  await button(detail,'再試行').click();
  await toggle(detail).click();
  await check(detail,240).waitFor();
  assert.ok(await check(detail,240).isChecked());
  assert.equal(await field(detail).inputValue(),'下書き');
  assert.equal(await folder(detail).inputValue(),folders[0].id);
  await check(detail,2).check();
  await button(detail,'保存').click();
  await page.getByText('変更を保存しました。').waitFor();
  assert.deepEqual(writes,[{title:'下書き',folderId:folders[0].id,tagIds:[tags[0].id,tags[1].id,tags[239].id]}]);
});

test('a late failure for the previous detail leaves the next link and its tags untouched',async t=>{
  const {page,open,tags,writes,items}=await workspace(t);
  const release=Promise.withResolvers();
  await page.route('**/tags?*cursor=*',async route=>{
    await release.promise;
    await route.fulfill({status:503});
  },{times:1});
  const first=await open();
  const ready=page.waitForRequest('**/tags?*cursor=*');
  let second;
  try {
    await toggle(first).click();
    await ready;
    await closeLink(page);
    second=await open(1);
    await toggle(second).click();
    await check(second,240).waitFor();
    await check(second,2).check();
  } finally { release.resolve(); }
  await frame(page);
  assert.equal(await second.getByText(/分類を取得できませんでした/).count(),0);
  assert.ok(await check(second,2).isChecked());
  assert.ok(!await check(second,240).isChecked());
  await button(second,'保存').click();
  await page.getByText('変更を保存しました。').waitFor();
  assert.deepEqual(writes,[{tagIds:[tags[1].id]}]);
  assert.deepEqual(items[0].tagIds,[tags[0].id,tags.at(-1).id]);
  assert.deepEqual(items[1].tagIds,[tags[1].id]);
});

test('a missing original tag blocks assignment without losing another edit',async t=>{
  const {page,open,folders,writes,tags}=await workspace(t);
  const detail=await open();
  await field(detail).fill('説明用');
  await folder(detail).selectOption(folders[0].id);
  tags.pop();
  await toggle(detail).click();
  await detail.getByText(/現在の分類を確認できません/).waitFor();
  assert.equal(await checks(detail).count(),0);
  assert.ok(await button(detail,'保存').isDisabled());
  await button(detail,'分類の変更を取り消す').click();
  await field(detail).press('Control+Enter');
  await page.getByText('変更を保存しました。').waitFor();
  assert.deepEqual(writes,[{title:'説明用'}]);
});

test('an older response omitting the tags never opens an empty replacement editor',async t=>{
  const {page,writes,requests}=await workspace(t,320,true);
  const detail=await openLink(page,page.getByRole('listitem').first());
  await toggle(detail).click();
  await detail.getByText(/分類情報がない/).waitFor();
  assert.equal(await folder(detail).count(),0);
  assert.equal(await checks(detail).count(),0);
  await field(detail).fill('名前だけ');
  await button(detail,'保存').click();
  await page.getByText('変更を保存しました。').waitFor();
  assert.deepEqual(writes,[{title:'名前だけ'}]);
  assert.deepEqual(requests,[]);
});

async function manageTag(page, tag, name) {
  await button(page,'フォルダ・タグを管理').click();
  const panel=page.getByRole('region',{name:'フォルダ・タグを管理'});
  await panel.getByLabel('編集・削除する分類').selectOption('tags/'+tag.id);
  await button(panel,'分類の設定を開く').click();
  const editor=page.getByRole('dialog',{name:'タグを編集'});
  if (name) {
    await editor.getByLabel('タグ名').fill(name);
    await button(editor,'変更を保存').click();
    await panel.getByText('タグを更新しました。').waitFor();
  } else {
    await button(editor,'削除を確認').click();
    await button(page.getByRole('dialog',{name:'タグを削除'}),'削除する').click();
    await panel.getByText('タグを削除しました。').waitFor();
  }
  await button(panel,'閉じる').click();
}

test('a catalog refresh cannot silently turn an incomplete original tag set into a clear-all',async t=>{
  const {page,open,tags,writes}=await workspace(t);
  const detail=await open();
  await field(detail).fill('保持');
  await toggle(detail).click();
  await check(detail,1).uncheck();
  await check(detail,240).uncheck();
  await toggle(detail).click();
  // A concurrent change leaves the next read missing one of the original tags.
  tags.pop();
  await manageTag(page,tags[1],'確認中');
  await detail.getByText(/現在の分類を確認できません/).waitFor();
  assert.ok(await button(detail,'保存').isDisabled());
  await field(detail).press('Control+Enter');
  assert.deepEqual(writes,[]);
  await button(detail,'分類の変更を取り消す').click();
  assert.equal(await field(detail).inputValue(),'保持');
});

test('catalog changes recheck a folded selection without replacing IDs or a pending retry',async t=>{
  const {page,open,items,tags}=await workspace(t);
  const detail=await open();
  const sent=[];
  await page.route('**/internal/api/links/'+items[0].id,route=>{
    const request=route.request();
    sent.push({key:request.headers()['idempotency-key'],body:request.postData(),etag:request.headers()['if-match']});
    return route.fulfill({status:503});
  });
  await toggle(detail).click();
  await field(detail).fill('変更中');
  await check(detail,2).check();
  await toggle(detail).click();
  const selected=tags[1];
  await manageTag(page,selected,'当日用');
  assert.equal(await checks(detail).count(),0);
  await toggle(detail).click();
  const renamed=detail.getByRole('checkbox',{name:'当日用'});
  await renamed.waitFor();
  assert.ok(await renamed.isChecked());
  assert.equal(await field(detail).inputValue(),'変更中');
  await toggle(detail).click();
  await button(detail,'保存').click();
  const retry=button(detail,'同じ内容で再試行');
  await retry.waitFor();
  assert.equal(sent.length,1);
  assert.ok(sent[0].key);
  assert.equal(sent[0].etag,items[0].etag);
  assert.deepEqual(JSON.parse(sent[0].body),{title:'変更中',tagIds:[tags[0].id,selected.id,tags.at(-1).id]});
  await manageTag(page,selected);
  await detail.getByText(/現在の分類を確認できません/).waitFor();
  assert.equal(await button(detail,'分類の変更を取り消す').count(),0);
  await retry.click();
  await retry.waitFor();
  assert.deepEqual(sent,[sent[0],sent[0]]);
});
