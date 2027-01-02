import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { ReauthenticateButton } from '../../ui/ReauthenticateButton.tsx';
import { Panel } from '../../ui/Panel.tsx';
import { CreatedUrls } from './import/CreatedUrls.tsx';
import { emptyDraft, ImportFields } from './import/ImportFields.tsx';
import { ImportResume } from './import/ImportResume.tsx';
import { ImportResults } from './import/ImportResults.tsx';
import { ImportSelection, type PriorSelection } from './import/ImportSelection.tsx';
import { selectRows, type Matches } from './import/matches.ts';
import { batchSize, type Row } from './import/model.ts';
import type { ListLinks } from './list/model.ts';
import type { CreationFolder } from './list/LinkList.tsx';
import { useClassificationChoices } from './list/useClassificationChoices.ts';
import { useLinkScan } from './list/useLinkScan.ts';
import { markCreateReview } from './quick-create/review.ts';
import { canRetryCreate, parseShortUrl, type CreateLink } from './quick-create/model.ts';

const eligible = (row:Row) => row.state === 'ready' || row.state === 'retry';

export function TextImport({ open, close, creating, createLink, listLinks, generation, writeClipboard, onChange, folder }: {
  open: boolean; close: () => void; creating: boolean; createLink: CreateLink; listLinks?: ListLinks;
  folder?: CreationFolder;
  generation: number; writeClipboard?: (text:string) => Promise<void>; onChange: () => void;
}) {
  const [draft, setDraft] = useState(emptyDraft);
  // A common assignment is local to this import. Preserve it across every
  // range, dismissal and ambiguous retry; never infer it again from the list.
  const [assignment, setAssignment] = useState<CreationFolder | null>();
  const target = assignment === undefined ? folder : assignment ?? undefined;
  const [choosingFolder, chooseFolder] = useState(false);
  const foldersEnabled = !!listLinks && import.meta.env.VITE_WEB_API_ENABLED === 'true';
  const catalog = useClassificationChoices(open && foldersEnabled && (choosingFolder || !!target), false);
  const folderName = catalog.choices?.folders.find(item=>item.id===target?.id)?.name;
  const validFolder = !target || (foldersEnabled && !!folderName && (!target.name || target.name === folderName));
  const confirmedFolder = target && validFolder ? { ...target, name:folderName } : undefined;
  useEffect(() => { if (open) catalog.invalidate(); }, [open]);
  const [rows, setRows] = useState<Row[]>([]);
  const [done, setDone] = useState<Row[]>([]);
  const [later, setLater] = useState<Row[]>([]);
  const scan = useLinkScan<Matches>();
  const { cancel } = scan;
  const [notice, setNotice] = useState('');
  const [authenticationRequired, setAuthenticationRequired] = useState(false);
  const [started, setStarted] = useState<{ epoch:number; elapsed:number }|'expired'>();
  const [prior, setPrior] = useState<PriorSelection>();
  const [matchedLines, setMatchedLines] = useState(new Set<number>());
  const [checkedAt, setCheckedAt] = useState<number | 'pending'>();
  const [current, setCurrent] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const running = useRef(false);
  const stop = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const remaining = rows.filter(eligible).length;
  const retry = rows.some(row => row.state === 'retry');
  const stale = checkedAt !== undefined && checkedAt !== generation && rows.some(row => row.state === 'ready');
  const results = [...done,...rows];
  const created = results.filter(row => row.state === 'created').length;
  const grouped = !!(done.length || later.length);
  const inProgress = grouped && (done.length > 0 || started !== undefined) &&
    (started === undefined || remaining > 0 || later.length > 0);
  const busy = current !== undefined;
  const reviewing = rows.length > 0;

  useEffect(() => () => { stop.current = true; }, []);
  // A scan may cover several consecutive ranges. Invalidate it on dismissal
  // or a separate change, even while a range's results are on screen.
  useEffect(() => { cancel(); }, [open, creating, generation, listLinks, cancel]);
  useEffect(() => {
    if (scan.state.phase !== 'complete' || !later.length) return;
    // Keep known exclusions even if a recheck is cancelled before a later
    // range is opened. Returning to manual selection must not opt them in.
    const matches = scan.state.result;
    const lines = later.filter(row => matches.has(row.key)).map(row => row.line);
    if (lines.length) setMatchedLines(previous => new Set([...previous,...lines]));
  }, [scan.state,later]);
  useLayoutEffect(() => {
    // A separate edit may settle while the current POST is in flight.
    if (!stale || !running.current) return;
    stop.current = true;
    setStopping(true);
  }, [stale]);
  useLayoutEffect(() => {
    if (!open) return;
    const body = content.current;
    body?.closest('.sl-panel')?.scrollTo(0,0);
    if (reviewing) body?.focus({ preventScroll:true });
  }, [open, reviewing, started, busy]);
  useEffect(() => {
    if (!busy && !retry && !inProgress) return;
    const prevent = (event:BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload',prevent);
    return () => window.removeEventListener('beforeunload',prevent);
  }, [busy,retry,inProgress]);

  function closeOrStop() {
    if (!running.current) return close();
    // A POST may already have committed. Let it settle, but send no later row.
    stop.current = true;
    setStopping(true);
  }
  // Back may navigate to an earlier filter in this document. Treat it like
  // Escape so that leaving the current view cannot silently send later rows.
  useEffect(() => {
    if (!open) return;
    window.addEventListener('popstate', closeOrStop);
    return () => window.removeEventListener('popstate', closeOrStop);
  }, [open, close]);
  function checked(matches: Matches) {
    // Exclude newly registered unsent destinations only. Keep the exact
    // payload, key and status of an ambiguous write until its own receipt.
    const excluded = rows.filter(row => row.state === 'ready' && matches.has(row.key)).length;
    setRows(selectRows(rows, new Set(), matches));
    setCheckedAt(generation);
    setNotice(excluded ? '未送信分から登録済みの' + excluded + '件を除外しました。'
      : rows.some(row => row.state === 'ready') ? '未送信分に登録済みの転送先はありません。' : '');
  }
  function review(input: Row[]) {
    if (assignment === undefined || (!assignment?.name && confirmedFolder)) setAssignment(confirmedFolder ?? target ?? null);
    setRows(input.slice(0,batchSize));
    setLater(input.slice(batchSize));
  }
  function advance() {
    if (running.current || remaining || !later.length || started === undefined) return;
    setDone(results);
    setPrior({ requested:checkedAt !== undefined, skippedLines:matchedLines });
    setStarted(undefined);
    setCheckedAt(undefined);
    setNotice('');
    review(later);
  }
  async function submit(queue: Row[], matched = false) {
    if (creating || running.current || started==='expired' || !queue.length || queue.length > batchSize) return;
    if (stale && !retry) return;
    if (!validFolder && !retry && queue.some(eligible)) {
      setNotice('保存先フォルダを確認できません。入力に戻って選び直してください。');
      return;
    }
    const sending = queue.some(eligible);
    if (!sending && !grouped) return;
    if (sending && !navigator.onLine) return setNotice('接続を確認してから再試行してください。');
    const firstAttempt = started ?? { epoch:Date.now(), elapsed:performance.now() };
    const next = [...queue];
    stop.current = false;
    running.current = true;
    if (matched) setCheckedAt(generation);
    setStarted(firstAttempt);
    setRows(queue);
    setNotice('');
    setAuthenticationRequired(false);
    let refresh = false;
    try {
      for (const [i,row] of queue.entries()) {
        if (!eligible(row)) continue;
        if (!validFolder && row.state === 'ready') {
          setNotice('保存先フォルダを確認できないため未送信の行を停止しました。入力に戻って選び直してください。');
          return;
        }
        if (stale && row.state === 'ready') {
          setNotice('再試行した行を確認しました。未送信の行は再確認してください。');
          return;
        }
        if (stop.current) {
          setNotice('登録を中断しました。未送信の行から再開できます。');
          return;
        }
        if (!canRetryCreate(firstAttempt.epoch,Date.now()) || !canRetryCreate(firstAttempt.elapsed,performance.now())) {
          // Never revive an expired operation if the user adjusts the clock.
          setStarted('expired');
          setNotice('再試行期限を過ぎました。一覧で登録状況を確認してください。');
          return;
        }
        setCurrent(row.key);
        markCreateReview(true,'import');
        const outcome = await createLink({
          destinationUrl:row.url, idempotencyKey:row.key, ...(row.title && { title:row.title }), ...(target && { folderId:target.id }),
        }).catch(() => ({kind:'unknown'} as const));
        const result = outcome.kind === 'created' && parseShortUrl(outcome.shortUrl);
        if (result && !next.some(other => other.result === result) && !done.some(other => other.result === result)) {
          refresh = true;
          next[i] = { ...row, state:'created', result };
        } else if (outcome.kind==='rejected' && outcome.reason==='invalid' && row.state==='ready') {
          next[i] = { ...row, state:'invalid', reason:'この内容では登録できませんでした。' };
        } else {
          // A later rejection cannot settle an earlier ambiguous request.
          refresh = true;
          next[i] = { ...row, state:'retry' };
          setRows([...next]);
          setAuthenticationRequired(outcome.kind === 'rejected' && outcome.reason === 'auth');
          setNotice('登録を中断しました。' + row.line + '行目の結果が不明です。' +
            (outcome.kind === 'rejected' ? 'ログイン状態と接続を確認してください。' : ''));
          return;
        }
        markCreateReview(false,'import');
        setRows([...next]);
      }
      setNotice(!sending ? 'この範囲を除外しました。' : later.length ? 'この範囲の登録が終わりました。'
        : '処理が完了しました。行ごとの結果を確認してください。');
    } finally {
      running.current = false;
      setCurrent(undefined);
      setStopping(false);
      if (refresh) onChange();
    }
  }

  function reset(choices?:PriorSelection) {
    if (inProgress || (started !== undefined && remaining)) {
      const current = started === undefined ? '選択中の範囲'+rows.length+'件' :
        '未送信の'+rows.filter(row => row.state==='ready').length+'件';
      const future = later.length ? '、未確認の範囲'+later.length+'件' : '';
      const warning = retry ? '一覧で登録状況を確認しましたか？ 結果不明の1件の再試行情報を破棄すると、再登録時に重複する場合があります。\n' : '';
      if (!window.confirm(warning+current+future+'と入力内容・結果表示を破棄しますか？ 作成済みのリンクは変更されません。')) return;
    }
    if (started !== undefined || done.length) {
      markCreateReview(false,'import');
      setDraft(emptyDraft);
      setAssignment(undefined);
      chooseFolder(false);
      setMatchedLines(new Set());
    }
    cancel();
    setLater([]);
    setDone([]);
    setStarted(undefined);
    setCheckedAt(undefined);
    setPrior(!done.length && choices ? { ...choices, skippedLines:new Set([...choices.skippedLines,...matchedLines]) } : undefined);
    setRows([]);
    setNotice('');
    setAuthenticationRequired(false);
  }

  return <Panel title="インポート" open={open} close={closeOrStop} keepMounted>
    <Stack className="sl-import" ref={content} tabIndex={-1} spacing={reviewing && started===undefined ? 0 : 2}
      sx={{ minWidth:0,overflowWrap:'anywhere',outline:'none',
        ...(reviewing && started===undefined ? { minHeight:0 } : { p:1 }) }}>
      {notice && <Typography role="status">{notice}</Typography>}
      {authenticationRequired && <ReauthenticateButton />}
      {foldersEnabled && <Typography variant="body2">保存先：{target?.name || folderName || (target ? 'フォルダ確認中' : 'フォルダなし')}</Typography>}
      {reviewing && !validFolder && <Typography role="alert" variant="body2">保存先を確認できません。未送信行は登録できません。</Typography>}
      {foldersEnabled && !reviewing && <>
        <Button size="small" onClick={()=>chooseFolder(value=>!value)}>{choosingFolder?'選択を閉じる':'保存先を変更'}</Button>
        {(choosingFolder || !validFolder) && <label className="sl-select-field">フォルダ
          <select aria-label="インポート先フォルダ" value={target?.id ?? ''} onChange={event=>{
            const id = event.target.value;
            const choice = catalog.choices?.folders.find(item=>item.id===id);
            setAssignment(choice ? {id:choice.id, name:choice.name, revision:catalog.revision} : null);
          }}>
            <option value="">フォルダなし</option>
            {target && !catalog.choices?.folders.some(candidate=>candidate.id===target.id) && <option value={target.id} disabled>確認できないフォルダ</option>}
            {catalog.choices?.folders.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
        {!validFolder && <Typography role="alert" variant="body2">保存先を確認できません。別のフォルダを選ぶか再取得してください。
          {catalog.failed && <Button onClick={catalog.retry}>再試行</Button>}</Typography>}
      </>}
      {!reviewing ? <ImportFields disabled={!validFolder} draft={draft} change={next => {
        if (assignment === undefined && next.text) setAssignment(confirmedFolder ?? target ?? null);
        if (next.text !== draft.text || next.format !== draft.format) {
          setPrior(undefined);
          setMatchedLines(new Set());
        }
        setDraft(next);
      }} review={review} />
        : started === undefined ? <ImportSelection rows={rows} offset={done.length} later={later} scan={scan} creating={creating} listLinks={listLinks}
          prior={prior} back={reset} submit={submit} denied={() => { close(); onChange(); }} />
        : <>
          <Typography role="status" variant="subtitle1">
            作成済み {created}件・残り {remaining}件・除外 {results.length-created-remaining}件
            {!!later.length && '・未確認 '+later.length+'件'}
          </Typography>
          {!!remaining && started!=='expired' && <Typography variant="body2">
            再読み込みすると再試行情報が失われます。再開は最初の送信から23時間以内です。
          </Typography>}
          {busy ? <Button variant="outlined" disabled={stopping} onClick={closeOrStop}>
            {stopping ? '現在の行を確認して中断します…' : 'この1件の後で中断'}
          </Button> : <>
            {!!remaining && started!=='expired' && creating && <Typography role="status">単体の短縮が終わると再開できます。</Typography>}
            {open && !!remaining && !creating && <ImportResume key={generation} rows={rows} listLinks={listLinks}
              stale={stale} expired={started==='expired'} checking={() => { cancel(); setCheckedAt('pending'); }} checked={checked}
              denied={() => { close(); onChange(); }}
              resume={() => submit(rows)} />}
            {!remaining && !!later.length && <Button variant="contained" onClick={advance}>次の{Math.min(later.length,batchSize)}件を確認</Button>}
            {open && <CreatedUrls rows={results} writeClipboard={writeClipboard} />}
            <Button onClick={() => reset()}>{retry ? '再試行情報を破棄' : inProgress ? 'ここで終了'
              : remaining ? '未送信の'+remaining+'件を破棄' : '結果を閉じる'}</Button>
          </>}
          <ImportResults key={busy ? 'running' : 'review'} rows={results} current={current} />
        </>}
    </Stack>
  </Panel>;
}
