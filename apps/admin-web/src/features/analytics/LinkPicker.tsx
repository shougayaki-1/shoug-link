import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import type { AnalyticsTopLinks } from '@shoug-link/admin-contract/analytics';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { listError } from '../links/list/model.ts';
import { Choices, LinkLabel, type ChooseLinks } from './Comparison.tsx';
import { controls, panel } from './Results.tsx';
import { RankedUrl } from './ReportUrl.tsx';
import { errorText, loadRanking, query, SearchChanged, searchLinks, type CheckAccess, type Filters,
  type PagePosition, type SearchPage } from './model.ts';

type Action='search'|'next'|'previous'|'resume'|'top';
type Results={ranking:AnalyticsTopLinks} | {pages:(SearchPage|PagePosition)[];index:number};

// No titles, URLs or old rows cross the individual-report boundary.
export type PickerOrigin={id:string;search:string;previous?:PagePosition[]};
export type PickerNavigation={
  origin?:PickerOrigin;
  open:(event:MouseEvent<HTMLAnchorElement>,source:PickerOrigin)=>void;
  forget:()=>void;
};

type Props={filters:Filters;checkAccess:CheckAccess};
function Ranking({ranking,filters,checkAccess,open}:Props & {
  ranking:AnalyticsTopLinks;open:(event:MouseEvent<HTMLAnchorElement>,id:string)=>void;
}) {
  const sameSlug=new Set(ranking.links.map(link=>link.slug)).size!==ranking.links.length;
  return <>
    {ranking.daily.some(row=>row.sampled || row.status!=='complete') &&
      <Typography variant="body2">サンプリング・欠測などの影響があります。</Typography>}
    {ranking.truncated && <Typography variant="body2">表示できる上位50件までです。</Typography>}
    {sameSlug && <Typography variant="body2" color="text.secondary">
      同じ短縮名のリンクがあります。「主URLを確認」でドメインを見分けられます。
    </Typography>}
    <Box component="ol" sx={{m:0,pl:0,listStyle:'none'}}>
      {ranking.links.map((link,index)=><Box component="li" key={link.id} sx={{borderBottom:1,borderColor:'divider',
        display:'flex',alignItems:'center',flexWrap:'wrap',justifyContent:'space-between',gap:0.5,py:0.5}}>
        <Button href={'/links/'+link.id+'/analytics'+query(filters)} onClick={event=>open(event,link.id)} sx={{textAlign:'left',
          justifyContent:'flex-start',px:0.5,maxWidth:'100%',flexWrap:'wrap',gap:0.75,borderRadius:2}}>
          <Box component="span" sx={{color:'text.secondary'}}>{index+1}位</Box>
          <bdi dir="ltr">/{link.slug}</bdi> 推定 {link.clicks.toLocaleString('ja-JP')}件
        </Button>
        <RankedUrl link={link} rank={index+1} checkAccess={checkAccess} />
      </Box>)}
    </Box>
  </>;
}

