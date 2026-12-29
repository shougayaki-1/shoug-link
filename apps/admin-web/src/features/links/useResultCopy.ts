import { useCallback, useRef, useState } from 'react';

// A creation or duplication receipt owns its copy feedback. A failed write
// leaves the verified short URL available for a manual copy in the same view.
export function useResultCopy(writeClipboard?: (text:string) => Promise<void>) {
  const [copyState, setCopyState] = useState<'idle' | 'copying' | 'copied' | 'failed'>('idle');
  const copying = useRef(false);
  const output = useRef<HTMLInputElement>(null);
  const clearCopy = useCallback(() => setCopyState('idle'), []);

  async function copy(url: string) {
    if (copying.current) return;
    copying.current = true;
    setCopyState('copying');
    try {
      if (writeClipboard) await writeClipboard(url);
      else await navigator.clipboard.writeText(url);
      setCopyState('copied');
    } catch {
      setCopyState('failed');
      output.current?.focus();
      output.current?.select();
    } finally {
      copying.current = false;
    }
  }
  return { copy, output, copying, copyState, clearCopy };
}
