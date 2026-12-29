import { useCallback, useEffect, useRef, useState } from 'react';
import { scanError } from './scan-pages.ts';

type State<T> =
  | { phase: 'idle' }
  | { phase: 'reading'; count: number }
  | { phase: 'error'; message: string }
  | { phase: 'complete'; result: T };

export function useLinkScan<T>() {
  const current = useRef<AbortController | null>(null);
  const [state, setState] = useState<State<T>>({ phase:'idle' });
  useEffect(() => () => current.current?.abort(), []);
  const cancel = useCallback(() => {
    current.current?.abort();
    current.current = null;
    setState({ phase:'idle' });
  }, []);
  async function start(
    read: (signal: AbortSignal, progress: (count: number) => void) => Promise<T>,
    denied: () => void,
  ) {
    if (current.current) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setState({ phase:'reading', count:0 });
    try {
      const result = await read(signal, count => {
        if (!signal.aborted) setState({ phase:'reading', count });
      });
      if (!signal.aborted) setState({ phase:'complete', result });
    } catch (error) {
      if (signal.aborted) return;
      setState({ phase:'error', message:scanError(error) });
      if (error && typeof error === 'object' && 'status' in error &&
          (error.status === 401 || error.status === 403)) denied();
    } finally {
      if (current.current === controller) current.current = null;
    }
  }
  return { state, start, cancel };
}
