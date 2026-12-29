import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, webkit } from 'playwright';
import { createServer } from 'vite';
import { setup, secondary } from '../../admin-worker/test/fixture.mjs';
import { linkId, seedSearch } from '../../admin-worker/test/search-fixture.mjs';
import { button, closeLink, openLink } from './ui.mjs';

let server, browser, origin;
before(async () => {
  server = await createServer({
    root:fileURLToPath(new URL('../', import.meta.url)), envFile:false,
    define:{ 'import.meta.env.VITE_WEB_API_ENABLED':'"true"' },
    server:{ host:'127.0.0.1', port:0, strictPort:true, hmr:false }, logLevel:'error',
  });
  await server.listen(0);
  origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  browser = await (process.env.SHOUG_WORKSPACE_BROWSER === 'webkit' ? webkit : chromium).launch();
});
after(async () => { await browser?.close(); await server?.close(); });

const host = [63,63,63,56].map(n=>'d'.repeat(n)).join('.')+'.test';
const slug = 'a-b_'.repeat(16);
const target = 'https://short.test/ref-2';
const destination = 'https://destination.test/article';
const privateUrl = destination+'?private=sample#fragment';

async function workspace(t,width) {
  // Reuse the signed in-memory Admin list handler and its real SQL predicates.
  const {db,get} = setup(t,{permissions:['links:read']});
  seedSearch(db);
  db.prepare("INSERT INTO domains VALUES (?,?,'active',0,123,123,123)").run(linkId(10003),host);
  for (const [id,domain,name,url] of [[linkId(10001),secondary,'ref-2',destination],[linkId(10002),linkId(10003),slug,privateUrl]]) {
    db.prepare(`INSERT INTO links(id,destination_url,title,status,redirect_status,is_favorite,query_policy,
      revision,created_at,updated_at) VALUES (?,?,'別の資料','active',302,0,'discard',1,1800000000000,1800000000000)`).run(id,url);
    db.prepare('INSERT INTO public_urls VALUES (?,?,?,?,1,1,1800000000000,NULL)').run(id,id,domain,name);
  }
  const context = await browser.newContext({viewport:{width,height:800}, serviceWorkers:'block',
    isMobile:width===320, hasTouch:width===320, colorScheme:width===320?'dark':'light'});
  const page = await context.newPage();
  const errors = [], reads = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', error=>errors.push(error.message));
  t.after(async ()=>{ await context.close(); assert.deepEqual(errors,[]); });
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
    async writeText(value) { window.copied = value; },
  }}));
  await context.route('**/*', async route=>{
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin || request.method() !== 'GET') {
      errors.push('Unexpected external request or write');
      return route.abort();
    }
    if (!url.pathname.startsWith('/internal/api/')) return route.continue();
    const path = url.pathname.slice('/internal/api'.length);
    if (path === '/links') reads.push(Object.fromEntries(url.searchParams));
    const response = await get(path+url.search);
    return route.fulfill({status:response.status,json:await response.json()});
  });
  await page.goto(origin);
  const rows = page.getByRole('listitem');
  await rows.first().waitFor();
  const input = page.getByRole('searchbox');
  async function search(value) {
    await input.fill(value);
    await input.press('Enter');
  }
  return {page,rows,reads,search};
}

