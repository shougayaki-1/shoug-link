import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import DialogActions from '@mui/material/DialogActions';
import Button from '@mui/material/Button';
import useMediaQuery from '@mui/material/useMediaQuery';
import type { ListItem } from './model.ts';

type Leave = { proceed: () => void; cancel?: () => void };
export type EditGuard = { dirty: boolean; busy: boolean };

export function useDetail(restoreFilters: () => void) {
  const [item, setItem] = useState<ListItem>();
  const [leave, setLeave] = useState<Leave>();
  const guard = useRef<EditGuard>({ dirty: false, busy: false });
  const opener = useRef<HTMLElement | null>(null);
  const closing = useRef(false);
  const pane = useRef<HTMLElement>(null);
  const overlay = useMediaQuery('(max-width: 1099px)');
  const modal = !!item && overlay;

  function guardLeave(proceed: () => void, cancel?: () => void) {
    if (guard.current.busy) { cancel?.(); return; }
    if (guard.current.dirty) setLeave({ proceed, cancel });
    else proceed();
  }

  function open(next: ListItem, target: HTMLElement) {
    if (next.id === item?.id) { pane.current?.focus({ preventScroll: true }); return; }
    guardLeave(() => {
      // Only store a marker. No URL, link ID or editor fields go into history.
      if (!item) history.pushState({ shougDetail: true }, '', location.href);
      opener.current = target;
      setItem(next);
    });
  }

  function clear(restoreFocus: boolean) {
    setItem(undefined);
    guard.current = { dirty: false, busy: false };
    const target = opener.current;
    const fallback = target?.classList.contains('sl-row-main') ? '.sl-row-main' : '[aria-haspopup="dialog"]';
    opener.current = null;
    if (restoreFocus) requestAnimationFrame(() => {
      if (target?.isConnected && !target.closest('[inert]')) target.focus({ preventScroll: true });
      else {
        const row = document.getElementById('row-' + item?.id);
        (row?.querySelector<HTMLElement>(fallback) ?? document.querySelector<HTMLElement>('.sl-work-heading h1'))?.focus({ preventScroll: true });
      }
    });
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
    if (item) {
      pane.current?.scrollTo(0, 0);
      pane.current?.focus({ preventScroll: true });
    }
  }, [item?.id]);

  useEffect(() => {
    function back() {
      if (closing.current) { closing.current = false; return; }
      if (!item) { restoreFilters(); return; }
      if (document.querySelector('.MuiModal-root:not(.MuiModal-hidden)')) {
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
          document.querySelector('.MuiModal-root:not(.MuiModal-hidden)')) return;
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

  return { item, setItem, guard, modal, pane, open, close, trapTab, navigate, confirmation, guardLeave };
}
