import { useId, useState } from 'react';
import type { AnalyticsReport } from '@shoug-link/admin-contract/analytics';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { labels, pairedSeries, periodBreakdown, series, summarize, type Grouping } from './model.ts';
import { ReportUrl, type UrlCheck } from './ReportUrl.tsx';
import { Heatmap } from './HourTable.tsx';
import { Disclosure } from './Disclosure.tsx';
import { Trend } from './Trend.tsx';

export const controls={
  '& label':{display:'flex',gap:1,alignItems:'center',minHeight:44,fontSize:14},
  '& input[type=checkbox]':{width:18,height:18,margin:0,accentColor:'var(--sl-primary)'},
  '& input:not([type=checkbox]), & select':{font:'inherit',fontSize:16,minWidth:0,maxWidth:'100%',minHeight:46,
    borderRadius:2,px:1.5,border:1,borderColor:'var(--sl-outline)',color:'text.primary',bgcolor:'background.paper'},
  '& input:focus-visible, & select:focus-visible':{outline:'2px solid',outlineColor:'primary.main',outlineOffset:3},
};

export const panel = {
  borderRadius: 0, minWidth: 0, overflowWrap: 'anywhere',
  borderTop: 1, borderColor: 'divider', pt: 2,
} as const;
const format=new Intl.NumberFormat('ja-JP');
const number=(n:number|null)=>n===null ? '—' : format.format(n);
const groups={day:'日別',week:'週別',month:'月別',year:'年別'};
export const table={
  width:'100%',borderCollapse:'collapse',fontVariantNumeric:'tabular-nums',
  '& td, & th':{borderBottom:1,borderColor:'divider',py:1,px:0.5,textAlign:'right',verticalAlign:'top'},
  '& th:first-of-type':{textAlign:'left'},'& tbody th':{fontWeight:500},
};

function Summary({data,previous=false}:{data:AnalyticsReport;previous?:boolean}) {
  const heading=useId();
  const {daily}=data;
  const {clicks,botClicks,incomplete,sampled}=summarize(daily);
  const unknown=daily.filter(day=>day.sampled===null).length;
  const observed=daily.filter(day=>day.clicks!==null).length;
  return <Box component="section" aria-labelledby={heading} sx={{minWidth:0,fontVariantNumeric:'tabular-nums'}}>
    <Typography component="h2" id={heading} variant="body2" color="text.secondary">{previous ? '前の同期間' : '選択期間'}の転送数（推定）</Typography>
    <Typography component="strong" sx={{fontSize:{xs:'2.5rem',sm:'3rem'},lineHeight:1.18,letterSpacing:'-0.035em',fontWeight:650,display:'block',my:0.5}}>
      {clicks===null?'件数不明':number(clicks)+' 件'}
    </Typography>
    <Box sx={{display:'flex',gap:1.5,flexWrap:'wrap',fontSize:'0.8125rem',color:'text.secondary'}}>
      <span>観測 {observed}/{daily.length}日</span>
      {observed<daily.length && <span>未観測あり</span>}
      {incomplete>0 && <span>記録できた範囲</span>}
      {sampled!==null && sampled>0 && <span>サンプリングあり</span>}
    </Box>
    {daily.some(day=>day.directCapReached) && <Typography role="status" variant="body2" color="warning.main" sx={{mt:1}}>計測上限に到達。上限後の分は未計測です。</Typography>}
    <Disclosure name={previous?'prior-quality':'quality'} title="計測の詳細">
      <Box component="dl" sx={{fontSize:'0.875rem',color:'text.secondary',m:0,'& > div':{display:'flex',justifyContent:'space-between',gap:1},'& dd':{m:0}}}>
        <div><dt>うち推定ボット</dt><dd>{number(botClicks)}</dd></div>
        <div><dt>サンプリング検出</dt><dd>{sampled===null?'—':sampled+'日'}</dd></div>
        <div><dt>サンプリング判定不明</dt><dd>{unknown}日</dd></div>
        <div><dt>一部のみ・欠測・未集計</dt><dd>{incomplete}日</dd></div>
      </Box>
      <Typography variant="body2" color="text.secondary">観測できた転送数のみ。未計測は0ではありません。人数ではなく、直接計測は毎朝9時から1,000件まで。</Typography>
      {daily.some(day=>day.status==='complete' && day.clicks===null) &&
        <Typography variant="body2" color="text.secondary">集計済みでも未観測の件数は不明です。</Typography>}
    </Disclosure>
  </Box>;
}

