import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {analyticsHtml} from '../dist/analytics-dashboard-html.js';

const {chromium,webkit}=createRequire(new URL('../../admin-web/package.json',import.meta.url))('playwright');
const hostBundle=(await build({stdin:{resolveDir:fileURLToPath(new URL('..',import.meta.url)),contents:`
  import {AppBridge,PostMessageTransport} from '@modelcontextprotocol/ext-apps/app-bridge';
  window.boot=async()=>{
    const frame=document.querySelector('iframe');
    const bridge=new AppBridge(null,{name:'Synthetic MCP Apps Host',version:'1'},{...(window.noTools?{}:{serverTools:{}})},
      {hostContext:{theme:window.theme}});
    window.callLog=[];
    const format=(n)=>new Date(Date.now()+9*3600000+n*86400000).toISOString().slice(0,10);
    const id='00000000-0000-7000-8000-000000000001';
    const daily=({from,through})=>Array.from({length:1+(Date.parse(through)-Date.parse(from))/86400000},(_,i)=>{
      const date=new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10);
      const missing=window.allUnknown||i===3,partial=i===8;
      return {date,status:missing?'unrecorded':partial?'partial':'complete',sampled:missing?null:partial,clicks:missing?null:30+(i*37)%240,
        botClicks:missing?null:0,uniqueEstimate:null,...(partial?{directCapReached:true}:{})};
    });
    const report=(args)=>({timeZone:'Asia/Tokyo',link:args.id?{id:args.id,slug:'welcome-2027'}:null,
      daily:daily(args),hourly:null,dimension:null});
    const rank=(args)=>{const count=daily(args).reduce((a,b)=>a+(b.clicks??0),0),first=Math.round(count*.58),second=Math.round(count*.3);return ({timeZone:'Asia/Tokyo',daily:daily(args).map(({date,status,sampled,directCapReached})=>({date,status,sampled,...(directCapReached?{directCapReached}:{})})),links:window.allUnknown?[]:[
      {id,slug:'welcome-2027',clicks:first},{id:'00000000-0000-7000-8000-000000000002',slug:'event-guide',clicks:second},
      {id:'00000000-0000-7000-8000-000000000003',slug:'portfolio',clicks:count-first-second}
    ],truncated:false});};
    const response=(value)=>({structuredContent:value,content:[{type:'text',text:JSON.stringify(value)}]});
    bridge.oncalltool=async({name,arguments:args})=>{
      window.callLog.push({name,args});
      if(window.failNext && name!=='get_top_links')return {isError:true,content:[{type:'text',text:'denied'}]};
      if(name==='get_top_links')return response(rank(args));
      if(name==='get_analytics_overview'||name==='get_link_analytics')return response(report(args));
      throw Error('non-analytics tool not permitted by fixture host');
    };
    bridge.onsizechange=({height})=>{if(height)frame.style.height=Math.ceil(height)+'px';};
    bridge.oninitialized=async()=>{
      const args={from:format(-13),through:format(0)};
      await bridge.sendToolInput({arguments:args});
      await bridge.sendToolResult(response(report(args)));
    };
    const connection=bridge.connect(new PostMessageTransport(frame.contentWindow,frame.contentWindow));
    frame.srcdoc=window.resourceHtml;
    await connection;
  };
`},write:false,bundle:true,minify:true,format:'iife',platform:'browser'})).outputFiles[0].text;
const screenshotDir=process.env.SHOUG_ANALYTICS_SCREENSHOTS;
if(screenshotDir)await mkdir(screenshotDir,{recursive:true});
async function setup(browser,{width=760,height=880,theme='light',noTools=false,allUnknown=false}={}){
  const page=await browser.newPage({viewport:{width,height},colorScheme:theme});
  const requests=[];await page.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
  await page.setContent('<!doctype html><html><body style="margin:0"><iframe title="分析アプリ" sandbox="allow-scripts" style="width:100%;height:860px;border:0;display:block"></iframe></body></html>');
  await page.evaluate(v=>{Object.assign(window,v);},{resourceHtml:analyticsHtml,theme,noTools,allUnknown});
  await page.addScriptTag({content:hostBundle});await page.evaluate(()=>window.boot());
  const view=page.frameLocator('iframe');
  await view.locator('#report').waitFor({state:'visible'});
  return {page,view,requests};
}

