import { useImperativeHandle, useLayoutEffect, type Ref, useRef, useState } from 'react';
import { Icon, IconButton } from '../../../ui/Icon.tsx';
import { validSearch } from './model.ts';

export type SearchDraft = { cancel: () => void; read: () => string; focus: () => void };
type Props = {
  ref: Ref<SearchDraft>;
  value: string;
  search: (value: string, replace: boolean, cancel: () => void) => void;
};

export function Search({ value, search, ref }: Props) {
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const lastSearchEntry = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const invalid = !validSearch(draft);

  const latest = useRef(search);
  useLayoutEffect(() => { latest.current = search; });
  useImperativeHandle(ref, () => ({
    focus: () => {
      if (composing.current) return;
      input.current?.focus();
      input.current?.select();
    },
    cancel: () => { window.clearTimeout(timer.current); setDraft(value); },
    read: () => !composing.current && !invalid ? draft.trim() : value,
  }));
  useLayoutEffect(() => {
    setDraft(value);
    return () => window.clearTimeout(timer.current);
  }, [value]);

  function submit(text: string) {
    window.clearTimeout(timer.current);
    if (composing.current || !validSearch(text) || text.trim() === value) return;
    // Only coalesce edits into an entry this focus session actually wrote.
    // A private URL search may leave history unchanged, and Back can move
    // away from the last entry without blurring the input.
    const before = location.href;
    latest.current(text.trim(), lastSearchEntry.current === before, () => setDraft(value));
    if (location.href !== before) lastSearchEntry.current = location.href;
  }

  function update(text: string) {
    window.clearTimeout(timer.current);
    setDraft(text);
    if (!composing.current && validSearch(text)) timer.current = window.setTimeout(() => submit(text), 240);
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
      onCompositionStart={() => { composing.current = true; window.clearTimeout(timer.current); }}
      onCompositionEnd={event => { composing.current = false; update(event.currentTarget.value); }}
      onKeyDown={event => {
        if (event.key === 'Enter' && (event.nativeEvent.isComposing || composing.current)) event.preventDefault();
      }} />
    {draft && <IconButton label="検索をクリア" icon="close" onClick={() => {
      input.current?.focus();
      setDraft('');
      submit('');
    }} />}
    {invalid && <span role="alert">制御文字を除き256文字以内で入力してください。</span>}
  </form>;
}
