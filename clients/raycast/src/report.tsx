import { useEffect, useState } from 'react';
import { Action, ActionPanel, Form } from '@raycast/api';
import type { Item, Report } from '@shoug-link/quick-links';
import type { Execute } from './access';

const labels={complete:'集計済み',partial:'一部のみ',missing:'欠測',unrecorded:'未集計'};
const count=(value:number|null)=>value===null ? '未観測' : value.toLocaleString('ja-JP')+'回';

function Totals({daily}:Pick<Extract<Report,{kind:'report'}>,'daily'>) {
  const incomplete=daily.some(day=>day.status!=='complete' || day.sampled);
  function total(field:'clicks'|'botClicks') {
    const value=daily.reduce((sum,day)=>sum+(day[field] ?? 0),0);
    return value===0 && daily.some(day=>day[field]===null) ? '不明' : count(value);
  }
  return <>
    <Form.Description title={incomplete?'観測分の転送数':'転送数'}
      text={total('clicks')+' ・ うち推定ボット '+total('botClicks')} />
    {incomplete && <Form.Description title="集計の注意"
      text="未観測の日は合計から除きます。サンプリングがある日は推定値です。" />}
    {daily.map(day=><Form.Description key={day.date} title={day.date}
      text={count(day.clicks)+' ・ '+labels[day.status]+(day.sampled?' ・ サンプリングあり':'')} />)}
  </>;
}

type Props={item:Item; read:Execute['report']; selected:()=>boolean};

export function LinkReport({item,read,selected}:Props) {
  const [attempt,setAttempt]=useState(0);
  const [snapshot,setSnapshot]=useState<Props & {attempt:number;reply:Report}>();
  const reply=snapshot?.item===item && snapshot.read===read && snapshot.selected===selected &&
    snapshot.attempt===attempt ? snapshot.reply : undefined;

  useEffect(()=>{
    if (!selected()) return;
    const controller=new AbortController();
    void read({id:item.id,shortUrl:item.shortUrl},controller.signal).then(reply=>{
      if (!controller.signal.aborted) setSnapshot({item,read,selected,attempt,reply});
    });
    return ()=>controller.abort();
  },[item,read,selected,attempt]);

  if (!selected()) return <Form><Form.Description title="検索条件が変わりました" text="一覧で選び直してください。" /></Form>;
  return <Form navigationTitle="リンク別の分析" isLoading={!reply} actions={reply && <ActionPanel>
    <Action title="分析を再読み込み" onAction={()=>setAttempt(n=>n===attempt?n+1:n)} />
  </ActionPanel>}>
    <Form.Description title="主URL" text={item.shortUrl} />
    <Form.Description title="集計対象" text="このリンクの転送（別名を含む）" />
    <Form.Description title="期間（日本時間）" text={reply?.kind==='report'
      ? reply.from+' 〜 '+reply.through+'（7日間）' : '前日までの7日間'} />
    {!reply && <Form.Description title="分析" text="集計を読み込んでいます。" />}
    {reply?.kind==='error' && <Form.Description title="分析" text={reply.error} />}
    {reply?.kind==='report' && <Totals daily={reply.daily} />}
  </Form>;
}