function Bar({value,max,left=false}:{value:number|null;max:number;left?:boolean}) {
  return value!==null && value>0 ? <Box aria-hidden="true" sx={{mt:0.5,ml:left?0:'auto',height:6,
    bgcolor:'primary.main',borderRadius:4,width:100*value/max+'%',minWidth:2}} /> : null;
}

function PeriodTrend({rows}:{rows:ReturnType<typeof pairedSeries>}) {
  if (!rows.length) return <Typography>比較する日数が一致しません。</Typography>;
  const max=Math.max(1,...rows.flatMap(row=>[row.current.clicks??0,row.previous.clicks??0]));
  return <Box component="table" aria-label="前の同期間と比べた転送数の推移" sx={{...table,tableLayout:'fixed',fontSize:'0.875rem'}}>
    <thead><tr><th scope="col" style={{width:'18%'}}>日順</th><th scope="col">選択期間</th><th scope="col">前の同期間</th></tr></thead>
    <tbody>{rows.map(row=><tr key={row.start}>
      <th scope="row">{row.start===row.end?row.start:row.start+'〜'+row.end}日目</th>
      {([row.current,row.previous] as const).map((period,index)=><td key={index}>
        <Typography component="div" variant="caption">{period.label}</Typography>
        <b>{number(period.clicks)}{period.clicks!==null && ' 件'}</b>
        <Bar value={period.clicks} max={max}/>
        <Typography component="div" variant="caption">ボット {number(period.botClicks)}</Typography>
        <Typography component="div" variant="caption" color="text.secondary">{period.quality}</Typography>
        {period.observed<period.days && <Typography component="div" variant="caption">
          転送数の観測 {period.observed}/{period.days}日
        </Typography>}
      </td>)}
    </tr>)}</tbody>
  </Box>;
}

function Daily({data,prior}:{data:AnalyticsReport;prior?:AnalyticsReport}) {
  const [group,setGroup]=useState<Grouping>('day');
  const rows=prior ? [] : series(data.daily,group);
  const max=Math.max(1,...rows.map(row=>row.clicks ?? 0));
  return <Paper component="section" elevation={0} sx={panel}>
    <Typography component="h2" variant="h6" sx={{mb:1}}>推移</Typography>
    <Trend data={data} prior={prior}/>
    <Disclosure name="daily" title="日別・週別・月別の詳細">
    <Box sx={{display:'flex',flexWrap:'wrap',gap:0.5,my:1}}>
      {(Object.keys(groups) as Grouping[]).map(key=>
        <Button key={key} aria-pressed={group===key} variant={group===key?'contained':'text'}
          onClick={()=>setGroup(key)} sx={{px:1,minWidth:56}}>{groups[key]}</Button>)}
    </Box>
    {group==='week' && <Typography variant="body2">
      指定日の範囲内で集計します。{prior?'選択期間の週の始まりは月曜日です。':'週の始まりは月曜日です。'}
    </Typography>}
    {(group==='month' || group==='year') && <Typography variant="body2">指定日の範囲内で集計します。</Typography>}
    {(data.daily.some(row=>row.status==='partial') || prior?.daily.some(row=>row.status==='partial')) && <Typography variant="body2">
      一部のみ集計した日の0件は、観測できた範囲での値です。
    </Typography>}
    {prior ? <>
      <Typography variant="body2">開始日から同じ日数分を比較します。</Typography>
      <PeriodTrend rows={pairedSeries(data.daily,prior.daily,group)}/>
    </> : <Box component="table" aria-label="期間別の転送数と集計の状態" sx={{...table,tableLayout:'fixed',fontSize:14}}>
      <thead><tr><th scope="col" style={{width:'45%'}}>期間と状態</th>
        <th scope="col">推定転送</th><th scope="col">ボット</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.label}>
        <th scope="row">{row.label}<Typography component="div" variant="caption" color="text.secondary">{row.quality}</Typography></th>
        <td>{number(row.clicks)}
          <Bar value={row.clicks} max={max} />
        </td>
        <td>{number(row.botClicks)}</td>
      </tr>)}</tbody>
    </Box>}
    </Disclosure>
  </Paper>;
}

