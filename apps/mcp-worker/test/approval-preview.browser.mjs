import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {readFile,mkdir} from 'node:fs/promises';
import {join} from 'node:path';
const {chromium,webkit}=createRequire(new URL('../../admin-web/package.json',import.meta.url))('playwright');
const file=path=>fileURLToPath(new URL(path,import.meta.url));
const jsx=(await build({entryPoints:[file('./approval-preview/approval.ts')],bundle:true,minify:true,platform:'browser',format:'iife',write:false})).outputFiles[0].text;
const html=(await readFile(file('./approval-preview/approval.html'),'utf8')).replace('/* js */',()=>jsx.replace(/<\/script/gi,'<\\/script'));
const host=(await build({stdin:{resolveDir:file('..'),contents:`
 import {AppBridge,PostMessageTransport} from '@modelcontextprotocol/ext-apps/app-bridge';
 window.boot=async()=>{
   const frame=document.querySelector('iframe');
   const bridge=new AppBridge(null,{name:'Synthetic review host',version:'1'},{},{hostContext:{theme:window.theme}});
   window.calls=0;bridge.oncalltool=async()=>{window.calls++;throw Error('Prototype never calls tools');};
   bridge.onsizechange=({height})=>{if(height)frame.style.height=Math.ceil(height)+'px';};
   bridge.oninitialized=async()=>{
     await bridge.sendToolInput({arguments:{}});
     const data={mode:'synthetic-preview',shortUrl:'https://s.example.test/festival',revision:3,expiresAt:'2027/01/01 12:50',changes:[
       {label:'リンク名',before:'文化祭2026',after:'文化祭2027'},
       {label:'転送先',before:'https://example.com/festival/2026',after:'https://example.com/festival/2027'},
       {label:'公開状態',before:'一時停止',after:'公開'}
     ]};
     await bridge.sendToolResult({structuredContent:data,content:[{type:'text',text:'合成UI試作'}]});
   };
   const conn=bridge.connect(new PostMessageTransport(frame.contentWindow,frame.contentWindow));
   frame.srcdoc=window.prototype;await conn;
 };
`},bundle:true,platform:'browser',format:'iife',minify:true,write:false})).outputFiles[0].text;
const screenshots=process.env.SHOUG_ANALYTICS_SCREENSHOTS;if(screenshots)await mkdir(screenshots,{recursive:true});
for(const [name,engine,width,theme,action,expected] of [
 ['desktop',chromium,700,'light','承認する','デモ：承認しました。'],
 ['mobile',webkit,390,'dark','キャンセル','デモ：キャンセルしました。'],
]){
 test('Synthetic approval card '+name,async()=>{
  const browser=await engine.launch();
  try{
   const page=await browser.newPage({viewport:{width,height:850},colorScheme:theme});const requests=[];
   await page.route('**/*',route=>{requests.push(route.request().url());return route.abort();});
   await page.setContent('<body style="margin:0"><iframe title="合成承認カード" sandbox="allow-scripts" style="width:100%;height:650px;border:0;display:block"></iframe></body>');
   await page.evaluate(obj=>Object.assign(window,obj),{prototype:html,theme});
   await page.addScriptTag({content:host});await page.evaluate(()=>window.boot());
   const f=page.frameLocator('iframe');await f.getByText('文化祭2027',{exact:true}).waitFor();
   assert.equal(await f.getByRole('button',{name:'承認する'}).isEnabled(),true);
   const size=await f.locator('html').evaluate(n=>({width:n.clientWidth,scroll:n.scrollWidth}));assert.ok(size.scroll<=size.width);
   if(screenshots)await page.locator('iframe').screenshot({path:join(screenshots,'shoug-approval-'+name+'-synthetic.png')});
   await f.getByRole('button',{name:action}).click();assert.ok((await f.locator('#result').textContent()).includes(expected));
   assert.equal(await f.getByRole('button',{name:'承認する'}).isDisabled(),true);
   assert.equal(await f.getByRole('button',{name:'キャンセル'}).isDisabled(),true);
   assert.equal(await page.evaluate(()=>window.calls),0);assert.deepEqual(requests,[]);
  }finally{await browser.close();}
 });
}
