import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import Alert from '@mui/material/Alert';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import { Icon, IconButton } from '../../ui/Icon.tsx';
import { ClassificationEditor, knownAssignment, type ClassificationPatch } from './ClassificationEditor.tsx';
import { editFields, editPatch, periodFields, periodKnown, type PeriodField } from './editModel.ts';
import { PublicationPreview, publicationNotice } from './PublicationPreview.tsx';
import { periodFieldHint } from './publicationPresentation.ts';
import { ConflictPreview } from './history/LinkHistory.tsx';
import type { LinkAction } from './LinkCommand.tsx';
import type { EditGuard } from './list/useDetail.tsx';
import { linkName, type ListItem } from './list/model.ts';
import { PublicationStatus } from './list/PublicationStatus.tsx';
import { useDetailChoices } from './list/useClassificationChoices.ts';
import { useLinkMutation } from './useLinkMutation.ts';

type Props = {
  item: ListItem;
  close: () => void;
  complete: (notice?: string, updated?: ListItem) => void;
  guard: RefObject<EditGuard>;
  copy: () => void;
  qr: () => void;
  toggleFavorite: () => void;
  starring: boolean;
  favoriteBusy: boolean;
  lockFavorite: (id?: string) => void;
  command: (value: LinkAction) => void;
};

function DetailName({ name }: { name: string }) {
  const title = useRef<HTMLHeadingElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const element = title.current;
    if (expanded || !element) return;
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [name, expanded]);
  return <>
    <h3 ref={title} id="detail-name" data-collapsed={!expanded}>{name}</h3>
    {clipped && <button type="button" className="sl-show-name" aria-expanded={expanded}
      aria-controls="detail-name" onClick={() => setExpanded(!expanded)}>
      {expanded ? '折りたたむ' : '全文を表示'}<Icon name="down" size={18} />
    </button>}
  </>;
}

