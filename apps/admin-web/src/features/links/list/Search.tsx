import { useImperativeHandle, useLayoutEffect, type Ref, useRef, useState } from 'react';
import { Icon, IconButton } from '../../../ui/Icon.tsx';
import { validSearch } from './model.ts';

export type SearchDraft = { cancel: () => void; read: () => string; focus: () => void };
type Props = {
  ref: Ref<SearchDraft>;
  suspended: boolean;
  value: string;
  onEditing: (editing:boolean) => void;
  search: (value: string, replace: boolean, cancel: () => void) => void;
};

export function Search({ value, search, ref, suspended, onEditing }: Props) {
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const lastSearchEntry = useRef<string | null>(null);
  const [pending, setPending] = useState<string>();
  const invalid = !validSearch(draft);

  const latest = useRef(search);
  useLayoutEffect(() => { latest.current = search; });
  useImperativeHandle(ref, () => ({
    focus: () => {
      if (composing.current) return;
      input.current?.focus();
      input.current?.select();
    },
    cancel: () => { setPending(undefined); setDraft(value); },
    read: () => !composing.current && !invalid ? draft.trim() : value,
  }));
  useLayoutEffect(() => {
    setDraft(value);
    setPending(undefined);
  }, [value]);
  useLayoutEffect(() => {
    onEditing(composing.current || invalid || draft.trim() !== value);
  }, [draft, value, invalid, onEditing]);
  useLayoutEffect(() => {
    if (suspended || pending === undefined) return;
    // Other controls own their dialogs (settings, creation options, etc.).
    // Never open a discard prompt over them. Resume after the last one closes.
    const dialogOpen = () => document.querySelector('.MuiModal-root:not(.MuiModal-hidden), dialog[open]');
    let observer: MutationObserver | undefined;
    const run = () => {
      if (!dialogOpen()) return submit(pending);
      observer = new MutationObserver(() => {
        if (dialogOpen()) return;
        observer?.disconnect();
        timer = window.setTimeout(run, 240);
      });
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'open'] });
    };
    let timer = window.setTimeout(run, 240);
    return () => { window.clearTimeout(timer); observer?.disconnect(); };
  }, [pending, suspended, value]);

  function submit(text: string) {
    setPending(undefined);
    if (composing.current || !validSearch(text) || text.trim() === value) return;
    // Only coalesce edits into an entry this focus session actually wrote.
    // A private URL search may leave history unchanged, and Back can move
    // away from the last entry without blurring the input.
    const before = location.href;
    latest.current(text.trim(), lastSearchEntry.current === before, () => setDraft(value));
    if (location.href !== before) lastSearchEntry.current = location.href;
  }

  function update(text: string) {
    setDraft(text);
    setPending(!composing.current && validSearch(text) ? text : undefined);
  }

  return <form aria-label="リンクの検索" className="sl-search" onSubmit={event => {
    event.preventDefault();
    submit(draft);
  }}>
    <Icon name="search" size={24} />
    <input type="search" placeholder="リンクを検索" ref={input} aria-label="リンクを検索"
      value={draft} aria-invalid={invalid} autoComplete="off" spellCheck={false}
      onFocus={() => { lastSearchEntry.current = null; }}
      onChange={event => update(event.target.value)}
      onCompositionStart={() => { composing.current = true; setPending(undefined); onEditing(true); }}
      onCompositionEnd={event => {
        composing.current = false;
        const text = event.currentTarget.value;
        onEditing(!validSearch(text) || text.trim() !== value);
        update(text);
      }}
      onKeyDown={event => {
        if (event.key === 'Enter' && (event.nativeEvent.isComposing || composing.current)) event.preventDefault();
      }} />
    {draft && <IconButton label="検索をクリア" icon="close" onClick={() => {
      input.current?.focus();
      setDraft('');
      submit('');
    }} />}
    {invalid && <span role="alert">通常検索は256文字以内、主URLは326文字までです。制御文字は使えません。</span>}
  </form>;
}
