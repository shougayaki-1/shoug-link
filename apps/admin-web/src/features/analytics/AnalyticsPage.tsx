import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { linkId } from '@shoug-link/admin-contract/links';
import type { AnalyticsReport } from '@shoug-link/admin-contract/analytics';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Container from '@mui/material/Container';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { LinkPicker, type PickerNavigation, type PickerOrigin } from './LinkPicker.tsx';
import { Comparison, type ComparisonSelection } from './Comparison.tsx';
import { errorText, invalidPeriod, japanDate, labels, loadAnalytics, type CheckAccess,
  preceding, query, readFilters, type Filters } from './model.ts';
import { Overview, Results, controls } from './Results.tsx';
import { ReauthenticateButton } from '../../ui/ReauthenticateButton.tsx';
import { Disclosure } from './Disclosure.tsx';
import { useReportUrl } from './ReportUrl.tsx';

function PeriodForm({current,apply}:{current:Filters;apply:(filters:Filters)=>void}) {
  const [draft,setDraft]=useState(current);
  const [message,setMessage]=useState('');
  const edit=(values:Partial<Filters>)=>{setDraft({...draft,...values});setMessage('');};
  return <Paper component="form" elevation={0} sx={{minWidth:0,...controls}} onSubmit={event=>{
    event.preventDefault();
    const problem=invalidPeriod(draft);
    setMessage(problem);
    if (!problem) apply(draft);
  }}>
    <Box sx={{display:'flex',alignItems:'center',gap:0.5,my:0.5,flexWrap:'wrap'}}>
      {[1,7,30].map(n=>{
        const from=japanDate(1-n),through=japanDate();
        const active=current.from===from && current.through===through;
        return <Button key={n} type="button" aria-pressed={active} variant={active?'contained':'outlined'} sx={{minHeight:44}}
          onClick={()=>apply({...current,from,through,hourly:n===1})}>{n===1?'今日':n+'日'}</Button>;
      })}
      <Typography variant="body2" color="text.secondary" sx={{ml:{sm:1}}}>{current.from===current.through?current.from:current.from+' 〜 '+current.through} JST</Typography>
    </Box>
    <Disclosure name="options" title="期間指定・内訳・比較" initial={!!invalidPeriod(current)}>
    <Box sx={{display:'flex',alignItems:'center',gap:0.5,my:1,flexWrap:'wrap'}}>
      <Typography variant="body2" color="text.secondary">昨日まで</Typography>
      {[7,30,90,365].map(n=><Button key={n} type="button" aria-label={'昨日までの'+n+'日'} sx={{px:0.5,minWidth:46,minHeight:44}}
        onClick={()=>edit({from:japanDate(-n),through:japanDate(-1),hourly:false})}>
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
    </Disclosure>
  </Paper>;
}

type Loaded={data:AnalyticsReport;prior?:AnalyticsReport};

function Report({id,filters,navigation}:{id?:string;filters:Filters;navigation:PickerNavigation}) {
  const [result,setResult]=useState<Loaded>();
  const [error,setError]=useState('');
  const [attempt,setAttempt]=useState(0);
  const {forget}=navigation;
  // A later denied or missing resource must also remove any already-visible
  // reports, identities and search results. Retrying starts with a fresh read.
  const checkAccess=useCallback((reason:unknown)=>{
    const status=(reason as {status?:number})?.status;
    if (status!==401 && status!==403 && status!==404) return false;
    forget();
    setResult(undefined);
    setError(errorText(reason));
    return true;
  },[forget]);
  useEffect(()=>{
    const abort=new AbortController();
    const {signal}=abort;
    setError('');setResult(undefined);
    Promise.all([loadAnalytics(filters,id,signal),
      filters.compare ? loadAnalytics(preceding(filters),id,signal) : undefined])
      .then(([data,prior])=>{ if (!signal.aborted) setResult({data,prior}); })
      .catch(cause=>{ if (!signal.aborted && !checkAccess(cause)) setError(errorText(cause)); });
    return ()=>abort.abort();
  },[id,filters,attempt,checkAccess]);
  if (error) return <>
    <Box>
      <Alert severity="warning">{error}</Alert>
      {error===errorText({status:401}) ? <ReauthenticateButton /> : <Button onClick={()=>setAttempt(n=>n+1)}>再試行</Button>}
    </Box>
  </>;
  if (!result) return <Typography role="status">集計を読み込んでいます。</Typography>;
  return <ReportContent result={result} filters={filters} checkAccess={checkAccess} navigation={navigation}/>;
}

function ReportContent({result,filters,checkAccess,navigation}:{
  result:Loaded;filters:Filters;checkAccess:CheckAccess;navigation:PickerNavigation;
}) {
  const [selection,setSelection]=useState<ComparisonSelection>();
  const link=result.data.link;
  const lookup=useReportUrl(link,checkAccess);
  return <>
    <Overview {...result} lookup={lookup} />
    <Results {...result} comparing={!!selection?.active} lookup={lookup} />
    {!link && <LinkPicker filters={filters} selection={selection} change={setSelection}
      checkAccess={checkAccess} navigation={navigation} />}
    {selection?.active && <>
      <Comparison items={selection.items} filters={filters} checkAccess={checkAccess} />
    </>}
  </>;
}

function sameTab(event:MouseEvent<HTMLAnchorElement>) {
  return !event.defaultPrevented && event.button===0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
}

export default function AnalyticsPage() {
  const [filters,setFilters]=useState(()=>readFilters(location.search));
  const [version,setVersion]=useState(0);
  const [origin,setOrigin]=useState<PickerOrigin>();
  const forget=useCallback(()=>setOrigin(undefined),[]);
  const title=useRef<HTMLHeadingElement>(null);
  const leaving=useRef(false);
  const id=location.pathname==='/analytics' ? undefined : location.pathname.split('/')[2];
  // Only the current same-tab round trip has a return point. Search text
  // and cursors never enter history, the URL, or browser storage.
  const navigation:PickerNavigation={origin,forget,open(event,source) {
    if (!sameTab(event)) return;
    event.preventDefault();
    history.pushState(null,'',event.currentTarget.href);
    setOrigin(source);
    setVersion(n=>n+1);
  }};
  useLayoutEffect(()=>{
    if (id && origin) {
      title.current?.focus({preventScroll:true});
      window.scrollTo(0,0);
    }
  },[id,origin]);
  useEffect(()=>{
    document.title='アクセス分析 | Shoug Link';
    const pop=()=>{
      leaving.current=false;
      const next=readFilters(location.search);
      if (query(next)!==query(filters)) forget();
      setFilters(next);
      setVersion(n=>n+1);
    };
    window.addEventListener('popstate',pop);
    return ()=>window.removeEventListener('popstate',pop);
  },[filters,forget]);
  const problem=invalidPeriod(filters);
  const form=<PeriodForm key={'period'+version} current={filters} apply={next=>{
    const path=location.pathname+query(next);
    if (path!==location.pathname+location.search) history.pushState(null,'',path);
    forget();
    setFilters(next);setVersion(n=>n+1);
  }} />;
  return <Container component="main" maxWidth="lg" sx={{py:{xs:1.5,sm:3}}}>
    <Stack spacing={1.5}>
      <Typography key={id} component="h1" variant="h5" tabIndex={-1} ref={title}>{id?'リンク別のアクセス分析':'アクセス分析'}</Typography>
      {id && <Box><Button href={'/analytics'+query(filters)} onClick={event=>{
        if (origin?.id!==id || !sameTab(event)) return;
        event.preventDefault();
        if (leaving.current) return;
        leaving.current=true;
        history.back();
      }}>すべてのリンクの分析へ</Button></Box>}
      {form}
      {problem ? <Alert severity="warning">{problem}</Alert> :
        (id!==undefined && !linkId.safeParse(id).success ? <Alert severity="warning">リンクを確認してください。</Alert> :
          <Report key={version} id={id} filters={filters} navigation={navigation}/>)}
    </Stack>
  </Container>;
}
