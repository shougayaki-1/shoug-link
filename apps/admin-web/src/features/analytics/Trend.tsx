import { useId, useState, type MouseEvent } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import type { AnalyticsReport } from '@shoug-link/admin-contract/analytics';
import { statusLabels } from './model.ts';

type Point={label:string;short:string;clicks:number|null;status:AnalyticsReport['daily'][number]['status'];sampled:boolean|null};
const count=new Intl.NumberFormat('ja-JP');
const jstHour=(hour:string)=>new Date(Date.parse(hour)+9*3_600_000).getUTCHours()+'時';

function points(report:AnalyticsReport):Point[] {
  return report.daily.length===1 && report.hourly
    ? report.hourly.map(row=>({...row,label:jstHour(row.hour),short:jstHour(row.hour)}))
    : report.daily.map(row=>({...row,label:row.date,short:row.date.slice(5).replace('-','/')}));
}

// Small inline SVG, no chart library or secondary analytics request.
// Unobserved intervals occupy the full plot height and never look like zero.
export function Trend({data,prior}:{data:AnalyticsReport;prior?:AnalyticsReport}) {
  const pattern=useId(), caption=useId();
  const rows=points(data);
  const previousRows=prior && prior.daily.length===data.daily.length && rows.length===data.daily.length ? points(prior) : undefined;
  const [selected,setSelected]=useState<number>();
  const current=selected===undefined ? undefined : rows[selected];
  const previous=selected===undefined ? undefined : previousRows?.[selected];
  const max=Math.max(1,...rows.map(row=>row.clicks??0),...(previousRows?.map(row=>row.clicks??0)??[]));
  const step=Math.pow(10,Math.floor(Math.log10(max)));
  const ceiling=Math.ceil(max/step)*step;
  const width=720,height=144,cell=width/rows.length;
  const y=(n:number)=>height-(n/ceiling)*height;
  const ticks=ceiling===1 ? [1,0] : [ceiling,Math.round(ceiling/2),0];
  const labels=[0,Math.round((rows.length-1)/2),rows.length-1].filter((index,i,list)=>list.indexOf(index)===i);
  const describe=(row:Point)=>row.clicks===null?'未観測':count.format(row.clicks)+' 件';
  return <Box component="figure" sx={{m:0,mb:1}} aria-labelledby={caption}>
    <Box sx={{display:'grid',gridTemplateColumns:'auto minmax(0,1fr)',gap:1}}>
      <Box aria-hidden="true" sx={{display:'flex',flexDirection:'column',justifyContent:'space-between',alignItems:'end',
        minWidth:32,pr:0.5,fontSize:'0.75rem',height:156,color:'text.secondary',fontVariantNumeric:'tabular-nums'}}>
        {ticks.map((tick,i)=><span key={i}>{count.format(tick)}</span>)}
      </Box>
      <Box sx={{minWidth:0}}>
        <Box component="svg" role="img" aria-label={rows.length+'区間の転送数グラフ。縞は未観測。点は観測された0件。'}
          viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none"
          onClick={(event:MouseEvent<SVGSVGElement>)=>{
            const bounds=event.currentTarget.getBoundingClientRect();
            setSelected(Math.max(0,Math.min(rows.length-1,Math.floor((event.clientX-bounds.left)*rows.length/bounds.width))));
          }}
          sx={{width:'100%',height:156,display:'block',cursor:'crosshair',color:'primary.main',borderBottom:1,borderColor:'divider'}}>
          <defs><pattern id={pattern} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="7" height="7" fill="var(--sl-outline)" opacity=".10"/>
            <line x1="0" y1="0" x2="0" y2="7" stroke="var(--sl-outline)" strokeWidth="1.2" opacity=".8"/>
          </pattern></defs>
          {ticks.map(tick=><line key={tick} x1="0" x2={width} y1={y(tick)} y2={y(tick)}
            stroke="var(--sl-outline)" strokeWidth=".7" opacity=".38" vectorEffect="non-scaling-stroke"/>)}
          {rows.map((row,i)=><g key={row.label} data-observation={row.clicks===null?'missing':row.clicks===0?'zero':'observed'}>
            <title>{row.label} {describe(row)}（{statusLabels[row.status]}）</title>
            {row.clicks===null ? <rect x={cell*i+cell*.08} y={0} width={cell*(previousRows?.[i] ? .38:.84)} height={height}
              fill={'url(#'+pattern+')'} opacity=".65"/> :
              row.clicks===0 ? <rect x={cell*(i+.42)} y={height-2.5} width={cell*.16} height="2.5" fill="currentColor" /> :
                <rect x={cell*(i+.12)} y={y(row.clicks)} width={cell*(previousRows?.[i] ? .36:.76)}
                  height={height-y(row.clicks)} rx={2} fill="currentColor" opacity={row.status==='complete'&&!row.sampled?1:.65}/>}
            {previousRows && previousRows[i]?.clicks===null && <rect x={cell*(i+.52)} y={0} width={cell*.36}
              height={height} fill={'url(#'+pattern+')'} opacity=".65"/>}
            {previousRows?.[i]?.clicks!=null &&
              (previousRows[i]!.clicks===0 ? <rect x={cell*(i+.64)} y={height-2.5} width={cell*.16} height="2.5" fill="var(--sl-secondary)"/> :
                <rect x={cell*(i+.52)} y={y(previousRows[i]!.clicks!)} width={cell*.36} height={height-y(previousRows[i]!.clicks!)}
                  fill="var(--sl-secondary)" opacity=".55" rx={2}/>)}
            {selected===i && <rect x={cell*i} y={0} width={cell} height={height} stroke="currentColor" fill="none" vectorEffect="non-scaling-stroke"/>}
          </g>)}
        </Box>
        <Box aria-hidden="true" sx={{display:'flex',justifyContent:labels.length===1?'center':'space-between',
          color:'text.secondary',fontSize:'0.75rem',pt:.5}}>
          {labels.map(i=><span key={i}>{rows[i]!.short}</span>)}
        </Box>
      </Box>
    </Box>
    <Typography component="figcaption" id={caption} variant="body2" color="text.secondary" sx={{mt:1}}>
      {current ? `${current.label}　${describe(current)}（${statusLabels[current.status]}）${previous?' / 前期間 '+describe(previous):''}`
        : '縞：未観測　・：0件'+(previousRows?'　灰色：前の同期間':'')}
    </Typography>
  </Box>;
}
