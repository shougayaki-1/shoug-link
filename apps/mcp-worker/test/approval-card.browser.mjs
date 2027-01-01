import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {approvalCardHtml} from '../dist/approval-card-html.js';
import {projectApprovalPreview} from '../../admin-worker/dist/mcp-approval-preview.js';

const {chromium,webkit}=createRequire(new URL('../../admin-web/package.json',import.meta.url))('playwright');
const actionId='00000000-0000-7000-8000-000000000001',linkId='00000000-0000-7000-8000-000000000002';
const receipt={actionId,linkId,expectedRevision:3,kind:'edit',status:'pending',expiresAt:new Date(Date.now()+600000).toISOString(),appliedRevision:null,
  approvalUrl:'https://link-dev.shoug.org/approvals/'+actionId};
const settings={title:'文化祭2026',destinationUrl:'https://example.test/private-old?secret=synthetic-old',status:'paused',
  folder:null,tags:[],startsAt:null,expiresAt:null,isFavorite:false};
const preview=projectApprovalPreview({receipt,shortUrl:'https://s-dev.shoug.org/fixture-festival',before:settings,
  after:{...settings,title:'文化祭2027',destinationUrl:'https://example.test/private-new?secret=synthetic-new',startsAt:'2027-04-01T00:00:00.000Z'}});
