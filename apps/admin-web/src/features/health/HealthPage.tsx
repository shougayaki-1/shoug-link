import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Container from '@mui/material/Container';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { HealthStatus, HealthSummary } from '@shoug-link/admin-contract/health';
import { HealthProblem, labels, loadHealth, requestHealth } from './model.ts';

type View=Awaited<ReturnType<typeof loadHealth>>;
const time=new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',dateStyle:'medium',timeStyle:'medium'});
const filters=Object.entries(labels);
const rowStyle={minWidth:0,pt:1.75,borderTop:1,borderColor:'divider',gap:0.5};
const flow={display:'flex',flexWrap:'wrap',alignItems:'center',gap:1};

function Result({status,code,at}:{status:HealthStatus;code:number|null;at:string|null}) {
  return <Box sx={flow}>
    <Typography sx={{fontWeight:550,fontSize:14,color:status==='broken'?'error.main':'text.primary'}}>
      {labels[status]}{code===null?'':' · HTTP '+code}
    </Typography>
    {at && <Typography component="time" dateTime={at} color="text.secondary" variant="body2">
      {time.format(new Date(at))} JST
    </Typography>}
  </Box>;
}

function Summary({item}:{item:HealthSummary}) {
  return <Stack sx={{gap:0.5,minWidth:0}}>
    <Typography component="h2" variant="h6" sx={{overflowWrap:'anywhere',fontSize:16,fontWeight:550}}>
      {item.domain}/{item.slug}
    </Typography>
    <Result status={item.status} code={item.statusCode} at={item.checkedAt} />
    {item.pending && <Typography color="text.secondary">確認待ち</Typography>}
    {item.consecutiveFailures>0 && <Typography variant="body2">404 または 410 が連続 {item.consecutiveFailures} 回</Typography>}
  </Stack>;
}

function List({selected,page}:Extract<View,{view:'list'}>) {
  return <>
    <Box component="nav" aria-label="状態で絞り込む" sx={{...flow,'& a':{px:1.5,minHeight:44},'& a[aria-current=page]':{
      bgcolor:'var(--sl-selected)',color:'var(--sl-on-selected)',
    }}}>
      <Button href="/health" aria-current={selected===null?'page':undefined}
        variant={selected===null?'contained':'outlined'}>すべて</Button>
      {filters.map(([value,label])=><Button key={value} href={'/health?status='+value}
        aria-current={selected===value?'page':undefined} variant={selected===value?'contained':'outlined'}>{label}</Button>)}
    </Box>
    {!page.items.length && <Typography role="status">該当するリンクはありません。</Typography>}
    {page.items.map(item=><Stack key={item.linkId} component="article" direction="row"
      sx={{...rowStyle,justifyContent:'space-between',alignItems:'center'}}>
      <Summary item={item} />
      <Button href={'/links/'+item.linkId+'/health'} sx={{flexShrink:0}}
        aria-label={item.domain+'/'+item.slug+' の確認履歴'}>確認履歴</Button>
    </Stack>)}
    {page.nextCursor && <Button href={'/health?'+new URLSearchParams({
      ...(selected?{status:selected}:{}),cursor:page.nextCursor,
    })}>次のリンク</Button>}
  </>;
}

export default function HealthPage() {
  const [view,setView]=useState<View|null>(null);
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [sending,setSending]=useState(false);
  const [ack,setAck]=useState('');
  const key=useRef<string|null>(null);
  const busy=useRef(false);
  const reload=()=>setRefresh(n=>n+1);
  const detail=location.pathname!=='/health';
  useEffect(()=>{
    const controller=new AbortController();
    setView(null);
    setError('');
    loadHealth(location.pathname,location.search,controller.signal).then(data=>{
      if (!controller.signal.aborted) setView(data);
    }).catch(cause=>{
      if (!controller.signal.aborted) setError(cause instanceof HealthProblem?cause.message:'確認結果を読み込めませんでした。');
    });
    return ()=>controller.abort();
  },[refresh]);

  async function manual(item:HealthSummary) {
    if (busy.current || !item.canCheck) return;
    busy.current=true;
    setSending(true);
    setAck('');
    try {
      key.current??=crypto.randomUUID();
      await requestHealth(item.linkId,key.current);
      key.current=null;
      setAck('確認を受け付けました。完了後に表示を更新してください。');
      reload();
    } catch (cause) {
      setAck(cause instanceof HealthProblem?cause.message:'受付結果を確認できません。同じ依頼でもう一度試せます。');
    } finally {busy.current=false;setSending(false);}
  }

  return <Container component="main" maxWidth="md" sx={{py:3,display:'grid',gap:2,gridTemplateColumns:'minmax(0,1fr)'}}>
    <Box sx={{...flow,justifyContent:'space-between'}}>
      <Typography component="h1" variant="h4">{detail?'確認履歴':'リンクの状態'}</Typography>
      {detail && <Button href="/health">状態一覧へ</Button>}
    </Box>
    <Typography variant="body2" color="text.secondary">
      既定の転送先を確認します。403 や認証画面は判断保留とし、確認結果で公開を自動停止することはありません。
    </Typography>
    {ack && <Typography role="status">{ack}</Typography>}
    {error ? <Box sx={flow}><Typography role="alert">{error}</Typography><Button onClick={reload}>再試行</Button></Box>
      : !view ? <Typography role="status">確認結果を読み込んでいます。</Typography>
      : view.view==='list' ? <List {...view} /> : <>
        <Stack sx={rowStyle}>
          <Summary item={view.current} />
          <Box sx={flow}>
            {view.current.canCheck && <Button variant="contained" onClick={()=>manual(view.current)}
              disabled={sending}>{sending?'依頼中…':key.current?'同じ依頼を再送':'今すぐ確認'}</Button>}
            <Button onClick={reload} disabled={sending}>表示を更新</Button>
          </Box>
        </Stack>
        <Typography component="h2" variant="h6">過去 90 日の記録</Typography>
        {!view.page.items.length && <Typography>まだ確認記録はありません。</Typography>}
        {view.page.items.map(item=><Stack key={item.id} component="article" sx={rowStyle}>
          <Result status={item.result} code={item.statusCode} at={item.checkedAt} />
          <Typography variant="body2" color="text.secondary">設定の版 {item.revision} · 試行 {item.attempt} 回目</Typography>
        </Stack>)}
        {view.page.nextCursor && <Button href={'/links/'+view.current.linkId+'/health?'+new URLSearchParams({
          cursor:view.page.nextCursor,
        })}>以前の記録</Button>}
      </>}
  </Container>;
}
