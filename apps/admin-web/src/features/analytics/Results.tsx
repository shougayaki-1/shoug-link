import { useState } from 'react';
import type { AnalyticsReport } from '@shoug-link/admin-contract/analytics';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { labels, series, summarize, type Grouping } from './model.ts';

export const panel={borderRadius:5,p:{xs:2,sm:3},minWidth:0,overflowWrap:'anywhere'} as const;
const format=new Intl.NumberFormat('ja-JP');
const number=(n:number|null)=>n===null ? '—' : format.format(n);
const groups={day:'日別',week:'週別',month:'月別',year:'年別'};
const table={
  width:'100%',borderCollapse:'collapse',fontVariantNumeric:'tabular-nums',
  '& td, & th':{borderBottom:1,borderColor:'divider',py:1,px:0.5,textAlign:'right',verticalAlign:'top'},
  '& th:first-of-type':{textAlign:'left'},'& tbody th':{fontWeight:500},
};

function Summary({data,previous=false}:{data:AnalyticsReport;previous?:boolean}) {
  const {daily}=data;
  const {clicks,botClicks,incomplete,sampled}=summarize(daily);
  return <Paper elevation={0} sx={panel}>
    <Typography component="h2" variant="h6" sx={{fontSize:{xs:17,sm:20}}}>{previous?'前の同期間':'選択期間'}の転送数（推定）</Typography>
    <Typography variant="body2" color="text.secondary">{daily[0]!.date} 〜 {daily.at(-1)!.date}</Typography>
    <Typography component="p" variant="h4" color="primary" sx={{my:1}}>
      {clicks===null?'件数不明':number(clicks)+' 件'}
    </Typography>
    <Typography>うち推定ボット　{number(botClicks)}</Typography>
    <Typography>サンプリング検出　{sampled}日</Typography>
    <Typography>一部のみ・欠測・未集計　{incomplete}日</Typography>
    {incomplete>0 && <Typography variant="body2" sx={{mt:1}}>
      記録できた範囲の値です。未集計や欠測の日は合計に含めていません。
    </Typography>}
  </Paper>;
}

function Daily({data}:{data:AnalyticsReport}) {
  const [group,setGroup]=useState<Grouping>('day');
  const rows=series(data.daily,group);
  const max=Math.max(1,...rows.map(row=>row.clicks ?? 0));
  return <Paper component="section" elevation={0} sx={panel}>
    <Typography component="h2" variant="h6">転送数の推移</Typography>
    <Box sx={{display:'flex',flexWrap:'wrap',gap:0.5,my:1}}>
      {(Object.keys(groups) as Grouping[]).map(key=>
        <Button key={key} aria-pressed={group===key} variant={group===key?'contained':'text'}
          onClick={()=>setGroup(key)} sx={{px:1,minWidth:56}}>{groups[key]}</Button>)}
    </Box>
    {group!=='day' && <Typography variant="body2">指定日の範囲内で集計します。週の始まりは月曜日です。</Typography>}
    <Box component="table" aria-label="期間別の転送数と集計の状態" sx={{...table,tableLayout:'fixed',fontSize:14}}>
      <thead><tr><th scope="col" style={{width:'45%'}}>期間と状態</th>
        <th scope="col">推定転送</th><th scope="col">ボット</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.label}>
        <th scope="row">{row.label}<Typography component="div" variant="caption" color="text.secondary">{row.quality}</Typography></th>
        <td>{number(row.clicks)}
          {row.clicks!==null && row.clicks>0 && <Box aria-hidden="true" sx={{mt:1,ml:'auto',height:8,
            bgcolor:'primary.main',borderRadius:4,width:100*row.clicks/max+'%',minWidth:2}} />}
        </td>
        <td>{number(row.botClicks)}</td>
      </tr>)}</tbody>
    </Box>
  </Paper>;
}

const display:Record<string,string>={other:'その他',unknown:'不明',verified:'確認済み',likely:'ボットの可能性あり',
  desktop:'パソコン',mobile:'モバイル',tablet:'タブレット'};
