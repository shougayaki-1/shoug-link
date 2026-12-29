import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import useMediaQuery from '@mui/material/useMediaQuery';
import type { ListItem } from './model.ts';

type Leave = { proceed: () => void; cancel?: () => void };
type Entry = { target: HTMLElement; source: 'row' | 'created'; revision: number };
export type EditGuard = { dirty: boolean; busy: boolean };

export function useDetail(restoreFilters: () => void, rows?: ListItem[]) {
  const [item, setItem] = useState<ListItem>();
  const [entry, setEntry] = useState<Entry>();
  const fromCreation = entry?.source === 'created';
  // Favorite edits can advance the revision while a form is dirty. Reset
  // fields only on an explicit open, never on an in-place favorite change.
  const editorKey = item && item.id + '-' + entry?.revision;
  const [leave, setLeave] = useState<Leave>();
  const guard = useRef<EditGuard>({ dirty: false, busy: false });
  const closing = useRef(false);
  const previous = useRef<{ id: string; entry: Entry } | undefined>(undefined);
  const skippedMarker = useRef(false);
  const returnFocus = useRef<(() => void) | undefined>(undefined);
  const pane = useRef<HTMLElement>(null);
  const overlay = useMediaQuery('(max-width: 1099px)');
  const modal = !!item && overlay;

  // The row must still belong to this exact loaded page. Never cache an
  // editor, response or draft to service a later Forward navigation.
  useLayoutEffect(() => { previous.current = undefined; }, [rows]);

  function guardLeave(proceed: () => void, cancel?: () => void) {
    if (guard.current.busy) { cancel?.(); return; }
    if (guard.current.dirty) setLeave({ proceed, cancel });
    else proceed();
  }

  function open(next: ListItem, target: HTMLElement, source: Entry['source'] = 'row') {
    if (next.id === item?.id && (source === 'row' || next.revision <= item.revision || guard.current.dirty || guard.current.busy)) {
      setEntry(previous => previous && { ...previous, target, source });
      pane.current?.focus({ preventScroll: true });
      return;
    }
    guardLeave(() => {
      // Only store a marker. No URL, link ID or editor fields go into history.
      if (!item && !history.state?.shougDetail) history.pushState({ shougDetail: true }, '', location.href);
      skippedMarker.current = false;
      previous.current = undefined;
      setEntry({ target, source, revision: next.revision });
      setItem(next);
    });
  }

  function clear(restoreFocus: boolean) {
    previous.current = restoreFocus && item && entry ? { id:item.id, entry } : undefined;
    setItem(undefined);
    setEntry(undefined);
    guard.current = { dirty: false, busy: false };
    const target = entry?.target;
    const fallback = target?.classList.contains('sl-row-main') ? '.sl-row-main' : '[aria-haspopup="dialog"]';
    returnFocus.current = !restoreFocus ? undefined : () => {
      if (target?.isConnected && !target.closest('[inert]')) target.focus({ preventScroll: true });
      else if (fromCreation) document.getElementById('quick-destination')?.focus({ preventScroll: true });
      else {
        const row = document.getElementById('row-' + item?.id);
        (row?.querySelector<HTMLElement>(fallback) ?? document.querySelector<HTMLElement>('.sl-work-heading h1'))?.focus({ preventScroll: true });
      }
    };
  }

  function close(restoreFocus = true) {
    if (!item) return;
    clear(restoreFocus);
    if (history.state?.shougDetail) {
      closing.current = true;
      history.back();
    }
  }

  function navigate(proceed: (replace: boolean) => void, cancel?: () => void) {
    guardLeave(() => {
      if (item) clear(false);
      proceed(!!item);
    }, cancel);
  }

  useLayoutEffect(() => {
    if (editorKey) pane.current?.scrollTo(0, 0);
  }, [editorKey]);
  useEffect(() => {
    // A frame scheduled during a save can run before React removes inert.
    // Restore focus after the editor and any discard dialog have unmounted.
    const restore = returnFocus.current;
    returnFocus.current = undefined;
    if (editorKey) pane.current?.focus({ preventScroll: true });
    else restore?.();
  }, [editorKey]);

  useEffect(() => {
    const listUrl = location.href;
    const dialogOpen = () => document.querySelector('.MuiModal-root:not(.MuiModal-hidden)');
    function back() {
      if (closing.current) { closing.current = false; return; }
      if (!item) {
        const skipped = skippedMarker.current;
        skippedMarker.current = false;
        if (location.href === listUrl && history.state?.shougDetail) {
          const saved = previous.current;
          previous.current = undefined;
          const row = saved && rows?.find(candidate => candidate.id === saved.id);
          if (row && saved?.entry.target.isConnected && !dialogOpen()) {
            setEntry({ ...saved.entry, revision:row.revision });
            setItem(row);
          } else {
            // A refresh or modal invalidated the row. Crossing this marker
            // in either direction must not reset the current page or filters.
            skippedMarker.current = true;
          }
          return;
        }
        if (!skipped || location.href !== listUrl) restoreFilters();
        return;
      }
      if (dialogOpen()) {
        // A nested workflow (for example a rule editor) owns dismissal.
        // Keep its draft and its own confirmation policy intact.
        history.pushState({ shougDetail: true }, '', location.href);
        return;
      }
      if (guard.current.busy || guard.current.dirty) {
        history.pushState({ shougDetail: true }, '', location.href);
        guardLeave(() => close());
      } else clear(true);
    }
    function escape(event: KeyboardEvent) {
      if (!item || event.key !== 'Escape' || event.defaultPrevented || event.isComposing || leave ||
          dialogOpen()) return;
      guardLeave(() => close());
    }
    function unload(event: BeforeUnloadEvent) {
      if (guard.current.dirty || guard.current.busy) event.preventDefault();
    }
    window.addEventListener('popstate', back);
    window.addEventListener('keydown', escape);
    if (item) window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('popstate', back);
      window.removeEventListener('keydown', escape);
      window.removeEventListener('beforeunload', unload);
    };
  });

  function trapTab(event: ReactKeyboardEvent<HTMLElement>) {
    const root = pane.current;
    if (event.key !== 'Tab' || !modal || !root || !root.contains(event.target as Node)) return;
    const stops = [...root.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, summary')]
      .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
    const first = stops[0];
    const last = stops.at(-1);
    if (!first || !last) return;
    if (event.shiftKey && (event.target === root || event.target === first)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && event.target === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function cancel() {
    leave?.cancel?.();
    setLeave(undefined);
  }
  const confirmation = leave && <Dialog open onClose={cancel} aria-labelledby="discard-title">
    <DialogTitle id="discard-title">変更を破棄しますか？</DialogTitle>
    <DialogContent>リンクの変更はまだ保存されていません。</DialogContent>
    <DialogActions>
      <Button autoFocus onClick={cancel}>編集を続ける</Button>
      <Button color="error" onClick={() => { setLeave(undefined); leave.proceed(); }}>破棄する</Button>
    </DialogActions>
  </Dialog>;

  return { item, setItem, editorKey, fromCreation, guard, modal, pane, open, close, trapTab, navigate, confirmation, guardLeave };
}