export function LinkPicker({filters,selection,change,checkAccess,navigation}:Props & ChooseLinks & {navigation:PickerNavigation}) {
  const {origin}=navigation;
  const [search,setSearch]=useState(origin?.search ?? '');
  const [busy,setBusy]=useState<Action>();
  const [error,setError]=useState<{text:string;retry:Action}>();
  const [result,setResult]=useState<Results>();
  const request=useRef<AbortController|null>(null);
  const latestSelection=useRef(selection);
  useLayoutEffect(()=>{latestSelection.current=selection;},[selection]);
  const section=useRef<HTMLElement>(null);
  const heading=useRef<HTMLHeadingElement>(null);
  const alert=useRef<HTMLDivElement>(null);
  const returning=useRef(origin?.id);
  useLayoutEffect(()=>{
    if (origin) void run(origin.previous ? 'resume' : 'top');
    return ()=>{
      request.current?.abort();
      request.current=null;
    };
  },[]);
  useLayoutEffect(()=>{
    if (busy || (!result && !error)) return;
    const id=returning.current;
    if (!error) returning.current=undefined;
    const active=document.activeElement;
    if (active?.matches('input') || (active!==document.body && (id || !section.current?.contains(active)))) return;
    const link=id && section.current?.querySelector<HTMLAnchorElement>('a[href^="/links/'+id+'/analytics"]');
    const target=error ? alert.current : link || heading.current;
    target?.focus();
  },[result,busy,error]);

  function clear() {
    navigation.forget();
    returning.current=undefined;
    request.current?.abort();
    request.current=null;
    setBusy(undefined);
    setError(undefined);
    setResult(undefined);
  }

  const found=result && 'pages' in result ? result : undefined;
  const current=found?.pages[found.index];
  const ranking=result && 'ranking' in result ? result.ranking : undefined;
  const earlier=found?.pages.slice(0,found.index) ?? [];
  // A valid cursor lets us continue, not infer how many preceding rows still exist.
  const offset=earlier.some(page=>!page.items) ? undefined : earlier.reduce((n,page)=>n+page.items!.length,0);
  async function run(action:Action) {
    if (request.current || (action!=='top' && !search.trim())) return;
    const controller=request.current=new AbortController();
    const {signal}=controller;
    setBusy(action);
    setError(undefined);
    if (action!=='next' && action!=='previous') setResult(undefined);
    try {
      if (action==='top') {
        const ranking=await loadRanking(filters,signal);
        if (!signal.aborted) setResult({ranking});
      } else {
        const previous=action==='next' && found ? found.pages :
          action==='previous' && found ? found.pages.slice(0,found.index-1) :
          action==='resume' ? origin?.previous ?? [] : [];
        const page=await searchLinks(search.trim(),previous,signal);
        if (action==='resume' && !page.items.some(item=>item.id===origin?.id)) throw new SearchChanged();
        if (latestSelection.current?.items.some(selected=>page.items.some(item=>item.id===selected.id ?
          item.shortUrl!==selected.shortUrl || item.title!==selected.title : item.shortUrl===selected.shortUrl))) {
          throw new SearchChanged();
        }
        if (!signal.aborted) setResult({pages:[...previous,page],index:previous.length});
      }
    } catch (reason) {
      if (signal.aborted || checkAccess(reason)) return;
      const changed=reason instanceof SearchChanged;
      const text=action==='top' ? errorText(reason) : listError(reason);
      if (changed) {
        navigation.forget();
        returning.current=undefined;
        setResult(undefined);
        change();
        setError({text:'検索結果が変わりました。先頭から検索し直してください。',retry:'search'});
      } else setError({text,retry:action});
    } finally {
      if (!signal.aborted) {
        request.current=null;
        setBusy(undefined);
      }
    }
  }

  function turn(index:number) {
    if (!found || request.current) return;
    setError(undefined);
    if (found.pages[index]?.items) setResult({...found,index});
    else void run(index<found.index?'previous':'next');
  }

  const empty=(current?.items?.length ?? ranking?.links.length)===0;
  return <Paper component="section" ref={section} elevation={0} sx={{...panel,...controls}}>
    <Typography component="h2" variant="h6">リンク別の分析</Typography>
    <Box component="form" sx={{display:'flex',flexWrap:'wrap',gap:1,mt:1,alignItems:'end',
      '& label':{flex:'1 1 150px',flexDirection:'column',alignItems:'stretch',minWidth:0}}}
      onSubmit={event=>{event.preventDefault();void run('search');}}>
      <label>リンク検索<input type="search" value={search} maxLength={256} autoComplete="off"
        placeholder="名前または短縮名" onChange={event=>{clear();setSearch(event.target.value);}} /></label>
      <Button type="submit" variant="contained" disabled={!!busy || !search.trim()}>リンクを探す</Button>
    </Box>
    <Box sx={{display:'flex',flexWrap:'wrap',gap:1,my:1}}>
      {!selection && <Button onClick={()=>run('top')} variant="outlined" disabled={!!busy}>転送数の上位を表示</Button>}
      <Button aria-expanded={!!selection} variant="outlined" onClick={()=>{
        if (ranking || busy==='top' || error?.retry==='top') clear();
        change(selection ? undefined : {items:[],active:false});
      }}>{selection ? '比較を終了' : '2件を比較'}</Button>
    </Box>
    <Choices filters={filters} selection={selection} change={change} />
    {busy && <Typography role="status">リンクを確認しています。</Typography>}
    {error && <Alert severity="warning" ref={alert} tabIndex={-1}>
      {error.text}
      <Box><Button onClick={()=>run(error.retry)}>{error.retry==='next'?'続きを再試行':'再試行'}</Button></Box>
    </Alert>}
    {result && <Typography component="h3" variant="subtitle2" ref={heading} tabIndex={-1} sx={{mt:1}}>
      {ranking ? '転送数の上位' : !current?.items?.length ? '検索結果' :
        offset===undefined ? '検索結果　前回の続き（'+current.items.length+'件）' :
          '検索結果　'+(offset+1)+'〜'+(offset+current.items.length)+'件目'}
    </Typography>}
    {ranking && search.trim() && <Typography variant="body2">
      上位はすべてのリンクが対象です。検索語では絞り込みません。
    </Typography>}
    {empty ? <Typography>表示できるリンクがありません。</Typography> :
      ranking ? <Ranking ranking={ranking} filters={filters} checkAccess={checkAccess}
        open={(event,id)=>navigation.open(event,{id,search})} /> :
      current?.items && found && <>
        <Box component="ul" sx={{listStyle:'none',p:0,m:0}}>
          {current.items.map(item=>{
            const checked=selection?.items.some(other=>other.id===item.id);
            return <Box component="li" key={item.id} sx={{borderBottom:1,borderColor:'divider'}}>
              {selection ? <Box component="label" sx={{py:1,px:1,minHeight:48,cursor:'pointer',
                bgcolor:checked?'var(--sl-field)':undefined,'& input':{flexShrink:0}}}>
                <input type="checkbox" checked={checked} disabled={!!busy || (!checked && selection.items.length===2)}
                  onChange={()=>change({items:checked ? selection.items.filter(other=>other.id!==item.id) :
                    [...selection.items,item],active:false})} />
                <LinkLabel item={item} />
              </Box> : <Button href={'/links/'+item.id+'/analytics'+query(filters)}
                onClick={event=>navigation.open(event,{id:item.id,search,
                  previous:earlier.map(({nextCursor})=>({nextCursor}))})}
                sx={{width:'100%',display:'block',textAlign:'left',py:1.25,px:1,borderRadius:2}}>
                <LinkLabel item={item} />
              </Button>}
            </Box>;
          })}
        </Box>
        {(found.index>0 || current.nextCursor) && <Box sx={{display:'flex',mt:1,gap:1,flexWrap:'wrap'}}>
          <Button disabled={!!busy || !found.index} onClick={()=>turn(found.index-1)}>前のページ</Button>
          <Button variant="outlined" disabled={!!busy || !current.nextCursor}
            onClick={()=>turn(found.index+1)}>次のページ</Button>
        </Box>}
      </>}
  </Paper>;
}
