import { useEffect, useState, type ReactNode } from 'react';
import { linkId } from '@shoug-link/admin-contract/links';
import type { AnalyticsReport, AnalyticsTopLinks } from '@shoug-link/admin-contract/analytics';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Container from '@mui/material/Container';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { internalList } from '../links/internal-list.ts';
import { errorText, invalidPeriod, japanDate, labels, loadAnalytics, loadRanking,
  preceding, query, readFilters, type Filters } from './model.ts';
import { Overview, Results, panel } from './Results.tsx';

const controls={
  '& label':{display:'flex',gap:1,alignItems:'center',minHeight:44,fontSize:14},
  '& input[type=checkbox]':{width:18,height:18,margin:0,accentColor:'var(--sl-primary)'},
  '& input:not([type=checkbox]), & select':{font:'inherit',fontSize:16,minWidth:0,maxWidth:'100%',minHeight:46,
    borderRadius:2,px:1.5,border:1,borderColor:'var(--sl-outline)',color:'text.primary',bgcolor:'background.paper'},
  '& input:focus-visible, & select:focus-visible':{outline:'2px solid',outlineColor:'primary.main',outlineOffset:3},
};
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
    {message && <Alert severity="warning" sx={{my:1}}>{message}</Alert>}
    <Button type="submit" variant="contained">分析を更新</Button>
  </Paper>;
}

type Links={id:string;slug:string;clicks?:number}[];
function LinkRows({filters,links}:{filters:Filters;links:Links}) {
  return <Box component="ol" sx={{pl:3,m:0,mt:1}}>
    {links.map(link=><li key={link.id}>
      <Button href={'/links/'+link.id+'/analytics'+query(filters)} sx={{textTransform:'none',textAlign:'left',
        justifyContent:'flex-start',maxWidth:'100%',px:1}}>
        /{link.slug}{link.clicks!==undefined?'　推定 '+link.clicks.toLocaleString('ja-JP')+'件':''}
      </Button>
    </li>)}
  </Box>;
}

function LinkPicker({filters}:{filters:Filters}) {
  const [search,setSearch]=useState('');
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  const [ranking,setRanking]=useState<AnalyticsTopLinks>();
  const [items,setItems]=useState<Links>();
  async function select(top:boolean) {
    if (loading) return;
    setError('');setItems(undefined);setRanking(undefined);setLoading(true);
    try {
      if (top) {
        const result=await loadRanking(filters,AbortSignal.timeout(15000));
        setRanking(result);setItems(result.links);
      } else {
        const result=await internalList({q:search.trim(),limit:10});
        setItems(result.items.map(({id,slug})=>({id,slug})));
      }
    } catch (cause) { setError(errorText(cause)); }
    finally { setLoading(false); }
  }
  return <Paper component="section" elevation={0} sx={{...panel,...controls}}>
    <Typography component="h2" variant="h6">リンク別の分析</Typography>
    <Button onClick={()=>select(true)} variant="outlined" disabled={loading} sx={{my:1}}>転送数の上位を表示</Button>
    <Box component="form" sx={{display:'flex',flexWrap:'wrap',gap:1,
      alignItems:'end','& label':{flex:'1 1 150px',flexDirection:'column',alignItems:'stretch',maxWidth:'100%'}}}
      onSubmit={event=>{event.preventDefault();void select(false);}}>
      <label>リンク検索<input type="search" value={search} maxLength={256} autoComplete="off"
        placeholder="名前または短縮名" onChange={e=>setSearch(e.target.value)} /></label>
      <Button type="submit" disabled={loading || !search.trim()}>リンクを探す</Button>
    </Box>
    {loading && <Typography role="status">リンクを確認しています。</Typography>}
    {error && <Alert severity="warning">{error}</Alert>}
    {ranking && <Typography variant="body2">
      {ranking.daily.some(row=>row.sampled || row.status!=='complete') && 'サンプリング・欠測などの影響があります。'}
      {ranking.truncated && '表示できる上位50件までです。'}
    </Typography>}
    {items && !ranking && <Typography variant="body2">検索結果を10件まで表示します。</Typography>}
    {items && (!items.length ? <Typography>表示できるリンクがありません。</Typography> :
      <LinkRows filters={filters} links={items} />)}
  </Paper>;
}

function Report({id,filters,children}:{id?:string;filters:Filters;children:ReactNode}) {
  const [result,setResult]=useState<{data:AnalyticsReport;prior?:AnalyticsReport}>();
  const [error,setError]=useState('');
  const [attempt,setAttempt]=useState(0);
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
  return <>
    <Overview {...result} />
    <Box sx={{display:'grid',gap:2,gridTemplateColumns:{xs:'minmax(0,1fr)',md:id?'1fr':'minmax(0,3fr) minmax(0,2fr)'}}}>
      {children}
      {!id && <LinkPicker filters={filters} />}
    </Box>
    <Results {...result} />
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
