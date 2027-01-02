import type { CreationFolder } from '../list/LinkList.tsx';
import { markCreateReview } from './review.ts';
import { PasswordField, takePassword } from '../password/PasswordField.tsx';
import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent, type RefObject } from 'react';
import { defaults, CreateOptions, sameClassification, type Options, type UnavailableSetting } from './CreateOptions.tsx';
import { ClassificationRevision, useClassificationChoices } from '../list/useClassificationChoices.ts';
import { ResumeCreation, type CreationDraft } from './ResumeCreation.tsx';
import { CreatedDetailButton } from './CreatedDetailButton.tsx';
import type { OpenCreated } from './created-detail.ts';
import type { CreatedPublication } from './useCreatedPublication.ts';
import { PublicationNotice, usePublicationWarning } from '../list/PublicationStatus.tsx';
import { ReauthenticateButton } from '../../../ui/ReauthenticateButton.tsx';
import { Icon, IconButton } from '../../../ui/Icon.tsx';
import { LinkQrDialog } from '../qr/ShortUrlQr.tsx';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import { retryTime, withinRetryWindow, type RetryTime } from '../retry-window.ts';
import { useResultCopy } from '../useResultCopy.ts';
import { createdReceipt, createErrors, createIntentKey, parseDestination, requestIntent,
  type CreatedLink, type CreateInput, type CreateLink } from './model.ts';

const MAX_PENDING_ATTEMPTS = 20;
type PendingAttempt = Readonly<{ input: CreateInput; firstAttemptAt: RetryTime; draft: CreationDraft }> | 'expired';

function draftKey(draft: CreationDraft) {
  return createIntentKey(parseDestination(draft.value), draft.options, draft.options.protect);
}

type Props = {
  onCreated: () => void;
  onUnconfirmed: () => void;
  canRead: boolean;
  openCreated?: OpenCreated;
  publication?: CreatedPublication;
  folder?: CreationFolder;
  destination: RefObject<HTMLInputElement | null>;
  createLink?: CreateLink;
  writeClipboard?: (text: string) => Promise<void>;
};

type State =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'error'; text: string }
  | { kind: 'unknown' }
  | { kind: 'success'; receipt: CreatedLink; summary: string; sentTitle?: string };

function SubmittedName({ title }: { title:string }) {
  const chars = [...title];
  if (chars.length <= 32) return <div className="sl-sent-title">送信した名前　<bdi>{title}</bdi></div>;
  return <details className="sl-sent-title">
    <summary>送信した名前　<bdi>{chars.slice(0,8).join('')}…{chars.slice(-6).join('')}</bdi></summary>
    <bdi tabIndex={0}>{title}</bdi>
  </details>;
}

function subscribeToNetwork(update: () => void) {
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
}