export const display:Record<string,string>={other:'その他',unknown:'不明',verified:'確認済み',likely:'ボットの可能性あり',
  desktop:'パソコン',mobile:'モバイル',tablet:'タブレット'};
function Breakdown({data,prior}:{data:AnalyticsReport;prior?:AnalyticsReport}) {
  const dimension=data.dimension;
  if (!dimension) return null;
  const name=labels[dimension.name];
  const previous=prior?.dimension;
  const rows=periodBreakdown(dimension.values,previous?.values ?? []);
  const [expanded,setExpanded]=useState(false);
  const max=Math.max(1,...rows.flatMap(row=>[row.current??0,row.previous??0]));
  return <Paper component="section" elevation={0} sx={panel}>
    <Typography component="h2" variant="h6">{name}別の推定転送数</Typography>
    {rows.length===0 ? <Typography>表示できる内訳はありません。</Typography> :
      <Box component="table" aria-label={name+'別の推定転送数'} sx={{...table,tableLayout:'fixed','& td, & th':{...table['& td, & th'],py:.75},fontSize:'0.875rem'}}>
        <thead><tr><th scope="col" style={{width:previous?'44%':'64%'}}>{name}</th>
          <th scope="col">{previous?'選択期間':'推定転送'}</th>{previous && <th scope="col">前の同期間</th>}</tr></thead>
        <tbody>{rows.slice(0,expanded?rows.length:8).map(row=><tr key={row.value}>
          <th scope="row">{display[row.value] ?? row.value}</th><td>{number(row.current)}<Bar value={row.current} max={max} left/></td>
          {previous && <td>{number(row.previous)}<Bar value={row.previous} max={max} left/></td>}
        </tr>)}</tbody>
      </Box>}
    {rows.length>8 && <Button onClick={()=>setExpanded(value=>!value)}>{expanded?'折りたたむ':'すべて表示（'+rows.length+'）'}</Button>}
    {previous && rows.some(row=>row.current===null || row.previous===null) &&
      <Typography variant="body2">「—」はその期間の内訳にない項目です。0件とは限りません。</Typography>}
    {(dimension.truncated || previous?.truncated) && <Typography variant="body2" color="text.secondary">{previous ?
      '各期間の上位200件までを照合しています。':'上位200件を表示しています。'}</Typography>}
    {(dimension.name==='publicUrl' || dimension.name==='referrer') && <Disclosure name="dimension-help" title="内訳について">
      <Typography variant="body2" color="text.secondary">{dimension.name==='publicUrl'?'QRコード専用の別名を使った場合だけ区別します。':'対象外のドメインは「その他」にまとめます。'}</Typography>
    </Disclosure>}
  </Paper>;
}

type ReportProps={data:AnalyticsReport;prior?:AnalyticsReport;lookup:UrlCheck};
type ResultProps=ReportProps & {comparing:boolean};
type ExportProps={pair:readonly [AnalyticsReport,AnalyticsReport]} | ResultProps;

function range({daily}:AnalyticsReport) {
  const from=daily[0]!.date;
  return daily.length===1 ? from : from+' 〜 '+daily.at(-1)!.date;
}

