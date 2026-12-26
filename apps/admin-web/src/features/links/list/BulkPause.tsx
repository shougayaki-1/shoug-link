import { useRef, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { detailedLink } from '@shoug-link/admin-contract/links';
import { webMutation } from '../quick-create/internal.ts';
import type { ListItem } from './model.ts';

type Job = { item: ListItem; key: string; result: keyof typeof labels };
const labels = {
  ready:'未実行', done:'停止済み', conflict:'変更あり・再取得が必要', denied:'認証・権限を確認',
  unknown:'結果未確認', failed:'設定を確認',
};

async function pause(job:Job):Promise<Job['result']> {
  const {item,key}=job;
  try {
    const {sent,response}=await webMutation('/internal/api/links/'+item.id,'PATCH',key,{status:'paused'},item.etag);
    if (response.status===401 || response.status===403) return 'denied';
    if (!sent) return 'unknown';
    if ([404,409,412].includes(response.status)) return 'conflict';
    if (response.status===422) return 'failed';
    if (response.status!==200) return 'unknown';
    const saved=detailedLink.parse(await response.json());
    return saved.id===item.id && saved.revision===item.revision+1 && saved.status==='paused'?'done':'unknown';
  } catch {
    return 'unknown';
  }
}

export function BulkPause({items,reload}:{items:ListItem[];reload:()=>void}) {
  const [jobs,setJobs]=useState<Job[]>([]);
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const targets=items.filter(item=>item.status==='active');
  const attempted=jobs.some(job=>job.result!=='ready');
  const retryable=(job:Job)=>job.result==='ready'||job.result==='unknown'||job.result==='denied';
  function close() {
    if (running.current) return;
    setJobs([]);
    if (attempted) reload();
  }
  async function run() {
    if (running.current) return;
    running.current=true;
    setBusy(true);
    try {
      for (const job of jobs.filter(retryable)) {
        const result=await pause(job);
        setJobs(previous=>previous.map(row=>row.key===job.key?{...row,result}:row));
        if (result==='denied'||result==='unknown') break;
      }
    } finally {
      running.current=false;
      setBusy(false);
    }
  }
  if (!targets.length) return null;
  return <>
    <Button color="error" onClick={()=>setJobs(targets.map(item=>({item,key:crypto.randomUUID(),result:'ready'})))}>
      選択した公開設定のリンクを停止（{targets.length}件）
    </Button>
    <Dialog open={jobs.length>0} onClose={close} aria-labelledby="bulk-pause-title" fullWidth>
      <DialogTitle id="bulk-pause-title">公開設定のリンクを一括停止</DialogTitle>
      <DialogContent dividers>
        <Typography>公開予定・期間終了を含む以下のリンクが対象です。停止後も短縮URLは予約されます。</Typography>
        <Typography role="status">停止済み {jobs.filter(job=>job.result==='done').length} / {jobs.length} 件</Typography>
        {jobs.map(({item,key,result})=><Typography key={key} sx={{my:1,overflowWrap:'anywhere'}}>
          {item.shortUrl}　{labels[result]}
        </Typography>)}
      </DialogContent>
      <DialogActions sx={{flexWrap:'wrap'}}>
        <Button disabled={busy} onClick={close}>{attempted?'一覧を再取得':'キャンセル'}</Button>
        {jobs.some(retryable) && <Button variant="contained" color="error" disabled={busy} onClick={run}>
          {attempted?'未確認・未実行分を再試行':'停止する'}
        </Button>}
      </DialogActions>
    </Dialog>
  </>;
}
