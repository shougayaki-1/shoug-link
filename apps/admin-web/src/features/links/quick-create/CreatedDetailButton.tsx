import { useLayoutEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import { listError } from '../list/model.ts';
import type { CreatedLink } from './model.ts';
import type { OpenCreated } from './created-detail.ts';

export function CreatedDetailButton({ receipt, open }: { receipt: CreatedLink; open: OpenCreated }) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  function cancel() {
    request.current?.abort();
    request.current = null;
    setBusy(false);
  }
  useLayoutEffect(() => {
    window.addEventListener('popstate', cancel);
    return () => {
      window.removeEventListener('popstate', cancel);
      request.current?.abort();
    };
  }, []);

  async function show(button: HTMLButtonElement) {
    if (request.current) return;
    // A touch or WebKit click doesn't always focus a button. Moving on to
    // another task must cancel the read before it can steal focus or a draft.
    button.focus({ preventScroll: true });
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      const message = await open(receipt, button, controller.signal);
      if (!controller.signal.aborted) setError(message);
    } catch (failure) {
      if (!controller.signal.aborted) setError(listError(failure, '詳細を取得できませんでした。「詳細を開く」で再試行できます。'));
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  return <>
    <Button type="button" variant="outlined" aria-label="詳細を開く" aria-busy={busy} aria-disabled={busy}
      onBlur={cancel} onClick={event => show(event.currentTarget)}
      onKeyDown={event => {
        if (event.key === 'Escape' && request.current) { event.preventDefault(); cancel(); }
      }}>{busy ? '取得中…' : '詳細を開く'}</Button>
    {error && <p role="alert">{error}</p>}
  </>;
}