function Breakdown({data}:{data:AnalyticsReport}) {
  const dimension=data.dimension;
  if (!dimension) return null;
  const name=labels[dimension.name];
  return <Paper component="section" elevation={0} sx={panel}>
    <Typography component="h2" variant="h6">{name}別の推定転送数</Typography>
    {dimension.name==='publicUrl' && <Typography variant="body2">
      QRコード専用の別名を使った場合だけ、QR経由の転送を区別できます。
    </Typography>}
    {dimension.name==='referrer' && <Typography variant="body2">集計対象外のドメインは「その他」に含めます。</Typography>}
    {dimension.values.length===0 ? <Typography>表示できる内訳はありません。</Typography> :
      <Box component="table" aria-label={name+'別の推定転送数'} sx={{...table,tableLayout:'fixed'}}>
        <thead><tr><th scope="col" style={{width:'64%'}}>{name}</th><th scope="col">推定転送</th></tr></thead>
        <tbody>{dimension.values.map(row=><tr key={row.value}>
          <th scope="row">{display[row.value] ?? row.value}</th><td>{number(row.clicks)}</td>
        </tr>)}</tbody>
      </Box>}
    {dimension.truncated && <Typography>上位200件を表示しています。</Typography>}
  </Paper>;
}

function Heatmap({data}:{data:AnalyticsReport}) {
  const {daily,hourly}=data;
  if (!hourly) return null;
  const peak=Math.max(1,...hourly.map(row=>row.clicks??0));
  return <Paper component="section" elevation={0} sx={panel}>
    <Typography component="h2" variant="h6">時間帯別の転送数（JST）</Typography>
    <Typography variant="body2">横にスクロールできます。記録の状態は日別の表で確認できます。</Typography>
    <Box tabIndex={0} role="region" aria-label="時間帯別の表" sx={{overflow:'auto',maxHeight:440}}>
      <Box component="table" aria-label="日付と時間ごとの推定転送数"
        sx={{...table,whiteSpace:'nowrap','& th':{position:'sticky',left:0,bgcolor:'background.paper'},
          '& thead th':{top:0,zIndex:1},'& thead th:first-of-type':{zIndex:2}}}>
        <thead><tr><th scope="col">時刻</th>{daily.map(row=><th key={row.date} scope="col">
          {row.date.slice(5)}（{'日月火水木金土'[new Date(row.date).getUTCDay()]}）
        </th>)}</tr></thead>
        <tbody>{Array.from({length:24},(_,h)=><tr key={h}>
          <th scope="row">{h}時</th>
          {daily.map((row,i)=>{
            const n=hourly[24*i+h]!.clicks;
            return <td key={row.date} style={{background:n ? 'rgba(85, 120, 229, '+(0.08+0.2*n/peak)+')' : undefined}}>{number(n)}</td>;
          })}
        </tr>)}</tbody>
      </Box>
    </Box>
  </Paper>;
}

function Export({data,prior}:{data:AnalyticsReport;prior?:AnalyticsReport}) {
  const [message,setMessage]=useState('');
  function save() {
    try {
      const bytes=JSON.stringify({schemaVersion:1,estimated:true,current:data,previous:prior??null},null,2);
      const link=document.createElement('a');
      link.href=URL.createObjectURL(new Blob([bytes],{type:'application/json;charset=utf-8'}));
      link.download='analytics-'+data.daily[0]!.date+'-'+data.daily.at(-1)!.date+'.json';
      try { document.body.append(link); link.click(); }
      finally { link.remove(); window.setTimeout(()=>URL.revokeObjectURL(link.href),10_000); }
      setMessage('保存を開始しました。');
    } catch { setMessage('保存できませんでした。ブラウザーの設定を確認してください。'); }
  }
  return <Box>
    <Button onClick={save} variant="outlined">表示中の分析をJSONで保存</Button>
    <Typography variant="body2">選択した内訳と毎日の集計状態を含みます。共有先にご注意ください。</Typography>
    <Typography role="status" variant="body2">{message}</Typography>
  </Box>;
}

export function Overview({data,prior}:{data:AnalyticsReport;prior?:AnalyticsReport}) {
  return <>
    {data.link && <Typography component="h2" variant="h5" sx={{overflowWrap:'anywhere'}}>対象リンク　/{data.link.slug}</Typography>}
    <Box sx={{display:'grid',gap:2,gridTemplateColumns:{xs:'1fr',md:prior?'1fr 1fr':'1fr'}}}>
      <Summary data={data} />
      {prior && <Summary data={prior} previous />}
    </Box>
    <Typography variant="body2">
      「—」は未観測です。推定値にはサンプリングの影響があります。端末・訪問者を追跡しないため、ユニーク人数や人による転送数は不明です。利用上限の判定には使えません。
    </Typography>
  </>;
}

export function Results({data,prior}:{data:AnalyticsReport;prior?:AnalyticsReport}) {
  return <>
    <Box sx={{display:'grid',gap:2,alignItems:'start',gridTemplateColumns:{xs:'minmax(0,1fr)',md:'minmax(0,3fr) minmax(0,2fr)'}}}>
      <Daily data={data} />
      <Breakdown data={data} />
    </Box>
    <Heatmap data={data} />
    <Export data={data} prior={prior} />
  </>;
}
