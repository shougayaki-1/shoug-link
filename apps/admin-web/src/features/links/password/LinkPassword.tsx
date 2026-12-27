import { useEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { passwordStatus } from '@shoug-link/admin-contract/links';
import { rulesRestricted, webMutation } from '../quick-create/internal.ts';
import type { ListItem } from '../list/model.ts';
import { PasswordField, takePassword } from './PasswordField.tsx';

type Props = { item: ListItem; reload: () => void };
type Intent = { key: string; method: 'PUT' | 'DELETE' };
const stale = '設定または送信内容が変わりました。一覧を再取得して確認してください。';
const denied = 'ログイン状態と操作権限を確認してください。';
const unavailable = '現在、パスワード保護を設定できません。';

export function LinkPassword({ item, reload }: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <Button onClick={() => setOpen(true)} sx={{ minHeight: 48 }}>パスワード</Button>
    {open && <Settings key={item.etag} item={item} reload={reload} close={() => setOpen(false)} />}
  </>;
}

function Settings({ item, reload, close }: Props & { close: () => void }) {
  const path = '/internal/api/links/' + item.id + '/password';
  const [protectedLink, setProtectedLink] = useState<boolean>();
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [remove, setRemove] = useState(false);
  const [uncertain, setUncertain] = useState<Intent>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch(path, {
        method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
        referrerPolicy: 'no-referrer', cache: 'no-store', headers: { 'X-Shoug-Web': '1', Accept: 'application/json' },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      });
      if (controller.signal.aborted) return;
      if ([401, 403].includes(response.status)) return setError(denied);
      if (response.status !== 200 || response.headers.get('Content-Type')?.split(';')[0] !== 'application/json') throw Error();
      const status = passwordStatus.parse(await response.json());
      if (controller.signal.aborted) return;
      if (status.linkId !== item.id || status.revision !== item.revision || response.headers.get('ETag') !== item.etag) {
        return setError(stale);
      }
      setProtectedLink(status.passwordProtected);
    }
    load().catch(() => { if (!controller.signal.aborted) setError(unavailable); });
    return () => controller.abort();
  }, [item.id, item.etag, item.revision, path]);

  async function save() {
    if (sending.current || protectedLink === undefined || error || (remove && !protectedLink)) return;
    const intent: Intent = uncertain ?? { method: remove ? 'DELETE' : 'PUT', key: crypto.randomUUID() };
    const password = intent.method === 'PUT' ? takePassword(input.current) : null;
    if (password === null && intent.method === 'PUT') return setInvalid(true);
    sending.current = true;
    setBusy(true);
    try {
      const { sent, response } = await webMutation(path, intent.method, intent.key,
        password === null ? undefined : { password }, item.etag);
      if (!sent || [401, 403].includes(response.status)) {
        if (uncertain) throw Error();
        return setError(denied);
      }
      if (!uncertain && await rulesRestricted(response)) return setError('転送条件があるリンクにはパスワード保護を設定できません。');
      if ([404, 409, 412].includes(response.status)) return setError(stale);
      if (response.status === 422 && !remove) {
        setInvalid(true);
        requestAnimationFrame(() => input.current?.focus());
        return;
      }
      if (response.status !== 200 || response.headers.get('Content-Type')?.split(';')[0] !== 'application/json') throw Error();
      const result = passwordStatus.parse(await response.json());
      if (result.linkId !== item.id || result.revision !== item.revision + 1 ||
        response.headers.get('ETag') !== `"sl-${item.id}-v${result.revision}"` ||
        result.passwordProtected !== (intent.method === 'PUT')) throw Error();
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
    if (error || uncertain) reload();
  }

  return <Dialog open onClose={exit} fullWidth maxWidth="xs" aria-labelledby="password-title"
    sx={{ '& .MuiDialog-paper': { m: 1.5, width: 'calc(100% - 24px)' }, '& button': { minHeight: 48 } }}>
    <DialogTitle id="password-title">パスワード保護</DialogTitle>
    <form noValidate onSubmit={event => { event.preventDefault(); void save(); }}>
      <DialogContent dividers>
        <Stack spacing={2} sx={{ overflowWrap: 'anywhere' }}>
          <Typography dir="ltr" variant="body2">{item.shortUrl}</Typography>
          {error ? <Alert severity="error">{error}</Alert> : protectedLink === undefined
            ? <Typography role="status">保護状態を確認中…</Typography> : <>
            <Typography variant="h6" component="p">{protectedLink ? '設定済み' : '未設定'}</Typography>
            <Typography variant="body2">
              主URLとすべての別名に適用されます。転送先への直接アクセスは保護できません。履歴の復元ではパスワードは変わりません。
            </Typography>
            {uncertain && <Alert severity="warning">変更結果を確認できません。{!remove && '同じパスワードを再入力してください。'}</Alert>}
            {remove ? <Alert severity="warning">
              保護を解除すると、パスワードを知らない人も、利用上限などの条件を満たせばリンクを開けます。
            </Alert> : <PasswordField input={input} invalid={invalid} clearError={() => setInvalid(false)} disabled={busy} />}
          </>}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }} disableSpacing>
        <Button disabled={busy} onClick={exit}>{error || uncertain ? '一覧を再取得' : '閉じる'}</Button>
        {!error && protectedLink !== undefined && <>
          {protectedLink && !uncertain && <Button color={remove ? 'primary' : 'error'} disabled={busy}
            onClick={() => { setInvalid(false); setRemove(!remove); }}>{remove ? '戻る' : '保護を解除'}</Button>}
          <Button type="submit" variant="contained" color={remove ? 'error' : 'primary'} disabled={busy}>
            {uncertain ? '同じ操作を再試行' : remove ? '保護を解除する' : protectedLink ? 'パスワードを変更' : 'パスワードを設定'}
          </Button>
        </>}
      </DialogActions>
    </form>
  </Dialog>;
}