export function QuickCreate({ destination: input, createLink, onCreated, onUnconfirmed, openCreated, canRead, publication, folder, writeClipboard }: Props) {
  const online = useSyncExternalStore(subscribeToNetwork, () => navigator.onLine);
  const [value, setValue] = useState('');
  const [selectedOptions, setOptions] = useState<Options>();
  // An empty form follows its current folder. Once editing starts, the
  // assignment is part of the draft and never changes on navigation/retry.
  const inherited: Options = folder
    ? { ...defaults, folderId:folder.id, folderName:folder.name, classificationRevision:folder.revision }
    : defaults;
  const options = selectedOptions?.folderId && !selectedOptions.folderName
    && selectedOptions.folderId === folder?.id && folder?.name && selectedOptions.classificationRevision === folder.revision
    ? { ...selectedOptions, folderName:folder.name }
    : selectedOptions ?? inherited;
  const [unavailable, setUnavailable] = useState<UnavailableSetting>();
  const [configuring, setConfiguring] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [parked, setParked] = useState<CreationDraft>();
  const [qr, setQr] = useState(false);
  const { title, slug, description, folderId, folderName, tagIds, domain, oneUse, protect } = options;
  const additional = !!(description || folderId || tagIds?.length || domain);
  const requiresRead = additional && !canRead;
  const [invalidPassword, setInvalidPassword] = useState(false);
  const passwordInput = useRef<HTMLInputElement>(null);
  const [fieldError, setFieldError] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });
  const { copy, output, copying, copyState, clearCopy } = useResultCopy(writeClipboard);
  const pending = useRef(new Map<string, PendingAttempt>());
  const submitting = useRef(false);
  const copyButton = useRef<HTMLButtonElement>(null);
  const latest = state.kind === 'success' && publication?.latest?.id === state.receipt.id
    && publication.latest.shortUrl === state.receipt.shortUrl ? publication.latest : undefined;
  const shareTarget = state.kind === 'success' && { shortUrl:state.receipt.shortUrl, publication:latest };
  const deleted = latest?.status === 'deleted';
  const warning = usePublicationWarning(latest);
  useEffect(() => {
    if (deleted) {
      setQr(false);
      clearCopy();
    }
  }, [deleted, clearCopy]);

  const parsedDestination = parseDestination(value);
  const intentKey = createIntentKey(parsedDestination, options, protect);
  const attempt = pending.current.get(intentKey);
  const expired = attempt === 'expired';
  // A removed choice can still have a valid prior receipt. A changed
  // hostname must be explicitly reselected before sending even a retry.
  const revision = useContext(ClassificationRevision);
  const changedCatalog = options.classificationRevision !== undefined && options.classificationRevision !== revision;
  const checkSelection = !attempt && changedCatalog;
  const catalog = useClassificationChoices(checkSelection && canRead);
  const needsReview = (!attempt && !!folderId && !folderName) || (!!unavailable && (!attempt || unavailable === 'renamedDomain'))
    || (checkSelection && !sameClassification(catalog.choices, options));

  const form = useRef<HTMLFormElement>(null);
  const issueAfterOptions = useRef<CreationDraft | undefined>(undefined);
  useEffect(() => {
    const draft = issueAfterOptions.current;
    if (!draft || configuring) return;
    // Consume the explicit user action once, after React commits the exact
    // modal input. The ordinary submit guard and retry map remain authoritative.
    issueAfterOptions.current = undefined;
    if (draft.value === value && draftKey(draft) === createIntentKey(parseDestination(value), options, options.protect)) {
      form.current?.requestSubmit();
    }
  }, [configuring, value, options]);
  const focusCopy = useRef(false);
  const focusDraft = useRef<'plain' | 'after-dialog' | undefined>(undefined);
  // The simple clear action must restore focus before the next user event;
  // the modal's focus trap restores its trigger in passive-effect cleanup.
  useLayoutEffect(() => {
    if (focusDraft.current !== 'plain') return;
    focusDraft.current = undefined;
    input.current?.focus();
  });
  useEffect(() => {
    if (focusDraft.current !== 'after-dialog') return;
    focusDraft.current = undefined;
    input.current?.focus();
  });
  const unsent = !attempt && !!(value || title || slug || selectedOptions && additional || protect || oneUse);
  const hasDraft = Boolean(unsent || parked || pending.current.size);
  const recoverable = [...pending.current.values()].flatMap(entry =>
    entry !== 'expired' && entry !== attempt ? [entry.draft] : []).reverse();
  const choices = parked ? [...recoverable, parked] : recoverable;
  useEffect(() => {
    if (!hasDraft) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasDraft]);
  useEffect(() => {
    if (state.kind === 'success' && focusCopy.current) copyButton.current?.focus();
  }, [state.kind]);

  function showInput(draft: CreationDraft) {
    if (passwordInput.current) passwordInput.current.value = '';
    focusDraft.current = resuming ? 'after-dialog' : 'plain';
    setResuming(false);
    publication?.track();
    setUnavailable(draft.unavailable);
    clearCopy();
    setValue(draft.value);
    setOptions(draft.options);
    setInvalidPassword(false);
    setFieldError('');
    setState({ kind: 'idle' });
  }

  function startAnother() {
    if (!copying.current) { showInput({ value:'', options:inherited }); setOptions(undefined); }
  }

  function restore(draft: CreationDraft) {
    if (submitting.current || copying.current) return;
    const key = draftKey(draft);
    const entry = pending.current.get(key);
    if (entry && entry !== 'expired' && !withinRetryWindow(entry.firstAttemptAt)) {
      pending.current.set(key, 'expired');
    }
    if (!parked || draft === parked) setParked(unsent ? { value, options, unavailable } : undefined);
    showInput(draft);
  }

  function dismissOptions(reason?: UnavailableSetting) {
    if (reason) setUnavailable(current => current === 'renamedDomain' ? current : reason);
    if (reason === 'renamedDomain' && domain) {
      // Returning to another draft for this hostname must not undo the
      // requirement to choose the renamed domain again.
      const usesOldHost = (draft: CreationDraft) =>
        draft.options.domain?.id === domain.id && draft.options.domain.hostname === domain.hostname;
      if (parked && usesOldHost(parked)) setParked({ ...parked, unavailable:reason });
      for (const [key, entry] of pending.current) {
        if (entry !== 'expired' && usesOldHost(entry.draft)) {
          pending.current.set(key, { ...entry, draft:{ ...entry.draft, unavailable:reason } });
        }
      }
    }
    setConfiguring(false);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!createLink || !navigator.onLine || requiresRead || needsReview || resuming || submitting.current || state.kind === 'success') return;
    const destinationUrl = parsedDestination;
    if (!destinationUrl) {
      setFieldError(value.trim().length > 4096 ? 'リンク先URLは4096文字以内で入力してください。'
        : 'http:// または https:// で始まるURLを入力してください。');
      input.current?.focus();
      return;
    }

    const prior = pending.current.get(intentKey) ?? null;
    if (prior === 'expired') return;
    const now = retryTime();
    if (prior && !withinRetryWindow(prior.firstAttemptAt, now)) {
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
      const intent = requestIntent(destinationUrl, prior?.input ?? null, () => crypto.randomUUID(), options);
      const firstAttemptAt = prior?.firstAttemptAt ?? now;
      if (parked && draftKey(parked) === intentKey) {
        // The same draft may have been retyped while a different result was open.
        setParked(undefined);
      }
      pending.current.set(intentKey, {
        input:intent, firstAttemptAt, draft:{ value:destinationUrl, options, submittedAt:firstAttemptAt.epoch },
      });
      markCreateReview(true);
      const result = await createLink(password === null ? { ...intent } : { ...intent, password });
      if (result.kind === 'created') {
        const receipt = createdReceipt(result, slug, domain);
        if (receipt) {
          pending.current.delete(intentKey);
          focusCopy.current = form.current?.contains(document.activeElement) || document.activeElement === document.body;
          publication?.track(receipt);
          setState({ kind: 'success', receipt, sentTitle:intent.title,
            summary: (oneUse ? '（1回限定）' : '') + (protect ? '（パスワード保護）' : '') });
          setOptions(undefined);
          setUnavailable(undefined);
          setValue('');
          setInvalidPassword(false);
          onCreated();
          return;
        }
      } else if (result.kind === 'rejected') {
        // A rejection of this retry does not settle its earlier ambiguous call.
        if (!prior) pending.current.delete(intentKey);
        setState({ kind: 'error', text: createErrors[result.reason] });
        return;
      } else if (result.settings) {
        setState({ kind: 'error', text: createErrors.settings });
        onCreated();
        return;
      }
    } catch {
      // A lost response and an inconsistent receipt both need review.
    } finally {
      if (pending.current.size === 0) markCreateReview(false);
      submitting.current = false;
    }
    setState({ kind: 'unknown' });
    onUnconfirmed();
  }

  function commitOptions(next: Options, nextDestination: string, issue: boolean) {
    if (submitting.current || copying.current || issueAfterOptions.current) return;
    if (issue) issueAfterOptions.current = { value: nextDestination, options: next };
    setUnavailable(undefined);
    setConfiguring(false);
    setOptions(next);
    setValue(nextDestination);
    setFieldError('');
    if (issue || nextDestination !== value || JSON.stringify(next) !== JSON.stringify(options)) {
      if (state.kind === 'success') publication?.track();
      setInvalidPassword(false);
      clearCopy();
      setState({ kind: 'idle' });
    }
  }

  const busy = state.kind === 'submitting';
  const address = domain && domain.hostname + (slug ? '/' + slug : '');
  const summary = [title, !domain && slug && '/' + slug, description && '説明あり', folderId ? '保存先：' + (folderName ?? 'フォルダ確認中') : folder ? '保存先：フォルダなし' : undefined, tagIds?.length && 'タグ' + tagIds.length + '件',
    oneUse && '1回限定', protect && 'パスワード保護'].filter(Boolean).join(' ・ ');
  return <section className="sl-create" aria-label="リンクを短縮">
    {!createLink && <Alert severity="info">管理APIは未接続です。この画面では実際の短縮URLを発行できません。</Alert>}
    <form ref={form} onSubmit={submit} noValidate aria-busy={busy} aria-label="短縮リンクの作成"
      onKeyDown={event => {
        if (event.key === 'Enter' && (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
          event.preventDefault();
        }
      }}>
      <div className={'sl-create-line' + (attempt ? ' retry' : '')}>
        <div className="sl-url-field">
          <Icon name="link" />
          <input id="quick-destination" aria-label="リンク先URL" type="url" ref={input} required
            autoCapitalize="none" spellCheck={false} autoComplete="off" inputMode="url" enterKeyHint="go"
            placeholder="URLを貼り付け" value={value} readOnly={busy || copyState === 'copying'}
            disabled={!createLink} aria-invalid={!!fieldError} aria-describedby={fieldError ? 'create-error' : undefined}
            onChange={event => {
              if (state.kind === 'success') publication?.track();
              if (!selectedOptions && event.target.value) setOptions(options);
              setValue(event.target.value);
              setFieldError('');
              clearCopy();
              setState({ kind: 'idle' });
            }} />
          {createLink && <IconButton icon="tune" label="作成オプション" aria-haspopup="dialog"
            disabled={busy || copyState === 'copying'} className={address || summary ? 'sl-accent' : ''}
            onClick={() => setConfiguring(true)} />}
        </div>
        <Button type="submit" variant="contained" disabled={!createLink || !online || requiresRead || needsReview || expired || busy || copyState === 'copying'}
          onClick={event => { if (state.kind === 'success') { event.preventDefault(); input.current?.focus(); } }}>
          {busy ? '作成中…' : expired ? '再試行期限切れ' : attempt ? '同じ操作を再試行' : '短縮する'}
        </Button>
        {fieldError && <p id="create-error" role="alert">{fieldError}</p>}
      </div>
      {(address || summary) && <button type="button" className="sl-summary" onClick={() => setConfiguring(true)} disabled={busy}>
        <span>{address && <bdi dir="ltr">{address}</bdi>}{summary}</span><Icon name="edit" size={16} />
      </button>}
      {protect && !expired && <div className="sl-password">
        <PasswordField input={passwordInput} invalid={invalidPassword} clearError={() => setInvalidPassword(false)}
          disabled={busy} />
        <p>短縮URLのみを保護します。転送先への直接アクセスは保護できません。</p>
        {attempt && !busy && <p role="status">前回と同じパスワードを再入力して再試行してください。</p>}
      </div>}
      {expired && <Alert severity="warning">
        再試行期限を過ぎました。重複発行を防ぐため、再送していません。リンク一覧でリンク先URLを検索し、登録状況を確認してください。
      </Alert>}
      {(state.kind === 'unknown' || state.kind === 'error') &&
        <Alert severity="error" action={state.kind === 'error' && state.text === createErrors.auth ? <ReauthenticateButton /> : undefined}>{state.kind === 'unknown' ? createErrors.unknown : state.text}</Alert>}
      {requiresRead && <Alert severity="warning" role="status">{createErrors.read}</Alert>}
      {needsReview && !requiresRead && <Alert severity="warning">
        {checkSelection && !catalog.choices
          ? catalog.failed ? <>選択した分類を確認できません。<Button onClick={catalog.retry}>再試行</Button></>
            : '選択した分類を確認中…'
          : createErrors.unavailable}
      </Alert>}
      {attempt && !expired && changedCatalog && <p role="status">再試行には前回送信した分類を使います。</p>}
      {createLink && !online && !expired && <Alert severity="warning" role="status">
        オフラインです。接続が戻ったら、短縮するボタンを押してください。自動送信はしません。
      </Alert>}
    </form>
    {createLink && !!choices.length && !busy && <>
      <Button aria-haspopup="dialog" disabled={copyState === 'copying'} onClick={() => setResuming(true)}>
        {recoverable.length ? (attempt ? 'ほかの未確認の入力' : '未確認の入力') + '（' + recoverable.length + '件）' : '書きかけの入力を確認'}
      </Button>
      {resuming && <ResumeCreation choices={choices} unsent={unsent} clearsPassword={protect}
        close={() => setResuming(false)} restore={restore} />}
    </>}
    {configuring && <CreateOptions value={options} destination={value} online={online} canRead={canRead} close={dismissOptions}
      apply={(next, nextDestination) => commitOptions(next, nextDestination, false)}
      issue={(next, nextDestination) => commitOptions(next, nextDestination, true)} />}
    {state.kind === 'success' && <div className="sl-created">
      <div className="sl-created-heading">
        <div role="status">{deleted ? '作成したリンクはごみ箱にあります。' :
          <><Icon name="check" size={18} />短縮URLを作成しました{state.summary}</>}</div>
        <IconButton label="別のリンクを作る" icon="close" onClick={startAnother} disabled={copyState === 'copying'} />
      </div>
      {!deleted && <>
        {state.sentTitle && <SubmittedName title={state.sentTitle} />}
        <PublicationNotice warning={warning} />
        <input readOnly ref={output} aria-label="短縮URL" value={state.receipt.shortUrl} autoComplete="off" dir="ltr"
          onFocus={event => event.target.select()} />
        <div className="sl-created-actions">
          <Button ref={copyButton} variant="outlined" startIcon={<Icon name="copy" size={18} />}
            onClick={() => copy(state.receipt.shortUrl)} disabled={copyState === 'copying'}>URLをコピー</Button>
          <Button variant="outlined" startIcon={<Icon name="qr" size={18} />} aria-label="QRコードを表示"
            onClick={() => setQr(true)}>QRコード</Button>
          {openCreated && <CreatedDetailButton receipt={latest ?? state.receipt} open={openCreated} />}
        </div>
        {copyState === 'copied' && <span role="status">コピーしました。</span>}
        {copyState === 'failed' && <Alert severity="warning">
          自動でコピーできませんでした。選択したURLを手動でコピーしてください。
        </Alert>}
        {qr && shareTarget && <LinkQrDialog {...shareTarget} close={() => setQr(false)} />}
      </>}
    </div>}
  </section>;
}
