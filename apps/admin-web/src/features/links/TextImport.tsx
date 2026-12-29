import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { Panel } from '../../ui/Panel.tsx';
import { CreatedUrls } from './import/CreatedUrls.tsx';
import { emptyDraft, ImportFields } from './import/ImportFields.tsx';
import { ImportResume } from './import/ImportResume.tsx';
import { ImportRows } from './import/ImportRows.tsx';
import { ImportSelection, type PriorSelection } from './import/ImportSelection.tsx';
import { selectRows, type Matches } from './import/matches.ts';
import type { Row } from './import/model.ts';
import type { ListLinks } from './list/model.ts';
import { markCreateReview } from './quick-create/review.ts';
import { canRetryCreate, parseShortUrl, type CreateLink } from './quick-create/model.ts';

const eligible = (row:Row) => row.state === 'ready' || row.state === 'retry';

export function TextImport({ open, close, creating, createLink, listLinks, generation, writeClipboard, onChange }: {
  open: boolean; close: () => void; creating: boolean; createLink: CreateLink; listLinks?: ListLinks;
  generation: number; writeClipboard?: (text:string) => Promise<void>; onChange: () => void;
}) {
  const [draft, setDraft] = useState(emptyDraft);
  const [rows, setRows] = useState<Row[]>([]);
  const [notice, setNotice] = useState('');
  const [started, setStarted] = useState<{ epoch:number; elapsed:number }|'expired'>();
  const [prior, setPrior] = useState<PriorSelection>();
  const [checkedAt, setCheckedAt] = useState<number | 'pending'>();
  const [current, setCurrent] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const running = useRef(false);
  const stop = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const remaining = rows.filter(eligible).length;
  const retry = rows.some(row => row.state === 'retry');
  const stale = checkedAt !== undefined && checkedAt !== generation && rows.some(row => row.state === 'ready');
  const created = rows.filter(row => row.state === 'created').length;
  const busy = current !== undefined;
  const reviewing = rows.length > 0;

  useEffect(() => () => { stop.current = true; }, []);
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
    if (!busy && !retry) return;
    const prevent = (event:BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload',prevent);
    return () => window.removeEventListener('beforeunload',prevent);
  }, [busy,retry]);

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
  async function submit(queue: Row[], matched = false) {
    if (creating || running.current || started==='expired' || !queue.some(eligible)) return;
    if (stale && !retry) return;
    if (!navigator.onLine) return setNotice('接続を確認してから再試行してください。');
    const firstAttempt = started ?? { epoch:Date.now(), elapsed:performance.now() };
    const next = [...queue];
    stop.current = false;
    running.current = true;
    if (matched) setCheckedAt(generation);
    setStarted(firstAttempt);
    setRows(queue);
    setNotice('');
    let refresh = false;
    try {
      for (const [i,row] of queue.entries()) {
        if (!eligible(row)) continue;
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
          destinationUrl:row.url, idempotencyKey:row.key, ...(row.title && { title:row.title }),
        }).catch(() => ({kind:'unknown'} as const));
        const result = outcome.kind === 'created' && parseShortUrl(outcome.shortUrl);
        if (result && !next.some(other => other.result === result)) {
          refresh = true;
          next[i] = { ...row, state:'created', result };
        } else if (outcome.kind==='rejected' && outcome.reason==='invalid' && row.state==='ready') {
          next[i] = { ...row, state:'invalid', reason:'この内容では登録できませんでした。' };
        } else {
          // A later rejection cannot settle an earlier ambiguous request.
          refresh = true;
          next[i] = { ...row, state:'retry' };
          setRows([...next]);
          setNotice('登録を中断しました。' + row.line + '行目の結果が不明です。' +
            (outcome.kind === 'rejected' ? 'ログイン状態と接続を確認してください。' : ''));
          return;
        }
        markCreateReview(false,'import');
        setRows([...next]);
      }
      setNotice('処理が完了しました。行ごとの結果を確認してください。');
    } finally {
      running.current = false;
      setCurrent(undefined);
      setStopping(false);
      if (refresh) onChange();
    }
  }

  function reset(choices?:PriorSelection) {
    if (retry && !window.confirm('一覧で登録状況を確認しましたか？ 再試行情報を破棄すると、再登録時に重複する場合があります。')) return;
    if (!retry && started !== undefined && remaining &&
        !window.confirm('未送信の'+remaining+'件と入力内容を破棄しますか？ 作成済みのリンクは変更されません。')) return;
    if (started !== undefined) {
      markCreateReview(false,'import');
      setDraft(emptyDraft);
    }
    setStarted(undefined);
    setCheckedAt(undefined);
    setPrior(choices);
    setRows([]);
    setNotice('');
  }

  return <Panel title="インポート" open={open} close={closeOrStop} keepMounted>
    <Stack className="sl-import" ref={content} tabIndex={-1} spacing={reviewing && started===undefined ? 0 : 2}
      sx={{ minWidth:0,overflowWrap:'anywhere',outline:'none',
        ...(reviewing && started===undefined ? { minHeight:0 } : { p:1 }) }}>
      {notice && <Typography role="status">{notice}</Typography>}
      {!reviewing ? <ImportFields draft={draft} change={next => {
        if (next.text !== draft.text || next.format !== draft.format) setPrior(undefined);
        setDraft(next);
      }} review={setRows} />
        : started === undefined ? <ImportSelection rows={rows} open={open} creating={creating} listLinks={listLinks} generation={generation}
          prior={prior} back={reset} submit={submit} denied={() => { close(); onChange(); }} />
        : <>
          <Typography role="status" variant="subtitle1">
            作成済み {created}件・残り {remaining}件・除外 {rows.length-created-remaining}件
          </Typography>
          {!!remaining && started!=='expired' && <Typography variant="body2">
            再読み込みすると再試行情報が失われます。再開は最初の送信から23時間以内です。
          </Typography>}
          {busy ? <Button variant="outlined" disabled={stopping} onClick={closeOrStop}>
            {stopping ? '現在の行を確認して中断します…' : 'この1件の後で中断'}
          </Button> : <>
            {!!remaining && started!=='expired' && creating && <Typography role="status">単体の短縮が終わると再開できます。</Typography>}
            {open && !!remaining && !creating && <ImportResume key={generation} rows={rows} listLinks={listLinks}
              stale={stale} expired={started==='expired'} checking={() => setCheckedAt('pending')} checked={checked}
              denied={() => { close(); onChange(); }}
              resume={() => submit(rows)} />}
            {open && <CreatedUrls rows={rows} writeClipboard={writeClipboard} />}
            <Button onClick={() => reset()}>{retry ? '再試行情報を破棄' : remaining ? '未送信の'+remaining+'件を破棄' : '結果を閉じる'}</Button>
          </>}
          <ImportRows rows={rows} current={current} />
        </>}
    </Stack>
  </Panel>;
}