function EditForm({ item, guard, complete, starring, lockFavorite, onPending }: Pick<Props, 'item' | 'guard' | 'complete' | 'starring' | 'lockFavorite'> & {
  onPending: (pending: boolean) => void;
}) {
  const [fields, setFields] = useState(() => editFields(item));
  const [classification, setClassification] = useState<ClassificationPatch>({});
  const [message, setMessage] = useState('');
  const notice = useRef<HTMLDivElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const [partial, setPartial] = useState({ startsAt: false, expiresAt: false });
  const [issue, setIssue] = useState<{ field: PeriodField; text: string }>();
  const { busy, save, failure } = useLinkMutation();
  const locked = busy || starring || !!failure?.stale || !!failure?.uncertain;
  const [tagPanel, setTagPanel] = useState<'initial'|'open'|'closed'>('initial');
  const changed = classification.folderId !== undefined || classification.tagIds !== undefined;
  const catalog = useDetailChoices(item.folderId !== undefined && !!item.tagIds, tagPanel !== 'initial', changed);
  const assignment = { item, catalog, value: classification, onChange: setClassification, disabled: locked };
  // A retry is bound to a previously submitted patch. Only a new submission
  // must wait for its selected IDs to be present in the refreshed catalog.
  const checkSelection = !failure?.uncertain && changed && (
    catalog.tagStatus === 'failed' || catalog.tagStatus === 'loading' || !knownAssignment(assignment));
  const { changes, error, field } = editPatch(item, fields, classification);
  const incomplete = partial.startsAt || partial.expiresAt;
  const dirty = incomplete || !changes || Object.keys(changes).length > 0;
  const known = periodKnown(item);
  const periodChanged = changes?.status !== undefined || changes?.startsAt !== undefined || changes?.expiresAt !== undefined;
  function reveal(field: PeriodField, text = (field === 'startsAt' ? '開始日時' : '終了日時') + 'を最後まで入力するか、空欄にしてください。') {
    if (details.current) details.current.open = true;
    setIssue({ field, text });
  }
  useLayoutEffect(() => {
    if (!issue) return;
    const input = details.current?.querySelector<HTMLInputElement>('input[name="' + issue.field + '"]');
    input?.focus({ preventScroll: true });
    input?.scrollIntoView({ block: 'center' });
  }, [issue]);
  // The tag list can arrive after a date receives focus or a validation
  // error reopens the panel. Keep the active field visible without refocusing.
  const tagsVisible = tagPanel === 'open' && catalog.tagStatus === 'ready' && !!catalog.choices;
  useLayoutEffect(() => {
    if (tagsVisible) details.current?.querySelector('input[type="datetime-local"]:focus')?.scrollIntoView({ block: 'center' });
  }, [tagsVisible]);
  useLayoutEffect(() => {
    if (!locked) return;
    lockFavorite(item.id);
    return () => lockFavorite();
  }, [locked, item.id, lockFavorite]);
  useLayoutEffect(() => {
    guard.current = { dirty, busy: busy || starring };
    onPending(dirty || locked);
    return () => { guard.current = { dirty: false, busy: false }; };
  }, [guard, dirty, busy, starring, locked, onPending]);
  useEffect(() => {
    if (message || failure) notice.current?.scrollIntoView({ block: 'nearest' });
  }, [message, failure]);

  return <form className="sl-editor" aria-label="リンクを編集" autoComplete="off"
    onInvalid={event => {
      // A partial native date can have the same value as a cleared field.
      // Native validation runs before submit, even inside a closed details.
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || (input.name !== 'startsAt' && input.name !== 'expiresAt')) return;
      event.preventDefault();
      if (input !== event.currentTarget.querySelector('input[type="datetime-local"]:invalid')) return;
      reveal(input.name);
    }}
    onKeyDown={event => {
      if (event.key !== 'Enter' || event.metaKey === event.ctrlKey || event.altKey || event.shiftKey ||
          event.defaultPrevented || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 ||
          !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) ||
          event.target.form !== event.currentTarget) return;
      event.preventDefault();
      if (!locked && !event.repeat) event.currentTarget.requestSubmit();
    }}
    onChange={() => setMessage('')} onSubmit={async event => {
      event.preventDefault();
      if (failure?.stale || busy || starring || checkSelection) return;
      if (incomplete) { reveal(partial.startsAt ? 'startsAt' : 'expiresAt'); return; }
      if (field && error) { reveal(field, error); return; }
      if (!changes || error) { setMessage(error ?? '入力内容を確認してください。'); return; }
      if (!dirty) { setMessage('変更はありません。'); return; }
      setMessage('');
      const saved = await save(item, { kind: 'edit', patch: changes });
      if (saved && 'updated' in saved) {
        complete(periodChanged ? publicationNotice(saved.updated) : saved.confirmedByRead
          ? '保存済みの変更を確認しました。' : '変更を保存しました。', saved.updated);
      }
    }}>
    <div className="sl-form-fields">
      {failure?.conflict && <h3>入力内容</h3>}
      <TextField name="title" label="名前" placeholder="無題" value={fields.title}
        onChange={e => setFields({ ...fields, title: e.target.value })}
        slotProps={{ inputLabel: { shrink: true }, htmlInput: { readOnly: locked, maxLength: 512 } }} />
      <TextField name="destinationUrl" label="リンク先URL" value={fields.destinationUrl} multiline maxRows={5}
        onChange={e => setFields({ ...fields, destinationUrl: e.target.value })}
        slotProps={{ inputLabel: { shrink: true }, htmlInput: {
          readOnly: locked, spellCheck: false, autoCapitalize: 'none', inputMode: 'url', 'aria-required': true,
        } }} />
      <ClassificationEditor {...assignment} />
      {checkSelection && !locked && (catalog.failed || catalog.choices) && <div>
        <Button onClick={() => setClassification({})}>分類の変更を取り消す</Button>ほかの入力は残ります。
      </div>}
      <label className="sl-select-field">
        <span>公開設定</span>
        <select name="status" value={fields.status} disabled={locked}
          onChange={event => setFields({ ...fields, status: event.target.value === 'active' ? 'active' : 'paused' })}>
          <option value="active" disabled={!known && item.status === 'paused'}>公開</option>
          <option value="paused">停止</option>
        </select>
      </label>
      {!known && <p className="sl-hint">公開期間未確認。再開や期間の変更には一覧の再取得が必要です。</p>}
      <details className="sl-expand" ref={details}
        onToggle={event => setTagPanel(event.currentTarget.open ? 'open' : 'closed')}>
        <summary>説明・タグ・公開期間<Icon name="down" /></summary>
        <div className="sl-fields">
          <TextField name="description" label="説明" multiline minRows={2} maxRows={6} value={fields.description}
            onChange={e => setFields({ ...fields, description: e.target.value })}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { readOnly: locked, maxLength: 4096 } }} />
          {tagPanel === 'open' && <ClassificationEditor {...assignment} tagsOnly />}
          {known && <p>公開期間（日本時間 JST / UTC+9）。端末のタイムゾーンに関わらず日本時間で入力します。</p>}
          {known && periodFields.map(([key, label]) => <TextField key={key} name={key} type="datetime-local" label={label}
            error={issue?.field === key} helperText={issue?.field === key ? <span role="alert">{issue.text}</span> : periodFieldHint[key]}
            value={fields[key]} onChange={event => setFields({ ...fields, [key]: event.target.value })}
            onInput={event => {
              if (!(event.target instanceof HTMLInputElement)) return;
              const invalid = !event.target.validity.valid;
              setPartial(previous => ({ ...previous, [key]: invalid }));
              setIssue(undefined);
            }}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { step: 0.001, readOnly: locked } }} />)}
        </div>
      </details>
      {known && (incomplete || field ? <p className="sl-hint">公開期間の入力を確認してください。</p>
        : changes && <PublicationPreview item={{ ...item, ...changes }} changed={periodChanged} />)}
      {(message || failure) && <div ref={notice}>
        <Alert severity={failure || error ? 'warning' : 'info'}>{message || failure?.message}</Alert>
        {(failure?.stale || failure?.uncertain) && <p>一覧を再取得すると入力内容は破棄されます。</p>}
        {failure?.conflict && <ConflictPreview linkId={item.id} revision={item.revision} />}
      </div>}
    </div>
    <div className="sl-save">
      {dirty && !failure && <span>未保存の変更</span>}
      {(failure?.stale || failure?.uncertain) && <Button onClick={() => complete()}>一覧を再取得</Button>}
      {!failure?.stale && <Button type="submit" variant="contained" disabled={busy || starring || checkSelection}
        aria-keyshortcuts={locked ? undefined : 'Meta+Enter Control+Enter'} title={locked ? undefined : '保存（⌘Enter / Ctrl+Enter）'}>
        {busy ? '保存中…' : failure?.uncertain ? '同じ内容で再試行' : '保存'}
      </Button>}
    </div>
  </form>;
}

