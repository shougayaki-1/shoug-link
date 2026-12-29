import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import type { ListLinks } from '../list/model.ts';
import { useLinkScan } from '../list/useLinkScan.ts';
import { matchDestinations, type Matches } from './matches.ts';
import type { Row } from './model.ts';
import { useImportActionsReady } from './useImportActionsReady.ts';

export function ImportResume({ rows, listLinks, stale, expired, checking, checked, denied, resume }: {
  rows: Row[]; listLinks?: ListLinks; stale: boolean; expired: boolean;
  checking: () => void; checked: (matches: Matches) => void; denied: () => void; resume: () => void;
}) {
  const { state, start, cancel } = useLinkScan<Matches>();
  const settled = useImportActionsReady(state);
  const reading = state.phase === 'reading';
  // The first ambiguous write stops the batch. A matching destination alone
  // cannot identify its receipt, even if there is only one matching link.
  const retry = rows.find(row => row.state === 'retry');
  const unsent = rows.filter(row => row.state === 'ready').length;
  const found = retry && state.phase === 'complete' ? state.result.get(retry.key) : undefined;

  function check() {
    if (!listLinks) return;
    // Closing or cancelling a requested check must not restore permission to
    // send unverified rows from an earlier selection.
    checking();
    void start(async (signal, progress) => {
      const matches = await matchDestinations(listLinks, rows, signal, progress);
      signal.throwIfAborted();
      checked(matches);
      return matches;
    }, denied);
  }

  return <>
    {stale && !expired && !reading && <Typography role="status">
      未送信分を照合し直してから登録してください。
    </Typography>}
    {listLinks && (retry || (stale && !expired)) && <>
      {retry && state.phase !== 'complete' && <Typography variant="body2">
        {retry.line}行目は発行済みの可能性があります。今の絞り込みに関係なく照合できます。
      </Typography>}
      {reading && <Typography role="status">登録済みの転送先を確認中… {state.count}件</Typography>}
      {state.phase === 'error' && <Typography role="alert" color="error">{state.message} 照合は完了していません。</Typography>}
      {retry && state.phase === 'complete' && <Typography role="status">
        {retry.line}行目と同じ転送先{found ? 'が' + (found.active + found.paused) + '件あります。' : 'は一覧に見つかりませんでした。'}
        件数だけでは登録の成否を確定できません。
      </Typography>}
      <Button variant="outlined" onClick={reading ? cancel : check}>
        {reading ? '確認を中止' : unsent ? '再確認して未送信の重複を除外' : '一覧で同じ転送先を確認'}
      </Button>
    </>}
    {!expired && <Button variant="contained" disabled={!settled || reading || (stale && !retry)} onClick={resume}>
      {retry ? stale ? '結果不明の1件だけ再試行' : '残りを再試行' : '未送信の' + unsent + '件を登録'}
    </Button>}
  </>;
}
