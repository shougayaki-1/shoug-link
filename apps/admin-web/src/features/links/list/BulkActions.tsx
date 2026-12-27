import { useEffect, useRef, useState } from 'react';
import { Panel } from '../../../ui/Panel.tsx';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import { detailedLink, type UpdateLink } from '@shoug-link/admin-contract/links';
import { webMutation } from '../quick-create/internal.ts';
import { planChange, type Action } from './bulk-plan.ts';
import { useClassificationChoices } from './useClassificationChoices.ts';
import type { ListItem } from './model.ts';

type Job = {item:ListItem; key:string; patch:UpdateLink|undefined; result:keyof typeof labels};
const labels = {
  ready:'未実行', done:'完了', conflict:'変更あり・再取得が必要', denied:'認証・権限を確認',
  unknown:'結果未確認', failed:'設定を確認', unchanged:'変更不要', full:'タグ上限のため対象外',
  unavailable:'分類を確認できないため対象外',
};

async function submit({item,key,patch}:Job):Promise<Job['result']> {
  try {
    const {sent,response}=await webMutation('/internal/api/links/'+item.id,patch?'PATCH':'DELETE',key,patch,item.etag);
    if (response.status===401 || response.status===403) return 'denied';
    if (!sent) return 'unknown';
    if ([404,409,412].includes(response.status)) return 'conflict';
    if (response.status===422) return 'failed';
    if (response.status!==200) return 'unknown';
    const saved=detailedLink.parse(await response.json());
    if (saved.id!==item.id || saved.revision!==item.revision+1 ||
        saved.status!==(patch ? patch.status ?? item.status : 'deleted')) return 'unknown';
    if (patch?.folderId!==undefined && saved.folderId!==patch.folderId) return 'unknown';
    if (patch?.tagIds && (saved.tagIds?.length!==patch.tagIds.length ||
        !patch.tagIds.every(id=>saved.tagIds?.includes(id)))) return 'unknown';
    return 'done';
  } catch {
    return 'unknown';
  }
}

const selectStyle={display:'block',width:'100%',minHeight:48,font:'inherit',mb:1,mt:0.5,
  borderRadius:2,color:'text.primary',bgcolor:'background.paper'};
const retryable=(job:Job)=>job.result==='ready'||job.result==='unknown'||job.result==='denied';

function Batch({items,initial,dismiss}:{items:ListItem[];initial:Action;dismiss:(refresh:boolean)=>void}) {
  const [action,setAction]=useState(initial);
  const [id,setId]=useState('');
  const [jobs,setJobs]=useState<Job[]>();
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true; return ()=>{mounted.current=false;};},[]);
  useEffect(() => {
    if (!busy) return;
    const prevent = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [busy]);
  const classify=action!=='pause' && action!=='trash';
  const {choices,failed,retry}=useClassificationChoices(classify);
  const ready=!classify || Boolean(choices && id);
  const planned=ready ? items.map(item=>planChange(item,action,id)) : [];
  const count=planned.filter(row=>row.state==='ready').length;
  const verb=action==='pause'?'停止済み':action==='trash'?'ごみ箱に移動済み':'分類済み';

  async function run() {
    if (running.current || !ready || !count) return;
    running.current=true;
    setBusy(true);
    const batch=jobs ?? planned.map((row):Job=>({
      item:row.item,key:crypto.randomUUID(),patch:row.state==='ready'?row.patch:undefined,result:row.state,
    }));
    setJobs(batch);
    try {
      for (const job of batch.filter(retryable)) {
        if (!mounted.current) break;
        const result=await submit(job);
        setJobs(previous=>previous?.map(row=>row.key===job.key?{...row,result}:row));
        if (result==='denied'||result==='unknown') break;
      }
    } finally {
      running.current=false;
      setBusy(false);
    }
  }
  function close() {
    if (!running.current) dismiss(Boolean(jobs));
  }

  return <Dialog open onClose={close} aria-labelledby="bulk-title" fullWidth>
    <DialogTitle id="bulk-title">{classify?'選択したリンクを分類':action==='trash'
      ?'選択したリンクをごみ箱に移動':'公開設定のリンクを一括停止'}</DialogTitle>
    <DialogContent dividers>
      {classify ? <>
        <Box component="label">操作
          <Box component="select" value={action} sx={selectStyle} disabled={Boolean(jobs)}
            onChange={event=>{setAction(event.target.value as Action);setId('');}}>
            <option value="add">タグを追加</option>
            <option value="remove">タグを外す</option>
            <option value="move">フォルダを移動</option>
          </Box>
        </Box>
        {failed && <Box role="alert">分類を取得できませんでした。<Button onClick={retry}>再試行</Button></Box>}
        {!failed && !choices && <Typography role="status">分類を読み込み中…</Typography>}
        {choices && <Box component="label">{action==='move'?'移動先':'対象タグ'}
          <Box component="select" value={id} sx={selectStyle} disabled={Boolean(jobs)}
            onChange={event=>setId(event.target.value)}>
            <option value="">選択してください</option>
            {action==='move' && <option value="none">フォルダなし</option>}
            {(action==='move'?choices.folders:choices.tags).map(option=>
              <option key={option.id} value={option.id}>{option.name}</option>)}
          </Box>
        </Box>}
        {action!=='move' && choices && !choices.tags.length &&
          <Typography>一覧の「フォルダ・タグ」からタグを作成できます。</Typography>}
      </> : <Typography>{action==='trash'
        ?'以下のリンクの転送が止まります。短縮URLの予約は残り、ごみ箱から復元できます。'
        :'公開予定・期間終了を含む以下のリンクが対象です。停止後も短縮URLは予約されます。'}</Typography>}
      {ready && <Typography role="status">{jobs
        ? verb+' '+jobs.filter(job=>job.result==='done').length+' / '+count+' 件'
        : '変更対象 '+count+' / '+items.length+' 件'}</Typography>}
      {planned.map(({item,state},index)=><Typography key={item.id} sx={{my:1,overflowWrap:'anywhere'}}>
        {item.shortUrl}　{labels[jobs?.[index]?.result ?? state]}
      </Typography>)}
    </DialogContent>
    <DialogActions sx={{flexWrap:'wrap'}}>
      <Button disabled={busy} onClick={close}>{jobs?'一覧を再取得':'キャンセル'}</Button>
      {(!jobs || jobs.some(retryable)) && <Button variant="contained" color={classify?'primary':'error'}
        disabled={busy||!count} onClick={run}>
        {jobs?'未確認・未実行分を再試行':classify?'分類を適用':action==='trash'?'ごみ箱に移動する':'停止する'}
      </Button>}
    </DialogActions>
  </Dialog>;
}

// Keep the submitted page and keys alive even if a history navigation or an
// unrelated creation refreshes the list while a batch is running.
export function BulkActions({ items, dismiss }: {
  items: ListItem[]; dismiss: (refresh: boolean) => void;
}) {
  const [action, setAction] = useState<Action>();
  const active = items.filter(item => item.status === 'active');
  if (action) return <Batch initial={action} items={action === 'pause' ? active : items} dismiss={dismiss} />;
  return <Panel title="一括操作" close={() => dismiss(false)}>
    <div className="sl-bulk-actions">
      <Button onClick={() => setAction('add')}>選択したリンクを分類（{items.length}件）</Button>
      {active.length > 0 && <Button color="error" onClick={() => setAction('pause')}>
        選択した公開設定のリンクを停止（{active.length}件）
      </Button>}
      <Button color="error" onClick={() => setAction('trash')}>選択したリンクをごみ箱に移動（{items.length}件）</Button>
    </div>
  </Panel>;
}
