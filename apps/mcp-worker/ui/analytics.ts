import {App,applyHostStyleVariables,applyDocumentTheme,type McpUiHostContext} from '@modelcontextprotocol/ext-apps';
import {dashboardInput,dashboardOutput,reportFor,rankFor,periodOf,summarize,day,type DashboardInput,type DashboardReport,type DashboardRanking,type Period} from '../src/analytics-dashboard-model.js';

const el=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const svg=el<HTMLElement>('trend') as unknown as SVGSVGElement;
const fmt=new Intl.NumberFormat('ja-JP');
const number=(n:number|null)=>n===null?'不明':fmt.format(n);
const today=(offset=0)=>new Date(Date.now()+9*3600000+offset*day).toISOString().slice(0,10);
const preset=(n:number)=>({from:today(1-n),through:today()});
const app=new App({name:'Shoug Link Analytics',version:'1.0.0'},{},{autoResize:true});
const labels={complete:'集計済み',partial:'一部のみ',missing:'欠測',unrecorded:'未集計'};
let ready=false,closed=false,request=0,initial:DashboardInput|undefined,current:DashboardInput|undefined,lastInitial:DashboardReport|undefined,rendered:DashboardReport|undefined,busy=false;
let chartWidth=0;
function status(value:string,error=false){el('message').textContent=value;el('message').dataset.error=error?'yes':'no';}
function theme(context?:McpUiHostContext){
  if(context?.theme){applyDocumentTheme(context.theme);document.documentElement.dataset.theme=context.theme;}
  if(context?.styles?.variables)applyHostStyleVariables(context.styles.variables);
}
function node(tag:string,text?:string,cls?:string){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function mark(tag:string,attrs:Record<string,string|number>,text?:string,parent:SVGElement=svg) {
  const n=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [name,value] of Object.entries(attrs))n.setAttribute(name,String(value));
  if(text!==undefined)n.textContent=text;parent.append(n);return n;
}
function chart(r:DashboardReport) {
  svg.replaceChildren();
  const rows=r.daily,peak=Math.max(1,...rows.flatMap(x=>x.clicks===null?[]:[x.clicks])),max=Math.max(4,Math.ceil(peak/4)*4);
  const empty=rows.every(x=>x.clicks===null);el('empty-chart').hidden=!empty;svg.style.display=empty?'none':'';
  if(empty)return;
  chartWidth=Math.max(250,Math.round(svg.clientWidth));svg.setAttribute('viewBox','0 0 '+chartWidth+' 190');
  const left=fmt.format(max).length>7?80:50,right=chartWidth-12,top=18,bottom=156,w=right-left,h=bottom-top,step=w/rows.length;
  for(let i=0;i<=4;i++){
    const y=bottom-h*i/4,v=max*i/4;
    mark('line',{x1:left,x2:right,y1:y,y2:y,class:'grid'});mark('text',{x:left-8,y:y+4,'text-anchor':'end',fill:'currentColor'},fmt.format(Math.round(v)));
  }
  let path='',connected=false;
  for(const [i,row] of rows.entries()){
    const x=left+step*(i+.5);
    if(row.clicks===null){mark('circle',{cx:x,cy:bottom-2,r:Math.min(3,step*.22),class:'missing'});connected=false;continue;}
    const y=bottom-h*row.clicks/max;
    const bar=mark('rect',{x:x-step*.34,y:Math.min(y,bottom-1),width:step*.68,height:Math.max(1,bottom-y),rx:Math.min(3,step*.12),class:row.status==='complete'&&!row.sampled&&!row.directCapReached?'bar':'bar partial'});
    mark('title',{},row.date+'：'+number(row.clicks)+'件（'+labels[row.status]+'）',bar);
    path+=(connected?' L ':' M ')+x+' '+y;connected=true;
    if(rows.length<=14)mark('circle',{cx:x,cy:y,r:2.8,class:'dot'});
  }
  mark('path',{d:path,class:'line'});
  const ticks=[0,Math.floor((rows.length-1)/2),rows.length-1].filter((v,i,a)=>a.indexOf(v)===i);
  for(const i of ticks){mark('text',{x:left+step*(i+.5),y:178,'text-anchor':i===0?'start':i===rows.length-1?'end':'middle',fill:'currentColor'},rows[i]!.date.slice(5).replace('-','/'));}
}
function canCall(){return ready&&!closed&&!!app.getHostCapabilities()?.serverTools;}
function updateControls(input:DashboardInput|undefined){
  el('controls').hidden=!input;const id=input?.id;
  el('all-links').hidden=!id;el('all-links').setAttribute('aria-disabled',String(busy||!canCall()));
  (el('all-links') as HTMLButtonElement).disabled=busy||!canCall();
  for(const b of document.querySelectorAll<HTMLButtonElement>('[data-days]')){
    const p=preset(Number(b.dataset.days));b.setAttribute('aria-pressed',String(p.from===input?.from&&p.through===input.through));b.disabled=busy||!canCall();
  }
  for(const control of document.querySelectorAll<HTMLInputElement|HTMLButtonElement>('#period input,#period button'))control.disabled=busy||!canCall();
  if(!input)return;
  el('range').textContent=input.from+' 〜 '+input.through+'（JST）';
  for(const field of ['from','through'] as const){const v=el<HTMLInputElement>(field);v.max=today();v.value=input[field];}
}
function blank(){rendered=undefined;el('report').hidden=true;el('target').replaceChildren();el('ranking-items').replaceChildren();svg.replaceChildren();el('daily').replaceChildren();}
function draw(r:DashboardReport){
  const s=summarize(r);el('report').hidden=false;
  el('target').textContent=r.link?'/'+r.link.slug:'すべてのリンク';
  const total=el('total');total.replaceChildren(document.createTextNode(s.clicks===null?'件数不明':number(s.clicks)));
  if(s.clicks!==null)total.append(node('span','件','unit'));
  const q=[s.incomplete?'観測 '+s.observed+'/'+r.daily.length+'日・未計測あり':'',s.uncertain?'サンプリング判定不明':'',s.sampled?'サンプリングあり':'',s.capped?'計測上限に到達':''].filter(Boolean);
  const quality=el('quality');quality.hidden=q.length===0;quality.textContent=q.join(' · ')+(q.length?'（観測できた範囲の値）':'');
  const daily=el('daily');daily.replaceChildren();
  for(const row of r.daily){
    const tr=node('tr');tr.append(node('td',row.date),node('td',number(row.clicks)),node('td',labels[row.status]+(row.sampled?'・推定':'')+(row.directCapReached?'・上限':'')));daily.append(tr);
  }
  rendered=r;chart(r);
  el('ranking').hidden=!!r.link;el('ranking-items').replaceChildren();el('ranking-message').textContent=r.link?'':'上位リンクを取得しています…';
}
function drawRank(r:DashboardRanking){
  const items=el('ranking-items');items.replaceChildren();const max=Math.max(1,...r.links.map(l=>l.clicks));
  const info=[r.daily.some(d=>d.status!=='complete'||d.sampled===null||d.directCapReached)?'観測範囲のみ':'',r.daily.some(d=>d.sampled===true)?'サンプリングあり':'',r.truncated?'上位のみ表示':''].filter(Boolean);
  el('ranking-message').textContent=r.links.length?info.join(' · '):'表示できる上位リンクはありません。'+(info.length?'（'+info.join(' · ')+'）':'');
  for(const [i,l] of r.links.entries()){
    const li=node('li'),button=document.createElement('button');button.type='button';button.className='rank';
    const head=node('span',undefined,'rank-head');head.append(node('span',String(i+1),'rank-index'),node('span','/'+l.slug,'rank-slug'),node('span',fmt.format(l.clicks),'rank-value'));button.append(head);
    const track=node('span',undefined,'rank-track'),fill=node('span',undefined,'rank-fill');fill.style.width=l.clicks/max*100+'%';track.style.display='block';track.append(fill);button.append(track);
    button.disabled=busy||!canCall();button.setAttribute('aria-label','/'+l.slug+' の分析を表示：'+fmt.format(l.clicks)+'件');
    button.addEventListener('click',()=>{if(current)void refresh({...current,id:l.id});});li.append(button);items.append(li);
  }
}
async function ranking(args:Period,generation:number){
  if(!canCall()){el('ranking-message').textContent='このクライアントでは追加集計に対応していません。';return;}
  try{
    const r=await app.callServerTool({name:'get_top_links',arguments:{from:args.from,through:args.through,limit:10}},{timeout:15000});
    if(closed||generation!==request)return;
    const data=!r.isError&&rankFor(r.structuredContent,args,10);
    if(!data)throw Error('rank unavailable');drawRank(data);
  }catch{if(!closed&&generation===request){el('ranking-items').replaceChildren();el('ranking-message').textContent='上位リンクを取得できません。';}}
}
function finish(r:DashboardReport,input:DashboardInput,seq:number){
  if(closed||request!==seq)return;busy=false;current=input;updateControls(current);status('');draw(r);
  if(!r.link)void ranking(input,seq);
}
async function refresh(value:DashboardInput){
  if(busy||!canCall())return;
  const parsed=dashboardInput.safeParse(value);
  if(!parsed.success){status('期間は今日までの90日以内で指定してください。',true);return;}
  const input=parsed.data,seq=++request;current=input;busy=true;blank();updateControls(current);status('分析結果を取得しています…');
  try{
    const {id,...range}=input;
    const res=await app.callServerTool({name:id?'get_link_analytics':'get_analytics_overview',arguments:id?{id,...range}:range},{timeout:15000});
    if(closed||request!==seq)return;
    const data=!res.isError&&reportFor(res.structuredContent,input);
    if(!data)throw Error('report unavailable');finish(data,input,seq);
  }catch{if(!closed&&request===seq){busy=false;blank();updateControls(current);status('分析を取得できません。期間や接続を確認してください。',true);}}
}
function acceptInitial(result:unknown){
  const parsed=dashboardOutput.safeParse(result);
  if(!parsed.success){blank();status('分析結果を表示できません。',true);return;}
  const input=initial??{...periodOf(parsed.data),...(parsed.data.link?{id:parsed.data.link.id}:{})};
  const r=reportFor(parsed.data,input);
  if(!r){blank();status('分析結果の期間が一致しません。',true);return;}
  if(!ready){lastInitial=r;return;}finish(r,input,++request);
}
app.ontoolinput=({arguments:args})=>{const p=dashboardInput.safeParse(args);if(p.success)initial=p.data;};
app.ontoolresult=(result)=>{if(result.isError){blank();status('分析を取得できません。',true);return;}acceptInitial(result.structuredContent);};
app.ontoolcancelled=()=>{blank();status('分析はキャンセルされました。');};
app.onhostcontextchanged=theme;
const observer=new ResizeObserver(()=>{if(rendered&&!closed&&Math.abs(svg.clientWidth-chartWidth)>1&&svg.clientWidth>0)chart(rendered);});observer.observe(svg);
app.onteardown=async()=>{closed=true;request++;observer.disconnect();blank();return {};};
for(const b of document.querySelectorAll<HTMLButtonElement>('[data-days]'))b.addEventListener('click',()=>{if(current)void refresh({...preset(Number(b.dataset.days)),...(current.id?{id:current.id}:{})});});
el('all-links').addEventListener('click',()=>{if(current)void refresh({from:current.from,through:current.through});});
// MCP Apps renders in a scripts-only sandbox. Native form submission is
// blocked by both the host and the resource CSP; use an explicit UI action.
el('apply-period').addEventListener('click',()=>{
  if(current)void refresh({from:el<HTMLInputElement>('from').value,through:el<HTMLInputElement>('through').value,...(current.id?{id:current.id}:{})});
});
app.connect(undefined,{timeout:10000}).then(()=>{
  ready=true;theme(app.getHostContext());
  if(lastInitial){acceptInitial(lastInitial);lastInitial=undefined;}
}).catch(()=>status('このクライアントではグラフ表示に対応していません。ツールのテキスト結果をご確認ください。',true));
