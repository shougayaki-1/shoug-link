import { useEffect, useRef, useState } from 'react';
import { Panel } from '../../../ui/Panel.tsx';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Typography from '@mui/material/Typography';
import type { UpdateLink } from '@shoug-link/admin-contract/links';
import { displayJapanTime, fromJapanTime, periodKnown } from '../editModel.ts';
import { periodLabels, usePublicationPreviews } from '../PublicationPreview.tsx';
import { readLinkReceipt } from '../link-receipt.ts';
import { webMutation } from '../quick-create/internal.ts';
import { confirmDiscardRetry, retryTime, withinRetryWindow, type RetryTime } from '../retry-window.ts';
import { planChange, type Action } from './bulk-plan.ts';
import { useClassificationChoices } from './useClassificationChoices.ts';
import { linkName, type ListItem } from './model.ts';

type Change = {kind:'edit'; patch:UpdateLink} | {kind:'delete'};
type Job = {item:ListItem; key:string; change:Change|null; result:keyof typeof labels; unconfirmed?:boolean};
const labels = {
  ready:'未実行', done:'完了', conflict:'変更あり・再取得が必要', denied:'認証・権限を確認',
  unknown:'結果未確認', failed:'設定を確認', unchanged:'変更不要', full:'タグ上限のため対象外',
  unavailable:'設定を確認できないため対象外', invalidPeriod:'開始日時以前のため対象外',
  limited:'しばらく待ってから再試行',
};
const classification = {title:'選択したリンクを分類', verb:'分類済み', apply:'分類を適用'};
const expiry = {title:'公開期限を変更', verb:'期限変更済み', apply:'期限を変更する'};
const actions = {
  add:classification, remove:classification, move:classification,
  expiry, clearExpiry:{...expiry, apply:'期限を解除する'},
  trash:{
    title:'選択したリンクをごみ箱に移動', verb:'ごみ箱に移動済み', apply:'ごみ箱に移動する',
    note:'以下のリンクの転送が止まります。短縮URLの予約は残り、ごみ箱から復元できます。',
  },
  pause:{
    title:'公開設定のリンクを一括停止', verb:'停止済み', apply:'停止する',
    note:'公開予定・期間終了を含む以下のリンクが対象です。停止後も短縮URLは予約されます。',
  },
  resume:{
    title:'停止中のリンクを一括再開', verb:'公開設定を再開済み', apply:'再開する',
    note:'公開設定に戻します。開始前・期間終了のリンクは転送しません。公開期間や利用上限などの条件は変わりません。',
  },
};

type Committed = (item: ListItem) => void;
async function submit({item,key,change}:Job, onCommitted: Committed):Promise<Job['result']> {
  if (!change) return 'unavailable';
  try {
    const {sent,response}=await webMutation('/internal/api/links/'+item.id,
      change.kind==='edit'?'PATCH':'DELETE',key,change.kind==='edit'?change.patch:undefined,item.etag);
    if (response.status===401 || response.status===403) return 'denied';
    if (response.status===429) return 'limited';
    if (!sent) return 'unknown';
    if ([404,409,412].includes(response.status)) return 'conflict';
    if (response.status===422) return 'failed';
    onCommitted(await readLinkReceipt(item,response,change));
    return 'done';
  } catch {
    return 'unknown';
  }
}

const selectStyle={display:'block',width:'100%',minHeight:48,font:'inherit',mb:1,mt:0.5,
  borderRadius:2,color:'text.primary',bgcolor:'background.paper'};
const retryable=(job:Job)=>['ready','unknown','denied','limited'].includes(job.result);

function displayEnd(value: string | null | undefined) {
  if (value === undefined) return '未取得';
  return value ? displayJapanTime(value) : '期限なし';
}

