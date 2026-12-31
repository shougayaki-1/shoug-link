import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { loadShortUrl, type CheckAccess, type ReportLink } from './model.ts';

// Share a single read between the individual heading and its download.
// Rankings stay on demand, and the overview never needs a URL lookup.
export function useReportUrl(link:ReportLink|null,checkAccess:CheckAccess,automatic=true) {
  const [attempt,setAttempt]=useState(automatic ? 1 : 0);
  const [url,setUrl]=useState<string|null>();
  useEffect(()=>{
    if (!link || !attempt) return;
    const controller=new AbortController();
    const {signal}=controller;
    loadShortUrl(link,signal).then(
      value=>{ if (!signal.aborted) setUrl(value); },
      reason=>{ if (!signal.aborted && !checkAccess(reason)) setUrl(null); },
    );
    return ()=>controller.abort();
  },[link,attempt,checkAccess]);
  return {url,requested:attempt>0,retry:()=>{setUrl(undefined);setAttempt(n=>n+1);}};
}

export type UrlCheck=ReturnType<typeof useReportUrl>;

export function RankedUrl({link,rank,checkAccess}:{link:ReportLink;rank:number;checkAccess:CheckAccess}) {
  const lookup=useReportUrl(link,checkAccess,false);
  return <ReportUrl link={link} rank={rank} lookup={lookup} />;
}

export function ReportUrl({link,rank,lookup}:{link:ReportLink;rank?:number;lookup:UrlCheck}) {
  const feedback=useRef<HTMLDivElement>(null);
  const {url,requested,retry}=lookup;
  useLayoutEffect(()=>{
    // Only the focused (most recently activated) row can scroll on arrival.
    // Its feedback may become taller when the URL replaces the loading text.
    if (rank && url!==undefined && document.activeElement===feedback.current)
      feedback.current?.scrollIntoView({block:'nearest'});
  },[rank,url]);
  const failure=url===null;
  const label=failure ? '主URLを再確認' : '主URLを確認';
  return <Box ref={feedback} tabIndex={-1} sx={{minWidth:0,overflowWrap:'anywhere'}}>
    {failure && <Typography variant="body2" role="alert" color="error">
      主URLを確認できません。<br />リンクID　<bdi>{link.id}</bdi>
    </Typography>}
    {(!requested || failure) ? <Button size="small" sx={{px:1}} aria-label={rank ? rank+'位の'+label : label}
      onClick={()=>{
        // The trigger is replaced by a status. An older response must not
        // scroll the user back once they have moved to another ranked link.
        feedback.current?.focus({preventScroll:true});
        retry();
      }}>{label}</Button>
      : <Typography variant="body2" role="status" sx={{fontFamily:url?'monospace':undefined}}>
        {url ? <bdi dir="ltr">{url}</bdi> : '主URLを確認中…'}
      </Typography>}
  </Box>;
}