const terminal=(status)=>({receipt:{...receipt,status,appliedRevision:status==='applied'?4:null},target:null,changes:[]});
const hostCode=(await build({stdin:{resolveDir:fileURLToPath(new URL('..',import.meta.url)),contents:`
 import {AppBridge,PostMessageTransport} from '@modelcontextprotocol/ext-apps/app-bridge';
 window.boot=async()=>{
   const frame=document.querySelector('iframe');
   const bridge=new AppBridge(null,{name:'Synthetic approval host',version:'1'},{...(window.noTools?{}:{serverTools:{}}),...(window.noOpen?{}:{openLinks:{}})},{hostContext:{theme:window.theme}});
   window.calls=[];window.opens=[];
   const result=value=>({structuredContent:value,content:[{type:'text',text:JSON.stringify(value)}]});
   bridge.oncalltool=async ({name,arguments:args})=>{
     window.calls.push({name,args});
     if(name!=='get_pending_action_preview'||args.actionId!==window.initialReceipt.actionId)throw Error('unexpected tool operation');
     if(window.failRead)return {isError:true,content:[{type:'text',text:'denied'}]};
     return result(window.currentPreview);
   };
   bridge.onopenlink=async({url})=>{
     window.opens.push(url);
     if(url!==window.initialReceipt.approvalUrl)throw Error('wrong URL');
     return window.rejectOpen?{isError:true}:{};
   };
   bridge.onsizechange=({height})=>{if(height)frame.style.height=Math.ceil(height)+'px';};
   bridge.oninitialized=async()=>{
     // The model input is deliberately not used as approval authority.
     await bridge.sendToolInput({arguments:{actionId:'00000000-0000-7000-8000-000000000099'}});
     await bridge.sendToolResult(result(window.initialResult));
   };
   const conn=bridge.connect(new PostMessageTransport(frame.contentWindow,frame.contentWindow));
   frame.srcdoc=window.card;await conn;
 };
`},bundle:true,platform:'browser',format:'iife',minify:true,write:false})).outputFiles[0].text;
const screenshots=process.env.SHOUG_APPROVAL_SCREENSHOTS;if(screenshots)await mkdir(screenshots,{recursive:true});
async function setup(browser,{width=700,theme='light',initial=receipt,response=preview,rejectOpen=false,noTools=false,noOpen=false}={}){
 const page=await browser.newPage({viewport:{width,height:850},colorScheme:theme});const requests=[];
 await page.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
 await page.setContent('<body style="margin:0"><iframe title="変更申請" sandbox="allow-scripts" style="width:100%;height:700px;border:0;display:block"></iframe></body>');
 await page.evaluate(v=>Object.assign(window,v),{card:approvalCardHtml,theme,initialReceipt:initial.receipt??initial,initialResult:initial,currentPreview:response,rejectOpen,noTools,noOpen});
 await page.addScriptTag({content:hostCode});await page.evaluate(()=>window.boot());
 const frame=page.frameLocator('iframe');
 await frame.locator('#badge').waitFor({state:'visible'});
 return {page,frame,requests};
}
test('official AppBridge: proposal receipt -> checked stored preview -> owner Web URL -> confirmed state',async()=>{
 const browser=await chromium.launch();
 try{
  const {page,frame,requests}=await setup(browser);
  await frame.getByText('文化祭2027',{exact:true}).waitFor();
  assert.equal(await frame.locator('#badge').textContent(),'本人の承認待ち');
  assert.ok((await frame.locator('#change-list').textContent()).includes('同じホスト内の転送先変更'));
  assert.ok(!(await frame.locator('body').textContent()).includes('synthetic-old'));
  assert.ok(!(await frame.locator('body').textContent()).includes('private-new'));
  if(screenshots)await page.locator('iframe').screenshot({path:join(screenshots,'shoug-approval-card-desktop.png')});
  await frame.getByRole('button',{name:/承認・却下する/}).click();
  await frame.locator('#message').filter({hasText:'管理画面で本人確認'}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.opens),[receipt.approvalUrl]);
  assert.equal(await frame.locator('#badge').textContent(),'本人の承認待ち','Opening Web cannot claim approval');
  // Simulated independent Web operation changes only the synthetic host's
  // readback fixture; the widget has no mutation tool or direct Web access.
  await page.evaluate(v=>window.currentPreview=v,terminal('applied'));
  await frame.getByRole('button',{name:'状態を確認'}).click();
  await frame.locator('#outcome').filter({hasText:'反映済み（第4版）'}).waitFor();
  assert.equal(await frame.getByRole('button',{name:/承認・却下する/}).isDisabled(),true);
  assert.equal(await frame.locator('#diff').isVisible(),false);
  assert.ok((await page.evaluate(()=>window.calls)).every(c=>c.name==='get_pending_action_preview'&&c.args.actionId===receipt.actionId));
  assert.deepEqual(requests,[]);
 }finally{await browser.close();}
});
test('WebKit mobile: exact stored preview, host refusal fallback, authoritative rejection, no external data or writes',async()=>{
 const browser=await webkit.launch();
 try{
  const {page,frame,requests}=await setup(browser,{width:390,theme:'dark',initial:preview,rejectOpen:true});
  await frame.getByText('文化祭2027',{exact:true}).waitFor();
  const size=await frame.locator('html').evaluate(n=>({width:n.clientWidth,scroll:n.scrollWidth,theme:n.dataset.theme}));
  assert.ok(size.scroll<=size.width);assert.equal(size.theme,'dark');
  if(screenshots)await page.locator('iframe').screenshot({path:join(screenshots,'shoug-approval-card-mobile.png')});
  await frame.getByRole('button',{name:/承認・却下する/}).click();
  await frame.locator('#fallback').waitFor({state:'visible'});
  assert.equal(await frame.locator('#approval-url').inputValue(),receipt.approvalUrl);
  assert.equal(await frame.locator('#badge').textContent(),'本人の承認待ち');
  await page.evaluate(v=>window.currentPreview=v,terminal('rejected'));
  await frame.getByRole('button',{name:'状態を確認'}).click();
  await frame.locator('#outcome').filter({hasText:'却下しました'}).waitFor();
  assert.equal(await frame.getByRole('button',{name:/承認・却下する/}).isDisabled(),true);
  assert.equal(await frame.locator('#fallback').isVisible(),false);assert.deepEqual(requests,[]);
 }finally{await browser.close();}
});
test('wrong receipt/absent read permission clears the card; host without bridge tools shows manual Web link only',async()=>{
 const browser=await chromium.launch();
 try{
  const {page,frame,requests}=await setup(browser,{initial:preview});
  await frame.getByText('文化祭2027',{exact:true}).waitFor();
  const bad={...preview,receipt:{...receipt,approvalUrl:'https://unrelated.test/approvals/'+actionId}};
  await page.evaluate(v=>window.currentPreview=v,bad);
  await frame.getByRole('button',{name:'状態を確認'}).click();
  await frame.locator('#message').filter({hasText:'取得できません'}).waitFor();
  assert.equal(await frame.locator('#target').isVisible(),false);
  assert.equal(await frame.locator('#diff').isVisible(),false);
  assert.equal(await frame.getByRole('button',{name:/承認・却下する/}).isDisabled(),true);
  assert.deepEqual(await page.evaluate(()=>window.opens),[]);assert.deepEqual(requests,[]);
  await page.close();
  const missing=await setup(browser,{noTools:true,noOpen:true});
  await missing.frame.locator('#fallback').waitFor({state:'visible'});
  assert.equal(await missing.frame.locator('#approval-url').inputValue(),receipt.approvalUrl);
  assert.equal(await missing.frame.getByRole('button',{name:/承認・却下する/}).isDisabled(),true);
  assert.deepEqual(await missing.page.evaluate(()=>window.calls),[]);assert.deepEqual(missing.requests,[]);
  await missing.page.close();
  const elapsedReceipt={...receipt,expiresAt:new Date(Date.now()-1000).toISOString()};
  const elapsed=await setup(browser,{initial:{...preview,receipt:elapsedReceipt}});
  assert.equal(await elapsed.frame.getByRole('button',{name:/承認・却下する/}).isDisabled(),true);
  assert.equal(await elapsed.frame.locator('#fallback').isVisible(),false);
  await elapsed.page.close();
 }finally{await browser.close();}
});
