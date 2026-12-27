import { markCreateReview } from './review.ts';
import { PasswordField, takePassword } from '../password/PasswordField.tsx';
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { ShortUrlQr } from '../qr/ShortUrlQr.tsx';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Paper from '@mui/material/Paper';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { canRetryCreate, createErrors, parseDestination, parseShortUrl, requestIntent, type CreateInput, type CreateLink } from './model.ts';

const MAX_PENDING_ATTEMPTS = 20;
type PendingAttempt = Readonly<{ input: CreateInput; firstAttemptAt: number }> | 'expired';

type Props = {
  createLink?: CreateLink;
  writeClipboard?: (text: string) => Promise<void>;
};

type State =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'error'; text: string }
  | { kind: 'unknown' }
  | { kind: 'success'; shortUrl: string };

function copyToBrowserClipboard(text: string): Promise<void> {
  if (!navigator.clipboard) return Promise.reject(new Error('Clipboard unavailable'));
  return navigator.clipboard.writeText(text);
}

function subscribeToNetwork(update: () => void) {
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
}

export function QuickCreate({ createLink, writeClipboard = copyToBrowserClipboard }: Props) {
  const online = useSyncExternalStore(subscribeToNetwork, () => navigator.onLine);
  const [value, setValue] = useState('');
  const [protect, setProtect] = useState(false);
  const [invalidPassword, setInvalidPassword] = useState(false);
  const passwordInput = useRef<HTMLInputElement>(null);
  const [oneUse, setOneUse] = useState(false);
  const [fieldError, setFieldError] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const pending = useRef(new Map<string, PendingAttempt>());
  const submitting = useRef(false);
  const copying = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const output = useRef<HTMLInputElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);

  const parsedDestination = parseDestination(value);
  const intentKey = JSON.stringify([parsedDestination, oneUse, protect]);
  const attempt = pending.current.get(intentKey);
  const expired = attempt === 'expired';

  useEffect(() => {
    if (state.kind === 'success') copyButton.current?.focus();
  }, [state.kind]);

  function startAnother() {
    if (copying.current) return;
    setCopyState('idle');
    setValue('');
    setOneUse(false);
    setProtect(false);
    setInvalidPassword(false);
    setFieldError('');
    setState({ kind: 'idle' });
    // Focus after the newly rendered input exists.
    requestAnimationFrame(() => input.current?.focus());
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!createLink || !navigator.onLine || submitting.current || state.kind === 'success') return;
    const destinationUrl = parsedDestination;
    if (!destinationUrl) {
      setFieldError(value.trim().length > 4096 ? 'リンク先URLは4096文字以内で入力してください。'
        : 'http:// または https:// から始まるリンク先URLを入力してください。');
      input.current?.focus();
      return;
    }

    const prior = pending.current.get(intentKey) ?? null;
    if (prior === 'expired') return;
    const now = Date.now();
    if (prior && !canRetryCreate(prior.firstAttemptAt, now)) {
      // Keep this intent blocked even if the user edits the URL and comes back.
      pending.current.set(intentKey, 'expired');
      setInvalidPassword(false);
      setState({ kind: 'idle' });
      return;
    }
    if (!prior && pending.current.size >= MAX_PENDING_ATTEMPTS) {
      setState({ kind: 'error', text: '未確認の操作が20件あります。リンク一覧で登録状況を確認してから、画面を開き直してください。' });
      return;
    }

    const password = protect ? takePassword(passwordInput.current) : null;
    if (protect && password === null) return setInvalidPassword(true);
    submitting.current = true;
    setFieldError('');
    setState({ kind: 'submitting' });
    try {
      const intent = requestIntent(destinationUrl, prior?.input ?? null, () => crypto.randomUUID(), oneUse);
      if (!prior) pending.current.set(intentKey, { input: intent, firstAttemptAt: now });
      markCreateReview(true);
      const result = await createLink(password === null ? { ...intent } : { ...intent, password });
      if (result.kind === 'created') {
        const shortUrl = parseShortUrl(result.shortUrl);
        if (shortUrl) {
          pending.current.delete(intentKey);
          setState({ kind: 'success', shortUrl });
          return;
        }
      } else if (result.kind === 'rejected') {
        // A rejection of this retry does not settle its earlier ambiguous call.
        if (!prior) pending.current.delete(intentKey);
        setState({ kind: 'error', text: createErrors[result.reason] });
        return;
      }
      setState({ kind: 'unknown' });
    } catch {
      setState({ kind: 'unknown' });
    } finally {
      if (pending.current.size === 0) markCreateReview(false);
      submitting.current = false;
    }
  }

  async function copy() {
    if (state.kind !== 'success' || copying.current) return;
    copying.current = true;
    setCopyState('copying');
    try {
      await writeClipboard(state.shortUrl);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
      output.current?.focus();
      output.current?.select();
    } finally {
      copying.current = false;
    }
  }

  return (
    <Paper component="section" aria-labelledby="quick-create-title" elevation={0}
      sx={{ p: { xs: 2.5, sm: 4 }, border: 1, borderColor: 'divider', borderRadius: 5 }}>
      <Typography id="quick-create-title" component="h1" variant="h4" sx={{ mb: 1 }}>
        リンクを短縮
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 3 }}>
        リンク先を貼り付けて、共有しやすい短縮URLを作ります。
      </Typography>
      {!createLink && (
        <Alert severity="info" sx={{ mb: 2 }}>
          管理APIは未接続です。この画面では実際の短縮URLを発行できません。
        </Alert>
      )}
      {state.kind !== 'success' ? (
        <Stack component="form" onSubmit={submit} noValidate spacing={2}
          aria-busy={state.kind === 'submitting'} aria-label="短縮リンクの作成">
          <TextField id="quick-destination" label="リンク先URL" type="url" fullWidth
            placeholder="https://example.test/article" value={value} required inputRef={input}
            disabled={!createLink} error={Boolean(fieldError)}
            helperText={fieldError || '短縮名は自動で選ばれます。'}
            onChange={event => {
              setValue(event.target.value);
              setFieldError('');
              if (state.kind === 'error' || state.kind === 'unknown') setState({ kind: 'idle' });
            }}
            slotProps={{ input: { readOnly: state.kind === 'submitting' }, htmlInput: {
              autoCapitalize: 'none', spellCheck: false, autoComplete: 'off', inputMode: 'url',
            } }} />
          {import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_STRICT_LIMITS_ENABLED === 'true' &&
            <FormControlLabel label="1回限定で作成（転送前に確認画面を表示）"
              control={<Checkbox checked={oneUse} disabled={!createLink || state.kind === 'submitting'}
                onChange={event => { setOneUse(event.target.checked); setState({ kind: 'idle' }); }} />} />}
          {import.meta.env.VITE_WEB_API_ENABLED === 'true' && import.meta.env.VITE_PASSWORD_PROTECTION_ENABLED === 'true' &&
            <FormControlLabel label="パスワードで保護して作成"
              control={<Checkbox checked={protect} disabled={!createLink || state.kind === 'submitting'}
                onChange={event => { setProtect(event.target.checked); setInvalidPassword(false); setState({ kind: 'idle' }); }} />} />}
          {protect && !expired && <>
            <PasswordField input={passwordInput} invalid={invalidPassword} clearError={() => setInvalidPassword(false)}
              disabled={!createLink || state.kind === 'submitting'} />
            <Typography variant="body2">短縮URLのみを保護します。転送先への直接アクセスは保護できません。</Typography>
            {attempt && state.kind !== 'submitting' &&
              <Typography role="status">前回と同じパスワードを再入力して再試行してください。</Typography>}
          </>}
          {expired && <Alert severity="warning">
            再試行期限を過ぎました。重複発行を防ぐため、再送していません。リンク一覧でリンク先URLを検索し、登録状況を確認してください。
          </Alert>}
          {(state.kind === 'unknown' || state.kind === 'error') && (
            <Alert severity="error">{state.kind === 'unknown' ? createErrors.unknown : state.text}</Alert>
          )}
          {createLink && !online && !expired && (
            <Alert severity="warning" role="status">
              オフラインです。接続が戻ったら、作成ボタンを押してください。自動送信はしません。
            </Alert>
          )}
          <Button type="submit" variant="contained" disabled={!createLink || !online || expired || state.kind === 'submitting'}
            sx={{ alignSelf: { xs: 'stretch', sm: 'start' } }}>
            {state.kind === 'submitting' ? '作成中…' : expired ? '再試行期限切れ' : attempt
              ? '同じ操作を再試行' : '短縮する'}
          </Button>
        </Stack>
      ) : (
        <Stack spacing={2} aria-label="短縮リンクの結果">
          <Typography role="status" sx={{ fontWeight: 650 }}>短縮URLを作成しました{oneUse && '（1回限定）'}{protect && '（パスワード保護）'}</Typography>
          <TextField id="shortened-url" label="短縮URL" value={state.shortUrl} fullWidth inputRef={output}
            onFocus={event => event.target.select()}
            slotProps={{
              input: { readOnly: true },
              htmlInput: { autoComplete: 'off', style: { fontFamily: 'monospace', fontSize: '1rem' } },
            }} />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            <Button ref={copyButton} variant="contained" onClick={copy} disabled={copyState === 'copying'}>
              URLをコピー
            </Button>
            <Button onClick={startAnother} disabled={copyState === 'copying'}>別のリンクを作る</Button>
          </Stack>
          <Box aria-live="polite">
            {copyState === 'copied' && <Typography>コピーしました。</Typography>}
            {copyState === 'failed' && <Alert severity="warning">
              自動でコピーできませんでした。選択したURLを手動でコピーしてください。
            </Alert>}
          </Box>
          <ShortUrlQr shortUrl={state.shortUrl} />
        </Stack>
      )}
    </Paper>
  );
}
