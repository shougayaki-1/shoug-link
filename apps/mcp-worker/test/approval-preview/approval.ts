// Non-production prototype: no actual mutation or API resource is registered.
import {App,applyDocumentTheme} from '@modelcontextprotocol/ext-apps';
import {z} from 'zod';
const fixture=z.strictObject({mode:z.literal('synthetic-preview'),shortUrl:z.literal('https://s.example.test/festival'),
  revision:z.literal(3),expiresAt:z.string(),changes:z.array(z.strictObject({label:z.string().max(100),before:z.string().max(200),after:z.string().max(200)})).min(1).max(5)});
const app=new App({name:'Shoug Link Approval Preview',version:'0.1.0'},{},{autoResize:true});
const id=(s:string)=>document.getElementById(s)!;
const approve=id('approve') as HTMLButtonElement,cancel=id('cancel') as HTMLButtonElement;
const result=id('result'),list=id('change-list');
function node(tag:string,text?:string,cls?:string){const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;}
app.ontoolresult=(value)=>{
  const p=fixture.safeParse(value.structuredContent);if(value.isError||!p.success)return;
  const data=p.data;id('short-url').textContent=data.shortUrl;id('revision').textContent='現在の版：'+data.revision;
  id('expiry').textContent='確認期限（例）：'+data.expiresAt+' JST';
  list.replaceChildren();
  for(const row of data.changes){
    const outer=node('div',undefined,'change'+(Math.max(row.before.length,row.after.length)>24?' long-value':'')),heading=node('strong',row.label),changes=node('div',undefined,'changes');
    const old=node('div',undefined,'old'),next=node('div',undefined,'new'),arrow=node('div','→','arrow');arrow.setAttribute('aria-hidden','true');
    old.append(node('span','変更前','label'),node('span',row.before));next.append(node('span','変更後','label'),node('span',row.after));changes.append(old,arrow,next);outer.append(heading,changes);list.append(outer);
  }
  approve.disabled=false;cancel.disabled=false;
};
function decision(accepted:boolean){
  if(approve.disabled||cancel.disabled)return;
  approve.disabled=true;cancel.disabled=true;
  result.hidden=false;result.textContent=accepted?'デモ：承認しました。実データは変更されていません。':'デモ：キャンセルしました。実データは変更されていません。';
  // Deliberately no tool call, message, Web access, write, or host credential.
}
approve.addEventListener('click',()=>decision(true));cancel.addEventListener('click',()=>decision(false));
app.onhostcontextchanged=({theme})=>{if(theme){applyDocumentTheme(theme);document.documentElement.dataset.theme=theme;}};
app.connect(undefined,{timeout:10000}).then(()=>{const theme=app.getHostContext()?.theme;if(theme){applyDocumentTheme(theme);document.documentElement.dataset.theme=theme;}}).catch(()=>{result.hidden=false;result.textContent='MCP Appsホストに接続できません。';});
