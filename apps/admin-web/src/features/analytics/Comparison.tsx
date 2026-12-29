import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AnalyticsReport } from '@shoug-link/admin-contract/analytics';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { display, panel, ReportExport, table } from './Results.tsx';
import { errorText, labels, loadAnalytics, summarize, type CheckAccess, type Filters, type SearchLink } from './model.ts';

type Pair=[SearchLink,SearchLink];
export type ComparisonSelection={items:SearchLink[];active:false}|{items:Pair;active:true};
export type ChooseLinks={
  selection?:ComparisonSelection;
  change:(next?:ComparisonSelection)=>void;
};
const sides=['A','B'] as const;
const heading='analytics-comparison-heading';
const choices='analytics-comparison-choices';

function show(id:string) {
  const element=document.getElementById(id);
  element?.focus({preventScroll:true});
  element?.scrollIntoView({block:'start'});
}

export function LinkLabel({item}:{item:SearchLink}) {
  return <Box component="span" sx={{minWidth:0,overflowWrap:'anywhere',fontSize:'0.875rem'}}>
    {item.title && <Box component="span" title={item.title} sx={{display:'-webkit-box',fontWeight:550,
      color:'text.primary',WebkitLineClamp:3,WebkitBoxOrient:'vertical',overflow:'hidden'}}>
      <bdi>{item.title}</bdi>
    </Box>}
    <Box component="bdi" dir="ltr" sx={{fontFamily:'monospace'}}>{item.shortUrl}</Box>
  </Box>;
}

export function Choices({filters,selection,change}:ChooseLinks & {filters:Filters}) {
  const compare=useRef<HTMLButtonElement>(null);
  const items=selection?.items;
  useLayoutEffect(()=>{
    if (items?.length===2 && !selection?.active) {
      compare.current?.focus({preventScroll:true});
      compare.current?.scrollIntoView({block:'nearest'});
    }
  },[items,selection?.active]);
  if (!selection || !items) return null;
  return <Box id={choices} tabIndex={-1} sx={{bgcolor:'var(--sl-field)',borderRadius:3,p:1.5,my:1}}>
    <Typography variant="body2" role="status">
      {items.length===2 ? '比較する2件を選択しました。' :
        '検索結果から2件選んでください（'+items.length+'/2）。検索を変えても選択は残ります。'}
    </Typography>
    {items.map((item,i)=><Box key={item.id} sx={{display:'flex',alignItems:'center',gap:1,mt:1}}>
      <b>{sides[i]}</b>
      <LinkLabel item={item}/>
      <Button sx={{minWidth:48,px:1,ml:'auto'}} aria-label={sides[i]+'を外す'}
        onClick={()=>change({items:items.filter(value=>value.id!==item.id),active:false})}>外す</Button>
    </Box>)}
    <Typography variant="body2" color="text.secondary" sx={{my:1}}>
      適用中　{filters.from} 〜 {filters.through}（JST）・{labels[filters.dimension]}別。
      分析条件を更新すると選択は解除されます。
    </Typography>
    <Button ref={compare} disabled={items.length!==2} variant="contained" onClick={()=>{
      if (selection.active) show(heading);
      else if (items[0] && items[1]) change({items:[items[0],items[1]],active:true});
    }}>{selection.active ? '比較結果へ' : '比較する'}</Button>
  </Box>;
}

function useReport(item:SearchLink,filters:Filters,checkAccess:CheckAccess) {
  const [attempt,setAttempt]=useState(0);
  const [data,setData]=useState<AnalyticsReport>();
  const [error,setError]=useState('');
  useEffect(()=>{
    const abort=new AbortController();
    const {signal}=abort;
    // This table compares two links over one period. It does not need either
    // the hourly series or the overview's preceding period.
    loadAnalytics({...filters,hourly:false,compare:false},item.id,signal).then(report=>{
      if (signal.aborted) return;
      if (!report.link || new URL(item.shortUrl).pathname!=='/'+report.link.slug) {
        setError('選択した短縮名と分析結果が一致しません。');
      } else setData(report);
    },reason=>{
      if (!signal.aborted && !checkAccess(reason)) setError(errorText(reason));
    });
    return ()=>abort.abort();
  },[item,filters,attempt,checkAccess]);
  return {data,error,retry:()=>{setError('');setAttempt(n=>n+1);}};
}

function Side({item,name,report}:{item:SearchLink;name:string;report:ReturnType<typeof useReport>}) {
  return <Box sx={{display:'flex',gap:1,minWidth:0,p:1.5,bgcolor:'var(--sl-field)',borderRadius:3}}>
    <b>{name}</b>
    <Box sx={{minWidth:0}}>
      <LinkLabel item={item}/>
      {report.error ? <Alert icon={false} severity="warning" sx={{px:1,mt:1}}>
        {report.error}
        <Box><Button onClick={report.retry}>{name}を再試行</Button></Box>
      </Alert> : !report.data && <Typography variant="body2" role="status">{name}を集計中…</Typography>}
    </Box>
  </Box>;
}

