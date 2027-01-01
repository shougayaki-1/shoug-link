import {App,applyDocumentTheme,applyHostStyleVariables,type McpUiHostContext} from '@modelcontextprotocol/ext-apps';
import {checkedApprovalReceipt,checkedPreview,matchedApprovalRevision,type ApprovalPreview} from '../src/approval-card-model.js';
import type {ApprovalReceipt} from '@shoug-link/admin-contract/mcp-approval';
import type {ApprovalPreviewDiff} from '@shoug-link/admin-contract/mcp-approval-preview';

const app=new App({name:'Shoug Link Approval Card',version:'1.0.0'},{},{autoResize:true});
const el=<T extends HTMLElement=HTMLElement>(id:string)=>document.getElementById(id) as T;
const open=el<HTMLButtonElement>('open'),refreshButton=el<HTMLButtonElement>('refresh');
const stateText={pending:'本人の承認待ち',applied:'反映済み',rejected:'却下済み',expired:'期限切れ',stale:'古い版'};
const actionText={edit:'リンクの編集',status:'公開状態の変更',trash:'ごみ箱へ移動',restore:'ごみ箱から復元'};
const fieldText={title:'リンク名',destination:'転送先ホスト',status:'公開状態',folder:'フォルダ',tags:'タグ',startsAt:'開始日時',expiresAt:'終了日時',isFavorite:'お気に入り'};
const publicStatus={active:'公開',paused:'停止',deleted:'ごみ箱'};
const fmt=new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',fractionalSecondDigits:3,hourCycle:'h23'});
const date=(t:string|null)=>t===null?'指定なし':fmt.format(new Date(t))+' JST';
let current:ApprovalReceipt|undefined,preview:ApprovalPreview|undefined,ready=false,closed=false,busy=false,request=0,awaitingWeb=false,previewFailed=false,expiryTimer:number|undefined;
const canRead=()=>ready&&!closed&&!!app.getHostCapabilities()?.serverTools;
type LegacyOpen={openExternal?: (params:{href:string;redirectUrl:false})=>void|Promise<unknown>};
const legacy=()=>((window as typeof window&{openai?:LegacyOpen}).openai);
const canOpen=()=>ready&&!closed&&(!!app.getHostCapabilities()?.openLinks||typeof legacy()?.openExternal==='function');
const expiredLocally=()=>!!current&&Date.parse(current.expiresAt)<=Date.now();
function node(tag:string,text?:string,cls?:string){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function message(value:string,error=false){el('message').textContent=value;el('message').dataset.error=String(error);}
function theme(ctx?:McpUiHostContext){if(ctx?.theme){applyDocumentTheme(ctx.theme);document.documentElement.dataset.theme=ctx.theme;}if(ctx?.styles?.variables)applyHostStyleVariables(ctx.styles.variables);}
function clearDetails(){preview=undefined;el('target').hidden=true;el('diff').hidden=true;el('link-title').replaceChildren();el('short-url').replaceChildren();el('change-list').replaceChildren();}
function showFallback(){if(!current||current.status!=='pending'||expiredLocally()||previewFailed)return;
  el('fallback').hidden=false;el<HTMLInputElement>('approval-url').value=current.approvalUrl;
}
function buttons(){
  const pending=current?.status==='pending';
  refreshButton.disabled=busy||!current||!canRead();
  open.disabled=busy||!pending||expiredLocally()||previewFailed||(!preview&&canRead())||!canOpen();
  el('actions').hidden=!current;
  el('hint').hidden=!pending;
  if(!pending||previewFailed||expiredLocally()){el('fallback').hidden=true;el<HTMLInputElement>('approval-url').value='';}
  if(ready&&pending&&!canOpen()&&!previewFailed&&!expiredLocally()&&(preview||!canRead()))showFallback();
}
function receiptDisplay(r:ApprovalReceipt) {
  current=r;el('heading').textContent=actionText[r.kind]+'を確認';
  const badge=el('badge');badge.hidden=false;badge.dataset.status=r.status;badge.textContent=stateText[r.status];
  el('subtitle').textContent=r.status==='pending'?'まだ変更は反映されていません。':'現在の申請状態を表示しています。';
  el('expiry').hidden=r.status!=='pending';el('expiry').textContent='承認期限 '+date(r.expiresAt)+' ・ 現在の版 '+r.expectedRevision;
  const outcome=el('outcome');outcome.hidden=r.status==='pending';outcome.dataset.status=r.status;
  outcome.textContent=r.status==='applied'?'本人の承認により反映済み（第'+r.appliedRevision+'版）':r.status==='rejected'?'本人が却下しました。変更は反映されていません。':r.status==='expired'?'承認期限が切れました。変更は反映されていません。':r.status==='stale'?'リンクの版が変更されています。新しい申請が必要です。':'';
  if(expiryTimer!==undefined)clearTimeout(expiryTimer);
  if(r.status==='pending'){
    const remaining=Date.parse(r.expiresAt)-Date.now();
    if(remaining<=0)message('表示上の承認期限が過ぎています。状態を確認してください。');
    else expiryTimer=window.setTimeout(()=>{if(current&&current.status==='pending'){message('表示上の承認期限が過ぎています。状態を確認してください。');buttons();}},remaining+20);
  }
  buttons();
}
const titled=(v:string)=>v===''?'（空欄）':v;
function visibleChange(c:ApprovalPreviewDiff):{before:string;after:string;note?:string}{
  switch(c.field){
    case 'title':return {before:titled(c.before),after:titled(c.after),...(c.before===c.after?{note:'表示上は同じ値です。厳密な文字の違いは管理画面で確認してください。'}:{})};
    case 'destination':return {before:c.before,after:c.after,note:c.before===c.after?'同じホスト内の転送先変更です。正確なURLは管理画面で確認してください。':'プライバシーのためホスト名のみ表示しています。正確な転送先URLは管理画面で確認してください。'};
    case 'status':return {before:publicStatus[c.before],after:publicStatus[c.after]};
    case 'folder':{
      const sameName=c.before?.name===c.after?.name&&c.before?.id!==c.after?.id;
      const value=(v:typeof c.before)=>v?v.name+(sameName?'（ID: '+v.id+'）':''):'なし';
      return {before:value(c.before),after:value(c.after)};
    }
    case 'tags':{
      const showIds=c.before.map(t=>t.name).join('、')===c.after.map(t=>t.name).join('、');
      const value=(v:typeof c.before)=>v.map(t=>t.name+(showIds?'（ID: '+t.id+'）':'')).join('、')||'なし';
      return {before:value(c.before),after:value(c.after)};
    }
    case 'startsAt':case 'expiresAt':return {before:date(c.before),after:date(c.after)};
    case 'isFavorite':return {before:c.before?'あり':'なし',after:c.after?'あり':'なし'};
  }
}
function draw(p:ApprovalPreview){
  clearDetails();preview=p;previewFailed=false;
  if(p.receipt.status==='pending'&&p.target){
    el('target').hidden=false;el('link-title').textContent=titled(p.target.title);
    el('short-url').textContent=p.target.shortUrl;el('revision').textContent='第'+p.receipt.expectedRevision+'版';
    el('diff').hidden=false;const list=el('change-list');
    for(const change of p.changes){
      const value=visibleChange(change),outer=node('div',undefined,'change'+(Math.max(value.before.length,value.after.length)>28?' long-value':''));
      const heading=node('strong',fieldText[change.field]),row=node('div',undefined,'changes');
      const old=node('div',undefined,'before'),next=node('div',undefined,'after'),arrow=node('span','→','arrow');arrow.setAttribute('aria-hidden','true');
      old.append(node('span','変更前','label'),node('span',value.before));next.append(node('span','変更後','label'),node('span',value.after));
      row.append(old,arrow,next);outer.append(heading,row);if(value.note)outer.append(node('p',value.note,'note'));list.append(outer);
    }
    if(!p.changes.length)list.append(node('p','表示できる差分はありません。正確な内容を管理画面で確認してください。','muted'));
  }
  receiptDisplay(p.receipt);
}
function failed(){clearDetails();previewFailed=true;el('fallback').hidden=true;el<HTMLInputElement>('approval-url').value='';message('申請内容を取得できません。権限・接続をご確認のうえ、状態を再確認してください。',true);buttons();}
async function update(){
  if(!current||busy||!canRead())return;
  const expected=current,seq=++request;busy=true;clearDetails();buttons();message('申請内容を確認中…');
  try{
    const reply=await app.callServerTool({name:'get_pending_action_preview',arguments:{actionId:expected.actionId}},{timeout:15000});
    if(closed||seq!==request)return;
    const next=!reply.isError&&checkedPreview(reply.structuredContent,expected.actionId);
    if(!next||!matchedApprovalRevision(expected,next.receipt))throw Error('unconfirmed');
    busy=false;awaitingWeb=false;message('');draw(next);
  }catch{if(!closed&&seq===request){busy=false;failed();}}
}
function accept(value:unknown){
  ++request;busy=false;previewFailed=false;awaitingWeb=false;clearDetails();message('');el('fallback').hidden=true;
  const rawPreview=value&&typeof value==='object'&&'receipt' in value?value.receipt:undefined;
  const receipt=checkedApprovalReceipt(rawPreview??value);
  if(!receipt){current=undefined;el('badge').hidden=true;el('actions').hidden=true;el('outcome').hidden=true;el('expiry').hidden=true;el('hint').hidden=true;el<HTMLInputElement>('approval-url').value='';message('正規の申請内容を確認できません。',true);return;}
  const loaded=rawPreview?checkedPreview(value,receipt.actionId):null;
  if(rawPreview&&!loaded){current=receipt;receiptDisplay(receipt);failed();return;}
  if(loaded)draw(loaded);
  else {
    receiptDisplay(receipt);
    if(ready&&canRead())void update();
    else if(ready){message('このクライアントでは差分取得に対応していません。正規管理画面で確認してください。');buttons();}
  }
}
open.addEventListener('click',async()=>{
  const r=current;
  if(!r||r.status!=='pending'||busy||expiredLocally()||previewFailed||(!preview&&canRead()))return;
  if(!checkedApprovalReceipt(r))return;
  busy=true;buttons();
  try{
    // Only explicit user interaction opens the exact authenticated URL. This
    // is NOT an approval or rejection: no mutation tool or direct network.
    if(app.getHostCapabilities()?.openLinks){
      const result=await app.openLink({url:r.approvalUrl},{timeout:15000});
      if(result.isError){message('管理画面を開けませんでした。URLを手動で開いてください。',true);showFallback();return;}
    }else if(typeof legacy()?.openExternal==='function'){
      await legacy()!.openExternal!({href:r.approvalUrl,redirectUrl:false});
    }else {showFallback();return;}
    awaitingWeb=true;message('管理画面で本人確認・承認または却下を行い、戻ったら状態を確認してください。');
  }catch{message('管理画面を開けませんでした。URLを手動で開いてください。',true);showFallback();}
  finally{busy=false;buttons();}
});
refreshButton.addEventListener('click',()=>{void update();});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&awaitingWeb){awaitingWeb=false;void update();}});
app.ontoolresult=result=>{if(result.isError){++request;busy=false;current=undefined;clearDetails();el('outcome').hidden=true;el('badge').hidden=true;el('expiry').hidden=true;el('hint').hidden=true;el('actions').hidden=true;el('fallback').hidden=true;el<HTMLInputElement>('approval-url').value='';message('申請内容を確認できません。',true);return;}accept(result.structuredContent);};
app.ontoolcancelled=()=>{++request;busy=false;clearDetails();current=undefined;buttons();el('badge').hidden=true;el('outcome').hidden=true;el('expiry').hidden=true;message('申請の表示を中止しました。');};
app.onhostcontextchanged=theme;
app.onteardown=async()=>{closed=true;++request;clearDetails();if(expiryTimer!==undefined)clearTimeout(expiryTimer);return {};};
app.connect(undefined,{timeout:10000}).then(()=>{
  ready=true;theme(app.getHostContext());buttons();
  if(current&&!preview&&!previewFailed&&canRead())void update();
  else if(current&&!preview&&!previewFailed){message('このクライアントでは差分取得に対応していません。正規管理画面で確認してください。');buttons();}
}).catch(()=>{message('このクライアントでは承認カードを表示できません。テキストの正規管理画面URLをご確認ください。',true);});