export function LinkEditor({ item, close, guard, complete, copy, qr, toggleFavorite, starring, favoriteBusy, lockFavorite, command }: Props) {
  const [pending, setPending] = useState(false);
  const deleted = item.status === 'deleted';
  const enabled = import.meta.env.VITE_WEB_API_ENABLED === 'true';
  return <>
    <div className="sl-detail-heading">
      <IconButton className="sl-mobile" label="一覧に戻る" icon="back" onClick={close} />
      <h2 id="detail-heading">リンクの詳細</h2>
      {enabled && !deleted && <IconButton icon="star" filled={item.isFavorite} aria-pressed={!!item.isFavorite}
        className="sl-star" label={item.isFavorite ? 'お気に入りから解除' : 'お気に入りに追加'}
        onClick={toggleFavorite} disabled={favoriteBusy} />}
      <IconButton className="sl-desktop" label="詳細を閉じる" icon="close" onClick={close} />
    </div>
    <div className="sl-detail-content">
      <div className="sl-identity">
        <DetailName name={linkName(item)} />
        <span dir="ltr">{item.shortUrl}</span>
        <PublicationStatus item={item} compact />
      </div>
      <div className="sl-links-actions">
        <Button variant="outlined" onClick={copy} startIcon={<Icon name="copy" size={19} />}>コピー</Button>
        {!deleted && <Button variant="outlined" onClick={qr} startIcon={<Icon name="qr" size={19} />}>QRコード</Button>}
        {enabled && deleted && <Button variant="contained" onClick={() => command({ item, command: { kind: 'restore' } })}>復元</Button>}
      </div>
      {enabled && !deleted ? <EditForm onPending={setPending} lockFavorite={lockFavorite} item={item} guard={guard} complete={complete} starring={starring} />
        : <div className="sl-readonly"><h3>リンク先URL</h3><bdi>{item.destinationUrl}</bdi><p>{item.description}</p></div>}
      {enabled && <details className="sl-expand sl-advanced" open={deleted || undefined}>
        <summary>その他の操作<Icon name="down" /></summary>
        {pending ? <p className="sl-advanced-note">変更を保存してから操作してください。</p> :
        <div className="sl-advanced-buttons">
          <Button onClick={() => command({ item, command: { kind: 'history' } })}>履歴</Button>
          {!deleted && <>
            <Button onClick={() => command({ item, command: { kind: 'duplicate' } })}>複製</Button>
            <Button aria-haspopup="dialog" aria-label={item.shortUrl + ' の別名URLを管理'}
              onClick={() => command({ item, command: { kind: 'aliases' } })}>別名URL</Button>
            {import.meta.env.VITE_STRICT_LIMITS_ENABLED === 'true' &&
              <Button aria-haspopup="dialog" onClick={() => command({ item, command: { kind: 'usage' } })}>利用上限</Button>}
            {import.meta.env.VITE_REDIRECT_RULES_ENABLED === 'true' &&
              <Button aria-haspopup="dialog" onClick={() => command({ item, command: { kind: 'rules' } })}>条件別転送</Button>}
            {import.meta.env.VITE_PASSWORD_PROTECTION_ENABLED === 'true' &&
              <Button aria-haspopup="dialog" onClick={() => command({ item, command: { kind: 'password' } })}>パスワード</Button>}
          </>}
          {import.meta.env.VITE_ANALYTICS_ENABLED === 'true' && <Button href={'/links/' + item.id + '/analytics'}>アクセス分析</Button>}
          {import.meta.env.VITE_HEALTH_ENABLED === 'true' && <Button href={'/links/' + item.id + '/health'}>リンクの状態</Button>}
          {!deleted && <Button color="error" onClick={() => command({ item, command: { kind: 'delete' } })}>ごみ箱に移動</Button>}
        </div>}
      </details>}
    </div>
  </>;
}