// Selection changes remove this component synchronously. Applying new filters
// remounts the whole report. Late responses cannot fill a different slot.
export function Comparison({items,filters,checkAccess}:{
  items:Pair;filters:Filters;checkAccess:CheckAccess;
}) {
  const a=useReport(items[0],filters,checkAccess);
  const b=useReport(items[1],filters,checkAccess);
  useLayoutEffect(()=>show(heading),[]);
  const reports=[a,b];
  const totals=reports.map(({data})=>data && summarize(data.daily));
  const observed=reports.map(({data})=>data?.daily.filter(day=>day.clicks!==null).length);
  const differentDays=a.data && b.data && a.data.daily.some((day,index)=>
    (day.clicks===null)!==(b.data!.daily[index]!.clicks===null));
  const dimensions=reports.map(({data})=>new Map(data?.dimension?.values.map(row=>[row.value,row.clicks])));
  const names=[...new Set(dimensions.flatMap(values=>[...values.keys()]))];
  const empty=sides.filter((_,i)=>reports[i]?.data?.dimension?.values.length===0);
  function row(name:string,values:(number|null|undefined)[]) {
    return <tr key={name}>
      <th scope="row">{name}</th>
      {values.map((value,i)=><td key={i}>{value?.toLocaleString('ja-JP') ?? '—'}</td>)}
    </tr>;
  }
  return <Paper component="section" aria-labelledby={heading} elevation={0} sx={panel}>
    <Box sx={{display:'flex',alignItems:'center',flexWrap:'wrap',justifyContent:'space-between'}}>
      <Typography component="h2" variant="h6" id={heading} tabIndex={-1}>2件のリンクの比較</Typography>
      <Button onClick={()=>show(choices)}>比較対象を変更</Button>
    </Box>
    <Typography variant="body2">{filters.from} 〜 {filters.through}（JST）・{labels[filters.dimension]}別</Typography>
    <Box sx={{display:'grid',gap:1,my:1.5,gridTemplateColumns:{xs:'minmax(0,1fr)',sm:'repeat(2,minmax(0,1fr))'}}}>
      {reports.map((report,i)=><Side key={i} item={items[i]!} name={sides[i]!} report={report} />)}
    </Box>
    <Typography variant="body2" color="text.secondary">
      0件を含め、記録できた範囲の推定値です。「—」は未観測・集計外または未取得です。
    </Typography>
    {differentDays && <Alert severity="warning" sx={{my:1}}>
      AとBで転送数を観測できた日が異なります。集計済みでも観測値のない日を0件としては扱いません。
    </Alert>}
    <Box component="table" aria-label="2件の推定転送数と集計状態" sx={{...table,tableLayout:'fixed',fontSize:'0.875rem'}}>
      <thead><tr><th scope="col" style={{width:'44%'}}>指標</th>
        {sides.map((name,i)=><th key={name} scope="col" aria-label={name+' '+items[i]!.shortUrl}>{name}</th>)}
      </tr></thead>
      <tbody>
        {row('推定転送（件）',totals.map(total=>total?.clicks))}
        {row('転送数を観測できた日数',observed)}
        {row('うち推定ボット（件）',totals.map(total=>total?.botClicks))}
        {row('一部のみ・欠測・未集計（日）',totals.map(total=>total?.incomplete))}
        {row('サンプリング検出（日）',totals.map(total=>total?.sampled))}
        {reports.some(report=>report.data?.daily.some(day=>day.sampled===null)) &&
          row('サンプリング判定不明（日）',reports.map(report=>report.data?.daily.filter(day=>day.sampled===null).length))}
      </tbody>
      {!!names.length && <tbody>
        <tr><th colSpan={3} scope="rowgroup">{labels[filters.dimension]}別の推定転送数（件）</th></tr>
        {names.map(name=>row(display[name] ?? name,dimensions.map(values=>values.get(name))))}
      </tbody>}
    </Box>
    {!!empty.length && <Typography variant="body2" sx={{mt:1}}>
      {empty.join('・')}に表示できる{labels[filters.dimension]}別の内訳はありません。
    </Typography>}
    {reports.some(({data})=>data?.dimension?.truncated) && <Typography variant="body2">
      リンクごとに上位200件までを表示しています。範囲外の値も「—」で示します。
    </Typography>}
    <Typography variant="body2" color="text.secondary" sx={{mt:1}}>
      この比較表は全体分析のJSONには含まれません。
    </Typography>
    {a.data && b.data && <Box sx={{mt:1}}><ReportExport pair={[a.data,b.data]} /></Box>}
  </Paper>;
}
