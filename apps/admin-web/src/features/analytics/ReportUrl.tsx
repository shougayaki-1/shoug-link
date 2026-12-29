import { useEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { loadShortUrl, type CheckAccess, type ReportLink } from './model.ts';

// Only the individual report needs an automatic read. Up to 50 ranked links
// can be visible at once, so resolve those only at the user's request.
export function ReportUrl({link, rank, checkAccess}:{link:ReportLink; rank?:number; checkAccess:CheckAccess}) {
  const [attempt,setAttempt]=useState(rank ? 0 : 1);
  const [url,setUrl]=useState('');
  const [failure,setFailure]=useState(false);
  const feedback=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if (!attempt) return;
    const controller=new AbortController();
    const {signal}=controller;
    loadShortUrl(link,signal).then(
      value=>{ if (!signal.aborted) setUrl(value); },
      reason=>{ if (!signal.aborted && !checkAccess(reason)) setFailure(true); },
    );
    return ()=>controller.abort();
  },[link,attempt,checkAccess]);

  const label=failure ? '主URLを再確認' : '主URLを確認';
  return <Box ref={feedback} tabIndex={-1} sx={{minWidth:0,overflowWrap:'anywhere'}}>
    {failure && <Typography variant="body2" role="alert" color="error">
      主URLを確認できません。<br />リンクID　<bdi>{link.id}</bdi>
    </Typography>}
    {(!attempt || failure) ? <Button size="small" sx={{px:1}} aria-label={rank ? rank+'位の'+label : label}
      onClick={()=>{
        // The trigger is replaced by a status. An older response must not
        // scroll the user back once they have moved to another ranked link.
        feedback.current?.focus({preventScroll:true});
        setFailure(false);
        setAttempt(n=>n+1);
      }}>{label}</Button>
      : <Typography variant="body2" role="status" sx={{fontFamily:url?'monospace':undefined}}>
        {url ? <bdi dir="ltr">{url}</bdi> : '主URLを確認中…'}
      </Typography>}
  </Box>;
}
