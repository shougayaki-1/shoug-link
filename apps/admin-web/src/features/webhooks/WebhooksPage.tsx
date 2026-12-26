import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Container from '@mui/material/Container';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { Editor, type Edit } from './Editor.tsx';
import { load, apply, HookProblem, root, eventNames, failures, states, type Change } from './model.ts';

const row={display:'flex',flexWrap:'wrap',alignItems:'center',gap:1};
const panel={gap:1,p:2,minWidth:0,overflowWrap:'anywhere',bgcolor:'background.paper',border:1,borderColor:'divider',borderRadius:3};
const time=new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',dateStyle:'medium',timeStyle:'medium'});
type Pending={change:Change;key:string};
type View=Awaited<ReturnType<typeof load>>;
function route(input:Record<string,string>) {
  const cursor=new URLSearchParams(location.search).get('cursor');
  const query=new URLSearchParams({...(cursor?{cursor}:{}),...input});
  return root+(query.size?'?'+query:'');
}

export default function WebhooksPage() {
  const [view,setView]=useState<View|null>(null);
  const [edit,setEdit]=useState<Edit|null>(null);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [pending,setPending]=useState<Pending|null>(null);
  const [loading,setLoading]=useState(false);
  const [revision,refresh]=useState(0);
  const busy=useRef(false);
  const locked=loading||!!pending;
  const reload=()=>refresh(n=>n+1);
  useEffect(()=>{
    const controller=new AbortController();
    setView(null);setError('');
    load(location.search,controller.signal).then(data=>{
      if (!controller.signal.aborted) setView(data);
    }).catch(cause=>{
      if (!controller.signal.aborted) setError(cause instanceof HookProblem?cause.message:'設定を読み込めませんでした。');
    });
    return ()=>controller.abort();
  },[revision]);
  async function submit(change:Change,retry?:Pending) {
    if (busy.current || (pending && !retry)) return;
    const request=retry??{change,key:crypto.randomUUID()};
    busy.current=true;
    setLoading(true);setMessage('');setError('');
    try {
      await apply(request.change,request.key);
      setPending(null);setEdit(null);setMessage(change.message);reload();
    } catch (cause) {
      if (!(cause instanceof HookProblem) || cause.retrySame) setPending(request);
      else setPending(null);
      setError(cause instanceof HookProblem?cause.message:'受付結果を確認できません。同じ依頼を再送できます。');
    } finally {busy.current=false;setLoading(false);}
  }
  return <Container component="main" maxWidth="md" sx={{display:'grid',gap:2,py:{xs:3,sm:6},gridTemplateColumns:'minmax(0,1fr)'}}>
    <Typography component="h1" variant="h4">Webhook</Typography>
    <Typography color="text.secondary">外部送信は停止中です。検証用の配信結果だけを表示します。クリックと転送先 URL は通知に含めません。</Typography>
    {message && <Typography role="status">{message}</Typography>}
    {error && <Box sx={row}>
      <Typography role="alert">{error}</Typography>
      {pending ? <Button disabled={loading} onClick={()=>submit(pending.change,pending)}>同じ依頼を再送</Button>
        : <Button onClick={()=>{setEdit(null);reload();}}>表示を更新</Button>}
      {!view && <Button href={root}>設定一覧へ</Button>}
    </Box>}
    {edit ? <Editor edit={edit} locked={locked} cancel={()=>{setEdit(null);setError('');}} submit={submit} />
      : !view ? !error && <Typography role="status">配信設定を読み込んでいます。</Typography>
      : view.kind==='list' ? <>
        <Box sx={{...row,justifyContent:'space-between'}}>
          <Typography component="h2" variant="h6">購読設定</Typography>
          <Button variant="contained" disabled={locked} onClick={()=>setEdit({mode:'new'})}>Webhook を登録</Button>
        </Box>
        {!view.hooks.items.length && <Typography>登録済みの送信先はありません。</Typography>}
        {view.hooks.items.map(hook=><Stack component="article" key={hook.id} sx={panel}>
          <Typography component="h3" variant="h6">{hook.name}</Typography>
          <Typography>{hook.host} · {hook.enabled?'受付中':'受付停止中'}</Typography>
          <Typography color="text.secondary">{hook.events.map(event=>eventNames[event]).join('、')}</Typography>
          <Typography variant="body2">HMAC-SHA256 · 鍵の版 {hook.generation}</Typography>
          <Box sx={row}>
            <Button disabled={locked} href={route({hook:hook.id})}>配信履歴</Button>
            <Button disabled={locked} onClick={()=>setEdit({mode:'edit',hook})}>購読を編集</Button>
            <Button disabled={locked} onClick={()=>setEdit({mode:'rotate',hook})}>署名鍵を更新</Button>
            <Button disabled={locked} color="error" onClick={()=>setEdit({mode:'delete',hook})}>削除</Button>
          </Box>
        </Stack>)}
        {view.hooks.nextCursor && <Button disabled={locked} href={route({cursor:view.hooks.nextCursor})}>次の設定</Button>}
      </> : <>
        <Stack sx={panel}>
          <Typography component="h2" variant="h6">{view.hook.name} の配信履歴</Typography>
          <Typography>{view.hook.host}</Typography>
          <Box sx={row}>
            <Button disabled={locked} href={route({})}>設定一覧へ</Button>
            {!error && <Button disabled={locked} onClick={reload}>表示を更新</Button>}
            {view.hook.enabled && <Button variant="contained" disabled={locked}
              onClick={()=>submit({path:'/webhooks/'+view.hook.id+'/test',method:'POST',hookId:view.hook.id,
                message:'テストを受け付けました。'})}>テストを依頼</Button>}
          </Box>
        </Stack>
        {!view.history.items.length && <Typography>まだ配信記録はありません。</Typography>}
        {view.history.items.map(item=><Stack component="article" key={item.id} sx={panel}>
          <Typography component="h3" variant="h6">{eventNames[item.event]} · {states[item.status]}</Typography>
          <Typography>合計 {item.totalAttempts} 回の試行
            {item.statusCode!==null?' · HTTP '+item.statusCode:''}</Typography>
          {item.lastError && <Typography>{failures[item.lastError]}</Typography>}
          <Typography color="text.secondary" variant="body2">更新 {time.format(new Date(item.updatedAt))} JST</Typography>
          {item.status==='queued' && item.nextRetryAt && item.attempts>0 &&
            <Typography>再試行予定 {time.format(new Date(item.nextRetryAt))} JST</Typography>}
          <Typography variant="body2">イベント ID {item.eventId}</Typography>
          {item.canRetry && <Button disabled={locked} variant="outlined" onClick={()=>submit({
            method:'POST',path:'/webhook-deliveries/'+item.id+'/retry',deliveryId:item.id,hookId:item.webhookId,
            message:'再送を受け付けました。',
          })}>再送を依頼</Button>}
        </Stack>)}
        {view.history.nextCursor && <Button disabled={locked}
          href={route({hook:view.hook.id,before:view.history.nextCursor})}>以前の記録</Button>}
      </>}
  </Container>;
}