test('official AppBridge renders responsive analysis and routes only read-only calls',async()=>{
  const browser=await chromium.launch();
  try{
    const {page,view,requests}=await setup(browser);
    assert.match(await view.locator('#total').textContent(),/件/);
    assert.match(await view.locator('#quality').textContent(),/未計測/);
    await view.getByRole('button',{name:/welcome-2027 の分析を表示/}).waitFor();
    assert.equal(await view.locator('#trend .bar').count(),13);
    assert.equal(await view.locator('#trend .missing').count(),1);
    if(screenshotDir)await page.locator('iframe').screenshot({path:join(screenshotDir,'shoug-analytics-desktop-synthetic.png')});
    await view.getByRole('button',{name:'7日',exact:true}).click();
    await view.getByRole('button',{name:'7日',exact:true,pressed:true}).waitFor();
    await view.getByRole('button',{name:/welcome-2027 の分析を表示/}).waitFor();
    assert.equal(await view.locator('#daily tr').count(),7);
    await view.getByRole('button',{name:/welcome-2027 の分析を表示/}).click();
    await view.locator('#target').filter({hasText:'/welcome-2027'}).waitFor();
    assert.equal(await view.locator('#ranking').isVisible(),false);
    await view.getByRole('button',{name:'すべてのリンク'}).click();
    await view.getByRole('button',{name:/welcome-2027 の分析を表示/}).waitFor();
    const calls=await page.evaluate(()=>window.callLog);
    assert.ok(calls.some(c=>c.name==='get_link_analytics'));
    assert.ok(calls.every(c=>['get_analytics_overview','get_link_analytics','get_top_links'].includes(c.name)));
    await page.evaluate(()=>window.failNext=true);
    await view.getByRole('button',{name:'30日',exact:true}).click();
    await view.locator('#message').filter({hasText:'取得できません'}).waitFor();
    assert.equal(await view.locator('#report').isVisible(),false);
    assert.deepEqual(requests,[]);await page.close();
  }finally{await browser.close();}
});

test('WebKit phone dark mode: unknown is not zero, no horizontal overflow, host capability fallback',async()=>{
  const browser=await webkit.launch();
  try{
    const {page,view,requests}=await setup(browser,{width:390,height:900,theme:'dark'});
    await view.getByRole('button',{name:/welcome-2027 の分析を表示/}).waitFor();
    const html=await view.locator('html').evaluate(node=>({theme:node.dataset.theme,width:node.clientWidth,scroll:node.scrollWidth}));
    assert.equal(html.theme,'dark');assert.ok(html.scroll<=html.width);
    if(screenshotDir)await page.locator('iframe').screenshot({path:join(screenshotDir,'shoug-analytics-mobile-synthetic.png')});
    await page.close();assert.deepEqual(requests,[]);
    const unknown=await setup(browser,{width:320,height:850,theme:'dark',allUnknown:true,noTools:true});
    assert.equal(await unknown.view.locator('#total').textContent(),'件数不明');
    assert.equal(await unknown.view.locator('#trend').isVisible(),false);
    assert.equal(await unknown.view.getByRole('button',{name:'7日',exact:true}).isDisabled(),true);
    assert.equal(await unknown.view.locator('#ranking-message').textContent(),'このクライアントでは追加集計に対応していません。');
    assert.deepEqual(await unknown.page.evaluate(()=>window.callLog),[]);
    assert.deepEqual(unknown.requests,[]);await unknown.page.close();
  }finally{await browser.close();}
});