export function ReportExport(props:ExportProps) {
  const [message,setMessage]=useState('');
  const target=useId();
  const pair='pair' in props;
  const data=pair ? props.pair[0] : props.data;
  const primary=!pair && data.link ? props.lookup : null;
  const pending=primary!==null && primary.url===undefined;
  const unconfirmed=primary?.url===null;
  function save() {
    if (pending) return;
    try {
      // Use the validated analytics projection only. Keep the A/B order yet
      // omit search terms, names, full short URLs and destination URLs.
      const content=pair ? {scope:'comparison',comparison:{A:props.pair[0],B:props.pair[1]}}
        : {current:data,previous:props.prior??null};
      const bytes=JSON.stringify({schemaVersion:1,estimated:true,...content},null,2);
      const link=document.createElement('a');
      link.href=URL.createObjectURL(new Blob([bytes],{type:'application/json;charset=utf-8'}));
      const prefix=pair?'analytics-comparison-':data.link?'analytics-link-':'analytics-';
      link.download=prefix+data.daily[0]!.date+'-'+data.daily.at(-1)!.date+'.json';
      try { document.body.append(link); link.click(); }
      finally { link.remove(); window.setTimeout(()=>URL.revokeObjectURL(link.href),10_000); }
      setMessage('保存を開始しました。');
    } catch { setMessage('保存できませんでした。ブラウザーの設定を確認してください。'); }
  }
  return <Box sx={{minWidth:0,overflowWrap:'anywhere'}}>
    <Box id={target}>
      <Typography variant="body2" sx={{fontWeight:600}}>
        保存対象　{pair?'比較した2件':data.link?'個別のリンク':'すべてのリンク'}
      </Typography>
      <Typography variant="body2">{range(data)}（JST）{data.dimension && '・'+labels[data.dimension.name]+'別'}</Typography>
      {!pair && props.prior && <Typography variant="body2">前の同期間　{range(props.prior)}（JST）も含みます。</Typography>}
      {data.link && primary && (primary.url ?
        <Typography variant="body2" dir="ltr">主URL　{primary.url}</Typography> :
        <Typography variant="body2" color={unconfirmed?'error':'text.secondary'}>
          {pending?'主URLを確認中です。確認後に保存できます。':'主URLは未確認です。短縮名とリンクIDをご確認ください。'}
          <br />短縮名　/{data.link.slug}<br />リンクID　<bdi>{data.link.id}</bdi>
        </Typography>)}
    </Box>
    {unconfirmed && <Button onClick={()=>{setMessage('');primary.retry();}}>保存対象の主URLを再確認</Button>}
    <Button onClick={save} aria-describedby={target} disabled={pending} variant="outlined" sx={{my:1}}>
      {pair?'比較した2件をJSONで保存':unconfirmed?'このIDの分析をJSONで保存':
        data.link?'個別の分析をJSONで保存':props.comparing?'全体の分析をJSONで保存':'表示中の分析をJSONで保存'}
    </Button>
    <Typography variant="body2">
      {pair?'A・Bの順でリンクIDと短縮名を含みます。':data.link && 'リンクIDと短縮名を含みます。'}
      適用中の内訳と毎日の集計状態を含みます。共有先にご注意ください。
    </Typography>
    <Typography role="status" variant="body2">{message}</Typography>
  </Box>;
}

export function Overview({data,prior,lookup}:ReportProps) {
  return <>
    {data.link && <Box sx={{overflowWrap:'anywhere'}}>
      <Typography component="h2" variant="h5">対象リンク　/{data.link.slug}</Typography>
      <ReportUrl link={data.link} lookup={lookup} />
    </Box>}
    <Box sx={{display:'grid',gap:2,gridTemplateColumns:{xs:'minmax(0,1fr)',md:prior?'repeat(2,minmax(0,1fr))':'minmax(0,1fr)'}}}>
      <Summary data={data} />
      {prior && <Summary data={prior} previous />}
    </Box>

  </>;
}

export function Results(props:ResultProps) {
  const {data}=props;
  return <>
    <Box sx={{display:'grid',gap:2,alignItems:'start',gridTemplateColumns:{xs:'minmax(0,1fr)',md:'minmax(0,5fr) minmax(0,3fr)'}}}>
      <Daily data={data} prior={props.prior} />
      <Breakdown data={data} prior={props.prior} />
    </Box>
    {data.hourly && <Disclosure name="hourly" title="時間帯別の詳細"><Heatmap data={data} panel={panel} table={table} /></Disclosure>}
    <Disclosure name="export" title="データを保存"><ReportExport {...props} /></Disclosure>
  </>;
}
