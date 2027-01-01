import {useEffect,useRef,useState} from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import {approvalDetails,approvalReceipt,type ApprovalDetails} from '@shoug-link/admin-contract/mcp-approval';
import {linkId} from '@shoug-link/admin-contract/links';
import {webMutation} from '../links/quick-create/internal.ts';
import {PublicationPreview} from '../links/PublicationPreview.tsx';
import {approvalDiff,showDate} from './approval-diff.ts';

const states={pending:'本人の承認待ち',applied:'変更が完了しました',rejected:'却下しました',expired:'承認期限が切れました',stale:'リンクが変更されたため実行できません'};
const kinds={edit:'リンクを編集',status:'公開設定を変更',trash:'ごみ箱に移動',restore:'ごみ箱から復元'};
const json=(r:Response)=>r.headers.get('content-type')?.split(';')[0]?.trim()==='application/json';
async function read(id:string,signal?:AbortSignal) {
  const timeout=AbortSignal.timeout(15000),r=await fetch('/internal/api/approvals/'+id,{credentials:'same-origin',mode:'same-origin',redirect:'error',
    cache:'no-store',referrerPolicy:'no-referrer',headers:{'X-Shoug-Web':'1'},signal:signal?AbortSignal.any([signal,timeout]):timeout});
  if(r.status!==200||!json(r))throw new Error('Approval unavailable');
  const value=approvalDetails.parse(await r.json());
  if(value.receipt.actionId!==id||new URL(value.receipt.approvalUrl).origin!==location.origin)throw new Error('Incorrect approval');
  return value;
}

export default function ApprovalPage() {
  const parsed=linkId.safeParse(location.pathname.slice('/approvals/'.length));
  const id=parsed.success?parsed.data:null;
  const [data,setData]=useState<ApprovalDetails>();
  const [busy,setBusy]=useState(false),[message,setMessage]=useState<string>();
  const [loading,setLoading]=useState(true),[elapsed,setElapsed]=useState(false);
  const running=useRef(false);
  useEffect(()=>{
    if(!id){setLoading(false);return;}
    const abort=new AbortController();
    read(id,abort.signal).then(setData).catch(()=>{if(!abort.signal.aborted)setMessage('承認内容を取得できません。ログイン状態を確認してください。');})
      .finally(()=>{if(!abort.signal.aborted)setLoading(false);});
    return()=>abort.abort();
  },[id]);
  const expiry=data?.receipt.expiresAt;
  useEffect(()=>{
    setElapsed(false);if(!expiry||data?.receipt.status!=='pending')return;
    const t=window.setTimeout(()=>setElapsed(true),Math.max(0,Date.parse(expiry)-Date.now()));
    return()=>window.clearTimeout(t);
  },[expiry,data?.receipt.status]);
  async function refresh(){
    if(!id||running.current)return;
    running.current=true;setLoading(true);setMessage(undefined);
    try{setData(await read(id));}catch{setMessage('現在の結果を確認できません。');}finally{setLoading(false);running.current=false;}
  }
  async function decide(decision:'approve'|'reject') {
    if(!id||running.current||data?.receipt.status!=='pending'||elapsed||!data.before||!data.after)return;
    running.current=true;setBusy(true);setMessage(undefined);
    try{
      const {sent,response}=await webMutation('/internal/api/approvals/'+id+'/'+decision,'POST',id);
      if(!sent||response.status!==200||!json(response))throw new Error('Unconfirmed approval');
      const result=approvalReceipt.parse(await response.json());
      if(result.actionId!==id||result.linkId!==data.receipt.linkId||result.expectedRevision!==data.receipt.expectedRevision||new URL(result.approvalUrl).origin!==location.origin)throw new Error('Wrong receipt');
      if(result.status==='pending')throw new Error('Unconfirmed approval');
      setData({receipt:result,shortUrl:null,before:null,after:null});
    }catch{
      // Never resend automatically after an uncertain response. The same
      // immutable action ID is checked, and only an owner can retry.
      try{const current=await read(id);setData(current);if(current.receipt.status==='pending')setMessage('変更結果は未確定です。内容を確認してもう一度操作してください。');}
      catch{setMessage('変更結果を確認できません。再操作せず、状態を再取得してください。');setElapsed(true);}
    }finally{running.current=false;setBusy(false);}
  }
  if(loading)return <Typography role="status">承認内容を確認中…</Typography>;
  if(!data)return <Stack spacing={2}><Typography variant="h5">変更の承認</Typography><Alert severity="warning">{message??'承認内容が見つかりません。'}</Alert><Button onClick={refresh}>再取得</Button><Button href="/">管理画面へ</Button></Stack>;
  const {receipt,before,after,shortUrl}=data;
  if(receipt.status!=='pending'||!before||!after)return <Stack spacing={2}>
    <Typography variant="h5">{kinds[receipt.kind]}</Typography><Alert severity={receipt.status==='applied'?'success':'info'}>{states[receipt.status]}</Alert>
    {receipt.appliedRevision!==null&&<Typography>新しい版：{receipt.appliedRevision}</Typography>}<Button href="/">管理画面へ</Button>
  </Stack>;
  const fields=approvalDiff(before,after);
  return <Stack spacing={2} sx={{maxWidth:720,mx:'auto',p:2}}>
    <Typography variant="h5">{kinds[receipt.kind]}の承認</Typography>
    <Stack spacing={0.5}><Typography variant="h6">{before.title||'名称なし'}</Typography><Typography sx={{overflowWrap:'anywhere'}} dir="ltr">{shortUrl}</Typography>
      <Typography variant="body2">第{receipt.expectedRevision}版・期限 {showDate(receipt.expiresAt)}（JST）</Typography></Stack>
    {fields.map(([label,a,b])=><Stack key={label} spacing={0.5} sx={{borderBottom:1,borderColor:'divider',pb:1}}>
      <Typography variant="subtitle2">{label}</Typography><Typography variant="body2" sx={{overflowWrap:'anywhere',whiteSpace:'pre-wrap'}} color="text.secondary">変更前：<bdi>{a}</bdi></Typography>
      <Typography sx={{overflowWrap:'anywhere',whiteSpace:'pre-wrap'}}>変更後：<bdi>{b}</bdi></Typography></Stack>)}
    {!fields.length&&<Typography>表示上の設定に変更はありません。</Typography>}
    <PublicationPreview item={after} changed={true}/>
    {receipt.kind==='trash'&&<Alert severity="warning">転送を停止してごみ箱に移動します。短縮URLは引き続き予約されます。</Alert>}
    {receipt.kind==='restore'&&<Alert severity="info">削除前の設定に戻します。公開設定だった場合は転送が再開することがあります。</Alert>}
    {elapsed&&<Alert severity="warning">期限が切れたか、結果の確認が必要です。状態を再取得してください。</Alert>}
    {message&&<Alert severity="warning">{message}</Alert>}
    <Stack direction="row" spacing={1} sx={{justifyContent:'flex-end',flexWrap:'wrap'}}><Button onClick={refresh} disabled={busy}>状態確認</Button>
      <Button disabled={busy||elapsed} onClick={()=>decide('reject')}>却下</Button>
      <Button variant="contained" color={receipt.kind==='trash'?'error':'primary'} disabled={busy||elapsed} onClick={()=>decide('approve')}>承認して実行</Button></Stack>
  </Stack>;
}
