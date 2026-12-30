import { useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { usageView, usageReceipt, setUsageInput, type UsageView,
  type ResetUsageInput, type SetUsageInput } from '@shoug-link/admin-contract/links';
import { rulesRestricted, webMutation } from '../quick-create/internal.ts';
import type { ListItem } from '../list/model.ts';
import { currentCountPresentation, proposedCountPresentation } from './usagePresentation.ts';

type Props = { item: ListItem; reload: () => void };
type Action = 'put' | 'delete' | 'reset';
type Intent = { key: string } & (
  { action: 'put'; body: SetUsageInput } | { action: 'reset'; body: ResetUsageInput } | { action: 'delete' }
);
const label = { put: '上限を保存', delete: '上限を解除', reset: '使用回数をリセット' };
const stale = '設定または使用回数が変わりました。一覧を再取得して確認してください。';
const denied = 'ログイン状態と操作権限を確認してください。';

export function UsageLimits({ item, reload, close }: Props & { close: () => void }) {
  const [state, setState] = useState<UsageView>();
  const [maximum, setMaximum] = useState('');
  const [confirmation, setConfirmation] = useState(false);
  const [review, setReview] = useState<Action>();
  const [error, setError] = useState('');
  const [uncertain, setUncertain] = useState<Intent>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const path = '/internal/api/links/' + item.id + '/usage-limit';

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch(path, {
        method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
        referrerPolicy: 'no-referrer', cache: 'no-store', headers: { 'X-Shoug-Web': '1', Accept: 'application/json' },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      if (controller.signal.aborted) return;
      if (response.status === 401 || response.status === 403) return setError(denied);
      if (response.status === 503) return setError('現在、利用上限を設定できません。');
      if (response.status !== 200 || response.headers.get('Content-Type')?.split(';')[0] !== 'application/json') throw Error();
      const result = usageView.parse(await response.json());
      if (controller.signal.aborted) return;
      if (result.linkId !== item.id || result.revision !== item.revision || response.headers.get('ETag') !== item.etag) {
        return setError(stale);
      }
      setState(result);
      setMaximum(result.usageLimit?.maxCount.toString() ?? '');
      setConfirmation(result.usageLimit?.requiresConfirmation ?? false);
    }
    load().catch(() => {
      if (!controller.signal.aborted) setError('利用上限の情報を取得できませんでした。');
    });
    return () => controller.abort();
  }, [item.etag, item.revision, item.id, path]);

  const maxCount = Number(maximum);
  const requiresConfirmation = maxCount === 1 || confirmation;
  const valid = /^[1-9][0-9]{0,15}$/.test(maximum) && setUsageInput.safeParse({ maxCount, requiresConfirmation }).success;
  const unchanged = maxCount === state?.usageLimit?.maxCount && requiresConfirmation === state?.usageLimit?.requiresConfirmation;
  const exhausts = !!state && maxCount <= state.usedCount;
  const current = state?.usageLimit;
  const used = state?.usedCount ?? 0;
  const observed = state ? currentCountPresentation(state.usedCount, state.usageLimit) : null;
  const proposal = state && valid && !unchanged ? proposedCountPresentation(used, maxCount) : null;

  function request(action: Action) {
    if (!state || busy || error || uncertain) return;
    if (action === 'put' && (!valid || unchanged)) return;
    if ((action !== 'put' || exhausts) && review !== action) return setReview(action);
    const key = crypto.randomUUID();
    if (action === 'put') return void send({ key, action,
      body: { maxCount, requiresConfirmation, ...(exhausts && { confirmExhausted: true }) } });
    if (action === 'reset') return void send({ key, action, body: { expectedUsedCount: used, confirmReset: true } });
    void send({ key, action });
  }

  async function send(intent: Intent) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    const { action, key } = intent;
    try {
      const { sent, response } = await webMutation(path + (action === 'reset' ? '/reset' : ''),
        action === 'put' ? 'PUT' : action === 'delete' ? 'DELETE' : 'POST',
        key, 'body' in intent ? intent.body : undefined, item.etag);
      if (!sent || response.status === 401 || response.status === 403) {
        if (uncertain) throw Error();
        return setError(denied);
      }
      if (!uncertain && await rulesRestricted(response)) return setError('転送条件があるリンクには利用上限を設定できません。');
      if ([404, 409, 412].includes(response.status)) return setError(stale);
      if (response.status === 422) return setError('設定を適用できません。上限と確認方法を確認してください。');
      if (response.status !== 200 || response.headers.get('Content-Type')?.split(';')[0] !== 'application/json') throw Error();
      const saved = usageReceipt.parse(await response.json());
      if (saved.linkId !== item.id || saved.revision !== item.revision + 1 ||
          response.headers.get('ETag') !== `"sl-${item.id}-v${saved.revision}"` ||
          (action === 'delete') !== (saved.usageLimit === null) ||
          (action === 'put' && (saved.usageLimit?.maxCount !== intent.body.maxCount ||
            saved.usageLimit?.requiresConfirmation !== intent.body.requiresConfirmation)) ||
          (action === 'reset' && JSON.stringify(saved.usageLimit) !== JSON.stringify(current))) throw Error();
      close();
      reload();
    } catch {
      setUncertain(intent);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function exit() {
    if (sending.current) return;
    close();
    if (uncertain || error) reload();
  }

  const locked = busy || !!review || !!uncertain || !!error;
  return <Dialog open onClose={exit} fullWidth maxWidth="xs" aria-labelledby="limit-heading"
    sx={{ '& .MuiDialog-paper': { m: 1.5, width: 'calc(100% - 24px)' }, '& button': { minHeight: 48 } }}>
    <DialogTitle id="limit-heading">利用上限</DialogTitle>
    <DialogContent dividers>
      <Stack spacing={2} sx={{ overflowWrap: 'anywhere' }}>
        <Typography dir="ltr" variant="body2">{item.shortUrl}</Typography>
        {!state && !error && <Typography role="status">使用回数を確認中…</Typography>}
        {state && <>
          <Typography variant="h6" component="p">
            {current ? `使用済み ${used} 回 ／ 上限 ${current.maxCount} 回` : `無制限（過去の使用 ${used} 回）`}
          </Typography>
          {observed && observed.remaining !== null && !error && !uncertain && (
            <Stack spacing={0.5}>
              <Typography>残り {observed.remaining} 回</Typography>
              <Typography variant="body2">設定済みの確認画面：{observed.confirmation}</Typography>
            </Stack>
          )}
          <Typography variant="body2" color="text.secondary">
            取得時点の回数です。主URLとすべての別名で回数を共有するため、表示が変わる場合があります。
            上限の解除後に再設定しても、過去の使用回数は引き継がれます。履歴の復元でも上限と回数は変わりません。
          </Typography>
          {current && used >= current.maxCount && <Alert severity="warning">上限に達しているため転送できません。</Alert>}
          <TextField label="上限回数" value={maximum} disabled={locked} required
            onChange={event => setMaximum(event.target.value)} error={!!maximum && !valid}
            helperText="累計の上限を指定します（1以上の整数）。残り回数の入力ではありません。"
            slotProps={{ htmlInput: { inputMode: 'numeric' } }} />
          <FormControlLabel control={<Checkbox checked={requiresConfirmation} disabled={locked || maxCount === 1}
            onChange={event => setConfirmation(event.target.checked)} />} label="転送前に確認画面を表示" />
          {maxCount === 1 && <Typography variant="body2" color="text.secondary">1回限定では確認画面が必須です。</Typography>}
          {proposal && !error && !uncertain && (
            <Typography variant="body2" role="status">{proposal.text}。使用回数は保存してもリセットされません。</Typography>
          )}
          {!review && !error && !uncertain && <>
            <Button variant="contained" disabled={busy || !valid || unchanged} onClick={() => request('put')}>{label.put}</Button>
            {current && <>
              <Button variant="outlined" disabled={busy} onClick={() => request('delete')}>{label.delete}</Button>
              <Button color="error" disabled={busy || used === 0} onClick={() => request('reset')}>{label.reset}</Button>
            </>}
          </>}
          {review && !error && !uncertain && <>
            <Alert severity="warning">{review === 'put' ? `すでに${used}回使われています。上限を${maxCount}回にすると、すぐに転送が停止します。`
              : review === 'reset' ? `使用済みの${used}回を0回に戻し、上限まで再び使えるようにします。`
              : '回数制限と確認画面を解除します。解除中は転送回数を数えません。'}</Alert>
            <Button color="error" variant="contained" disabled={busy} onClick={() => request(review)}>{label[review]}する</Button>
            <Button disabled={busy} onClick={() => setReview(undefined)}>戻る</Button>
          </>}
        </>}
        {error ? <Alert severity="error">{error}</Alert> : uncertain && <>
          <Alert severity="warning">変更結果を確認できません。同じ操作を再試行するか、一覧を再取得してください。</Alert>
          <Button variant="contained" disabled={busy} onClick={() => void send(uncertain)}>同じ操作を再試行</Button>
        </>}
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button disabled={busy} onClick={exit}>{uncertain || error ? '一覧を再取得' : '閉じる'}</Button>
    </DialogActions>
  </Dialog>;
}
