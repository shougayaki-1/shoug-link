import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { linkId } from '@shoug-link/admin-contract/links';
import type { AnalyticsReport } from '@shoug-link/admin-contract/analytics';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Container from '@mui/material/Container';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { LinkPicker } from './LinkPicker.tsx';
import { Comparison, type ComparisonSelection } from './Comparison.tsx';
import { errorText, invalidPeriod, japanDate, labels, loadAnalytics, type CheckAccess,
  preceding, query, readFilters, type Filters } from './model.ts';
import { Overview, Results, panel, controls } from './Results.tsx';
import { useReportUrl } from './ReportUrl.tsx';

function PeriodForm({current,apply}:{current:Filters;apply:(filters:Filters)=>void}) {
  const [draft,setDraft]=useState(current);
  const [message,setMessage]=useState('');
  const edit=(values:Partial<Filters>)=>{setDraft({...draft,...values});setMessage('');};
  return <Paper component="form" elevation={0} sx={{...panel,...controls}} onSubmit={event=>{
    event.preventDefault();
    const problem=invalidPeriod(draft);
    setMessage(problem);
    if (!problem) apply(draft);
  }}>
    <Typography component="h2" variant="h6">分析期間と内訳</Typography>
    <Box sx={{display:'flex',alignItems:'center',gap:0.5,my:1,flexWrap:'wrap'}}>
      <Typography variant="body2" color="text.secondary">昨日まで</Typography>
      {[7,30,90,365].map(n=><Button key={n} type="button" aria-label={'昨日までの'+n+'日'} sx={{px:0.5,minWidth:46,minHeight:44}}
        onClick={()=>edit({from:japanDate(-n),through:japanDate(-1),hourly:n<90 && draft.hourly})}>
        {n}日間
      </Button>)}
    </Box>
    <Box sx={{display:'flex',flexWrap:'wrap',gap:2,'& label':{flexDirection:'column',alignItems:'stretch'}}}>
      <label>開始日<input required type="date" value={draft.from} max={japanDate()}
        onChange={e=>edit({from:e.target.value})} /></label>
      <label>終了日<input required type="date" value={draft.through} max={japanDate()}
        onChange={e=>edit({through:e.target.value})} /></label>
      <label>内訳<select value={draft.dimension} onChange={e=>edit({dimension:e.target.value as Filters['dimension']})}>
        {Object.entries(labels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select></label>
    </Box>
    <Box sx={{display:'flex',flexWrap:'wrap',gap:1.5,my:1}}>
      <label><input type="checkbox" checked={draft.hourly} onChange={e=>edit({hourly:e.target.checked})} />時間帯別も表示（直近90日）</label>
      <label><input type="checkbox" checked={draft.compare} onChange={e=>edit({compare:e.target.checked})} />前の同期間と比較</label>
    </Box>
    {message ? <Alert severity="warning" sx={{my:1}}>{message}</Alert> :
      query(draft)!==query(current) && <Typography variant="body2" sx={{mb:1}} role="status">
        設定は未適用です。「分析を更新」で反映します。
      </Typography>}
    <Button type="submit" variant="contained">分析を更新</Button>
  </Paper>;
}

type Loaded={data:AnalyticsReport;prior?:AnalyticsReport};

function Report({id,filters,children}:{id?:string;filters:Filters;children:ReactNode}) {
  const [result,setResult]=useState<Loaded>();
  const [error,setError]=useState('');
  const [attempt,setAttempt]=useState(0);
  // A later denied or missing resource must also remove any already-visible
  // reports, identities and search results. Retrying starts with a fresh read.
  const checkAccess=useCallback((reason:unknown)=>{
    const status=(reason as {status?:number})?.status;
    if (status!==401 && status!==403 && status!==404) return false;
    setResult(undefined);
    setError(errorText(reason));
    return true;
  },[]);
  useEffect(()=>{
    const abort=new AbortController();
    const {signal}=abort;
    setError('');setResult(undefined);
    Promise.all([loadAnalytics(filters,id,signal),
      filters.compare ? loadAnalytics(preceding(filters),id,signal) : undefined])
      .then(([data,prior])=>{ if (!signal.aborted) setResult({data,prior}); })
      .catch(cause=>{ if (!signal.aborted) setError(errorText(cause)); });
    return ()=>abort.abort();
  },[id,filters,attempt]);
  if (error) return <>
    {children}
    <Box>
      <Alert severity="warning">{error}</Alert>
      <Button onClick={()=>setAttempt(n=>n+1)}>再試行</Button>
    </Box>
  </>;
  if (!result) return <Typography role="status">集計を読み込んでいます。</Typography>;
  return <ReportContent result={result} filters={filters} checkAccess={checkAccess}>{children}</ReportContent>;
}

function ReportContent({result,filters,checkAccess,children}:{
  result:Loaded;filters:Filters;checkAccess:CheckAccess;children:ReactNode;
}) {
  const [selection,setSelection]=useState<ComparisonSelection>();
  const link=result.data.link;
  const lookup=useReportUrl(link,checkAccess);
  return <>
    <Overview {...result} lookup={lookup} />
    <Box sx={{display:'grid',gap:2,gridTemplateColumns:{xs:'minmax(0,1fr)',md:link?'1fr':'minmax(0,3fr) minmax(0,2fr)'}}}>
      {children}
      {!link && <LinkPicker filters={filters} selection={selection} change={setSelection} checkAccess={checkAccess} />}
    </Box>
    {selection?.active && <>
      <Comparison items={selection.items} filters={filters} checkAccess={checkAccess} />
      <Typography component="h2" variant="h5">すべてのリンクの分析</Typography>
    </>}
    <Results {...result} comparing={!!selection?.active} lookup={lookup} />
  </>;
}

export default function AnalyticsPage() {
  const [filters,setFilters]=useState(()=>readFilters(location.search));
  const [version,setVersion]=useState(0);
  const id=location.pathname==='/analytics' ? undefined : location.pathname.split('/')[2];
  useEffect(()=>{
    document.title='アクセス分析 | Shoug Link';
    const pop=()=>{setFilters(readFilters(location.search));setVersion(n=>n+1);};
    window.addEventListener('popstate',pop);
    return ()=>window.removeEventListener('popstate',pop);
  },[]);
  const problem=invalidPeriod(filters);
  const form=<PeriodForm key={'period'+version} current={filters} apply={next=>{
    const path=location.pathname+query(next);
    if (path!==location.pathname+location.search) history.pushState(null,'',path);
    setFilters(next);setVersion(n=>n+1);
  }} />;
  return <Container component="main" maxWidth="lg" sx={{py:3}}>
    <Stack spacing={2}>
      <Typography component="h1" variant="h4">{id?'リンク別のアクセス分析':'アクセス分析'}</Typography>
      <Typography variant="body2" color="text.secondary">転送が成立した回数を日本時間（JST）で集計します。</Typography>
      {id && <Box><Button href={'/analytics'+query(filters)}>すべてのリンクの分析へ</Button></Box>}
      {problem ? <>{form}<Alert severity="warning">{problem}</Alert></> :
        (id!==undefined && !linkId.safeParse(id).success ? <Alert severity="warning">リンクを確認してください。</Alert> :
          <Report key={version} id={id} filters={filters}>{form}</Report>)}
    </Stack>
  </Container>;
}