function Batch({items,initial,dismiss,onCommitted}:{items:ListItem[];initial:Action;dismiss:(refresh:boolean)=>void;onCommitted:Committed}) {
  const [action,setAction]=useState(initial);
  const [id,setId]=useState('');
  const [end,setEnd]=useState('');
  const [partialEnd,setPartialEnd]=useState(false);
  const [jobs,setJobs]=useState<Job[]>();
  const [phase,setPhase]=useState<'idle'|'running'|'stopping'|'expired'>('idle');
  const busy=phase==='running' || phase==='stopping';
  const running=useRef<{stop:boolean} | null>(null);
  const started=useRef<RetryTime | null>(null);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true; return ()=>{mounted.current=false;};},[]);
  const uncertain=jobs?.some(job => job.unconfirmed);
  useEffect(() => {
    if (!busy && !uncertain) return;
    const prevent = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', prevent);
    return () => window.removeEventListener('beforeunload', prevent);
  }, [busy,uncertain]);
  const classify=action==='add' || action==='remove' || action==='move';
  const period=action==='expiry' || action==='clearExpiry';
  const {choices,failed,retry}=useClassificationChoices(classify);
  const expiresAt=action==='expiry' ? (partialEnd ? undefined : fromJapanTime(end)) : null;
  const invalidEnd=action==='expiry' && (Boolean(end) || partialEnd) && expiresAt===undefined;
  const ready=(!classify || Boolean(choices && id)) && expiresAt!==undefined;
  const planned=ready ? items.map(item=>planChange(item,action,expiresAt ?? id)) : [];
  const count=planned.filter(row=>row.state==='ready').length;
  const preview=period || action==='resume';
  const {states,now}=usePublicationPreviews(preview ? planned.map(row=>
    row.state==='ready' ? {...row.item,...row.patch} : undefined) : []);
  // Count projections before submission and only verified receipts afterwards.
  const summary=states.filter((_,index)=>jobs ? jobs[index]?.result==='done' : planned[index]?.state==='ready');
  const {title,verb,apply}=actions[action];
  const pending=jobs?.filter(retryable);
  const remaining=pending?.length ?? count;
  const stopped=phase==='idle' && pending && remaining>0 && pending.every(job=>job.result==='ready');
  const issue=jobs?.find(job=>job.unconfirmed) ??
    jobs?.find(job=>['denied','limited','conflict','failed'].includes(job.result));
  const outcome=useRef<HTMLDivElement>(null);
  const issueRow=useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!jobs || busy) return;
    // A long preview may still be scrolled to the last item. Move to the
    // affected link when an attempt finishes, never during a stream of writes.
    const target=phase==='expired' ? outcome.current : issueRow.current ?? outcome.current;
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'nearest'});
  },[jobs,busy,phase]);

  async function run() {
    if (running.current || !ready || !remaining || phase==='expired') return;
    const batch=jobs ?? planned.map((row):Job=>{
      let change:Change|null=null;
      if (row.state==='ready') {
        if (action==='trash') change={kind:'delete'};
        else if (row.patch) change={kind:'edit',patch:row.patch};
      }
      return {item:row.item,key:crypto.randomUUID(),change,result:row.state};
    });
    const task={stop:false};
    running.current=task;
    started.current ??= retryTime();
    setPhase('running');
    setJobs(batch);
    let expired=false;
    try {
      for (const job of batch.filter(retryable)) {
        if (!mounted.current || task.stop) break;
        if (!withinRetryWindow(started.current)) {
          expired=true;
          break;
        }
        const result=await submit(job,onCommitted);
        // A later rejection does not settle an earlier ambiguous response.
        const unconfirmed=result==='unknown' || (job.unconfirmed && result!=='done');
        setJobs(previous=>previous?.map(row=>row.key===job.key?{...row,result,unconfirmed}:row));
        if (unconfirmed||result==='denied'||result==='limited') break;
      }
    } finally {
      running.current=null;
      setPhase(expired?'expired':'idle');
    }
  }
  function stop() {
    if (!running.current) return;
    running.current.stop=true;
    setPhase('stopping');
  }
  function close() {
    if (!running.current) dismiss(Boolean(jobs));
  }

  return <Dialog open onClose={() => {
    if (!running.current && (!uncertain || confirmDiscardRetry())) close();
  }} aria-labelledby="bulk-title" fullWidth>
    <DialogTitle id="bulk-title">{title}</DialogTitle>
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
      </> : period ? <>
        <Box component="label">終了日時の扱い
          <Box component="select" value={action} sx={selectStyle} disabled={!!jobs}
            onChange={event => setAction(event.target.value === 'clearExpiry' ? 'clearExpiry' : 'expiry')}>
            <option value="expiry">日時を指定</option>
            <option value="clearExpiry">期限を解除</option>
          </Box>
        </Box>
        {action==='expiry' && <label>終了日時（日本時間）
          <input className="sl-bulk-date" type="datetime-local" value={end} step="60" disabled={!!jobs}
            aria-invalid={invalidEnd} aria-describedby={invalidEnd?'bulk-end-issue':undefined}
            onInput={event=>setPartialEnd(!event.currentTarget.validity.valid)}
            onChange={event=>setEnd(event.target.value)} />
        </label>}
        {invalidEnd && <p id="bulk-end-issue" role="alert">終了日時を分まで入力してください。</p>}
        <Typography variant="body2">開始日時と公開設定は変わりません。期限を延ばす、または解除すると、期間が終了したリンクが再び転送される場合があります。</Typography>
        {expiresAt && Date.parse(expiresAt)<=now && <p role="alert">過去の日時です。公開設定のリンクはすぐに期間終了となり、停止中のリンクは停止のままです。</p>}
      </> : <Typography>{actions[action].note}</Typography>}
      {ready && <div ref={outcome} tabIndex={-1} className="sl-bulk-summary">
        <Typography role="status">{jobs
          ? verb+' '+jobs.filter(job=>job.result==='done').length+' / '+count+' 件'
          : '変更対象 '+count+' / '+items.length+' 件'}</Typography>
        {summary.length>0 && <Typography variant="body2" role="status">
          {jobs?'完了分':'変更後の見込み'}{'　'}
          {(['active','scheduled','expired','paused','invalid','unknown'] as const)
            .filter(state=>summary.includes(state))
            .map(state=>periodLabels[state]+' '+summary.filter(value=>value===state).length+' 件').join('・')}
        </Typography>}
        {phase==='expired' && <p role="alert">再試行できる時間を過ぎました。一覧を再取得して変更結果を確認してください。</p>}
        {phase==='idle' && uncertain && <p role="alert">未確認の変更があります。
          {pending?.some(job=>job.unconfirmed)
            ? '一覧を再取得すると、この画面から同じ操作を再試行できなくなります。'
            : '競合や設定エラーのある行は、一覧を再取得して変更結果を確認してください。'}
        </p>}
        {stopped && <p role="status">中断しました。残りは{remaining}件です。</p>}
      </div>}
      {planned.map(({item,state},index)=><div key={item.id} className="sl-bulk-row" tabIndex={-1}
        ref={issue?.item.id===item.id ? issueRow : undefined}>
        <div className="sl-bulk-line">
          <strong dir="auto">{linkName(item)}</strong>
          <span>{labels[jobs?.[index]?.result ?? state]}</span>
        </div>
        <bdi dir="ltr">{item.shortUrl}</bdi>
        {jobs?.[index]?.unconfirmed && jobs[index]?.result!=='unknown' && <small>最初の変更結果は未確認です。</small>}
        {preview && state==='ready' && (!jobs || jobs[index]?.result==='ready' || jobs[index]?.result==='done') &&
          <small>{jobs?.[index]?.result==='done'?'変更後':'変更後の見込み'}　{periodLabels[states[index] ?? 'unknown']}</small>}
        {preview && !periodKnown(item) && <small>公開期間未確認。再取得してください。</small>}
        {period && <small>終了　{displayEnd(item.expiresAt)}{state==='ready' && ' → '+displayEnd(expiresAt)}</small>}
        {state==='invalidPeriod' && <small>開始　{displayEnd(item.startsAt)}</small>}
        {action==='resume' && periodKnown(item) && (item.startsAt || item.expiresAt) && <small>日本時間　{item.startsAt ? displayEnd(item.startsAt) : '開始指定なし'} 〜 {displayEnd(item.expiresAt)}</small>}
      </div>)}
    </DialogContent>
    <DialogActions sx={{flexWrap:'wrap'}}>
      {busy ? <Button disabled={phase==='stopping' || remaining<=1} onClick={stop}>
        {phase==='stopping'?'中断しています…':remaining>1?'この1件の後で中断':'処理中…'}
      </Button> : <>
        <Button onClick={close}>{jobs?'一覧を再取得':'キャンセル'}</Button>
        {phase!=='expired' && (!jobs || remaining>0) &&
          <Button variant="contained" color={action==='trash' || action==='pause'?'error':'primary'}
            disabled={!count} onClick={run}>
            {!jobs ? apply : stopped ? '残りの'+remaining+'件を実行' : '未確認・未実行分を再試行'}
          </Button>}
      </>}
    </DialogActions>
  </Dialog>;
}

