import { useState } from 'react';
import type { AnalyticsReport } from '@shoug-link/admin-contract/analytics';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { hourlyCoverage, hourlyNote } from './hourly-presentation.ts';
import type { panel as panelStyle, table as tableStyle } from './Results.tsx';

const format=new Intl.NumberFormat('ja-JP');
const count=(value:number|null)=>value===null?'—':format.format(value);
const pageSize=7;
const weekdays='日月火水木金土';

export function Heatmap({data,panel,table}:{data:AnalyticsReport;panel:typeof panelStyle;table:typeof tableStyle}) {
  const {daily,hourly}=data;
  const [start,setStart]=useState(0);
  if (!hourly) return null;
  const first=Math.min(start,Math.max(0,daily.length-1));
  const end=Math.min(first+pageSize,daily.length);
  const shown=daily.slice(first,end);
  const hours=hourly.slice(first*24,end*24);
  const peak=Math.max(1,...hourly.map(row=>row.clicks??0));
  const coverage=hourlyCoverage(hours);
  const total=hours.length;
  return <Paper component="section" aria-label="時間帯別の転送数（JST）" elevation={0} sx={panel}>
    <Typography component="h2" variant="h6">時間帯別の転送数（JST）</Typography>
    <Typography variant="body2" sx={{my:0.5}}>表示期間の推定転送数です。「—」は未観測、0は記録された0件です。</Typography>
    <Box sx={{display:'flex',alignItems:'center',justifyContent:'space-between',flexWrap:'wrap',gap:1,my:1}}>
      {daily.length>pageSize && <Button disabled={first===0} sx={{minHeight:44}} onClick={()=>setStart(n=>Math.max(0,n-pageSize))}>前の7日</Button>}
      <Typography variant="body2" component="bdi" dir="ltr" role="status">
        {shown[0]!.date}{shown.length>1 && ' 〜 '+shown.at(-1)!.date}
      </Typography>
      {daily.length>pageSize && <Button disabled={end===daily.length} sx={{minHeight:44}} onClick={()=>setStart(n=>n+pageSize)}>次の7日</Button>}
    </Box>
    <Typography variant="body2" color="text.secondary">観測 {coverage.observed}/{total}時間・一部のみ／欠測／未集計 {coverage.incomplete}時間</Typography>
    <Typography variant="body2" color="text.secondary" sx={{mb:1}}>
      サンプリングを検出 {coverage.sampled}時間・判定不明 {coverage.samplingUnknown}時間
    </Typography>
    <Typography variant="body2">セルの背景の濃さは選択期間全体で共通です。横にスクロールできます。</Typography>
    <Box tabIndex={0} role="region" aria-label="時間帯別の表" sx={{overflow:'auto',maxHeight:540,maxWidth:'100%',
      '&:focus-visible':{outline:'2px solid',outlineColor:'primary.main',outlineOffset:2}}}>
      <Box component="table" aria-label="日付と時間ごとの推定転送数"
        sx={{...table,'& thead th':{position:'sticky',top:0,zIndex:1,bgcolor:'background.paper',whiteSpace:'nowrap'},
          '& th:first-of-type':{textAlign:'left',position:'sticky',left:0,bgcolor:'background.paper',whiteSpace:'nowrap'},
          '& thead th:first-of-type':{zIndex:2},'& td':{minWidth:'6.6rem'}}}>
        <thead><tr><th scope="col">時刻</th>{shown.map(row=><th key={row.date} scope="col">
          {row.date.slice(5)}（{weekdays[new Date(row.date).getUTCDay()]}）
        </th>)}</tr></thead>
        <tbody>{Array.from({length:24},(_,h)=><tr key={h}>
          <th scope="row">{h}時</th>
          {shown.map((row,i)=>{
            const hour=hours[24*i+h]!;
            const n=hour.clicks;
            return <td key={row.date} style={{background:n ? 'rgba(85, 120, 229, '+(0.08+0.2*n/peak)+')' : undefined}}>
              <span data-hour-count>{count(n)}</span>
              <Typography component="div" variant="caption" color="text.secondary">{hourlyNote(hour)}</Typography>
            </td>;
          })}
        </tr>)}</tbody>
      </Box>
    </Box>
  </Paper>;
}