for (const width of [1280,320]) test('full primary URL, similarly named rows and trash at '+width,async t=>{
  const {page,rows,reads,search} = await workspace(t,width);
  const exact = button(page,'短縮URLで探す');
  const more = button(page,'続きを探す');
  await search(target);
  await page.getByText('条件に合うリンクがありません。').waitFor();
  assert.equal(reads.at(-1).q,target);
  assert.ok((await exact.boundingBox()).height>=48);
  await exact.click();
  await page.getByText(/候補を400件/).waitFor();
  assert.equal(reads.filter(query=>query.q==='ref-2').length,2);
  assert.equal(await rows.count(),0);
  assert.equal(await button(page,'エクスポート').count(),0);
  assert.equal(await page.getByRole('navigation',{name:'一覧のページ'}).count(),0);
  await more.click();
  await page.getByText(/候補を800件/).waitFor();
  await more.click();
  await button(rows,target+' をコピー').waitFor();
  assert.equal(await rows.count(),1);
  assert.equal(reads.filter(query=>query.q==='ref-2').length,6);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await button(rows,target+' をコピー').click();
  await page.getByText('コピーしました。').waitFor();
  assert.equal(await page.evaluate(()=>window.copied),target);
  await openLink(page,rows);
  await closeLink(page);
  await button(page,'通常検索に戻る').click();
  await page.getByText('条件に合うリンクがありません。').waitFor();
  const pasted = width===320 ? 'HTTPS://Other-short.Test/ReF-2' : 'https://other-short.test/ref-2';
  await search(pasted);
  await exact.click();
  await button(rows,'https://other-short.test/ref-2 をコピー').waitFor();
  assert.equal(await rows.count(),1);
  assert.equal(await page.getByRole('searchbox').inputValue(),pasted);
  assert.equal(reads.at(-1).q,'ref-2');
  await button(page,'通常検索に戻る').click();
  await page.getByText('条件に合うリンクがありません。').waitFor();
  assert.equal(reads.at(-1).q,pasted);
  await search('https://short.test/ref-101');
  await exact.click();
  await page.getByText('この条件で一致する主URLはありません。').waitFor();
  await button(page,'ごみ箱で探す').click();
  await button(rows,'https://short.test/ref-101 をコピー').waitFor();
  assert.equal(reads.at(-1).status,'deleted');
  assert.equal(reads.at(-1).q,'ref-101');
  assert.equal(new URL(page.url()).search,'?status=deleted');
  await page.getByRole('combobox',{name:'状態'}).selectOption('active');
  await page.getByText('この条件で一致する主URLはありません。').waitFor();
  assert.equal(reads.at(-1).status,'active');
  assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
});

test('long URL, ordinary destination, private query and free text retain separate scopes',async t=>{
  const {page,rows,reads,search} = await workspace(t,320);
  const maxUrl = 'https://'+host+'/'+slug;
  await search(maxUrl.toUpperCase());
  await page.getByText(/主URLのみ/).waitFor();
  await button(rows,maxUrl+' をコピー').waitFor();
  assert.deepEqual(reads.at(-1),{q:slug,limit:'200'});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await search(maxUrl+'x');
  await page.getByText(/326文字まで/).waitFor();
  await search(destination);
  await button(page,'短縮URLで探す').waitFor();
  await rows.nth(1).waitFor();
  assert.deepEqual(reads.at(-1),{q:destination});
  await search(privateUrl);
  await rows.nth(1).waitFor({state:'detached'});
  await button(rows,maxUrl+' をコピー').waitFor();
  assert.deepEqual(reads.at(-1),{q:privateUrl});
  assert.equal(await button(page,'短縮URLで探す').count(),0);
  assert.equal(page.url(),origin+'/');
  assert.equal(await page.evaluate(()=>history.state),null);
  await search('開発資料');
  await rows.first().getByText(/開発資料/).waitFor();
  assert.deepEqual(reads.at(-1),{q:'開発資料'});
  assert.equal(new URL(page.url()).searchParams.get('q'),'開発資料');
});

test('a failed continuation retries its own cursor and a changed query cancels the next read',async t=>{
  const {page,rows,reads,search} = await workspace(t,1280);
  await search(target);
  await button(page,'短縮URLで探す').click();
  await page.getByText(/候補を400件/).waitFor();
  const candidates = url=>url.pathname==='/internal/api/links' && url.searchParams.has('cursor');
  let interrupted;
  await page.route(candidates,route=>{
    interrupted = new URL(route.request().url()).searchParams.get('cursor');
    return route.fulfill({status:429});
  },{times:1});
  await button(page,'続きを探す').click();
  await page.getByText(/しばらく待って/).waitFor();
  assert.equal(await rows.count(),0);
  assert.equal(await button(page,'ごみ箱で探す').count(),0);
  await button(page,'再試行').click();
  await page.getByText(/候補を800件/).waitFor();
  assert.equal(reads.at(-2).cursor,interrupted);

  const release = Promise.withResolvers();
  const pending = page.waitForRequest(req=>candidates(new URL(req.url())));
  await page.route(candidates,async route=>{
    await release.promise;
    await route.fulfill({status:429});
  },{times:1});
  try {
    await button(page,'続きを探す').click();
    await pending;
    await search(destination);
    await rows.nth(1).waitFor();
  } finally { release.resolve(); }
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await rows.count(),2);
  assert.equal(await page.getByRole('alert').count(),0);
  assert.equal(reads.at(-1).q,destination);
});