// Keep the submitted page and keys alive even if a history navigation or an
// unrelated creation refreshes the list while a batch is running.
export function BulkActions({ items, dismiss, onCommitted }: {
  items: ListItem[]; dismiss: (refresh: boolean) => void; onCommitted: Committed;
}) {
  const [action, setAction] = useState<Action>();
  const active = items.filter(item => item.status === 'active');
  const paused = items.filter(item => item.status === 'paused');
  if (action) return <Batch initial={action} items={action === 'pause' ? active : action === 'resume' ? paused : items}
    dismiss={dismiss} onCommitted={onCommitted} />;
  return <Panel title="一括操作" close={() => dismiss(false)}>
    <div className="sl-bulk-actions">
      <Button onClick={() => setAction('add')}>選択したリンクを分類（{items.length}件）</Button>
      <Button onClick={() => setAction('expiry')}>公開期限を変更（{items.length}件）</Button>
      {paused.length > 0 && <Button onClick={() => setAction('resume')}>
        停止中のリンクを再開（{paused.length}件）
      </Button>}
      {active.length > 0 && <Button color="error" onClick={() => setAction('pause')}>
        選択した公開設定のリンクを停止（{active.length}件）
      </Button>}
      <Button color="error" onClick={() => setAction('trash')}>選択したリンクをごみ箱に移動（{items.length}件）</Button>
    </div>
  </Panel>;
}
