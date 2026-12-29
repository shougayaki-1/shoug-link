import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { LinkAlias } from '@shoug-link/admin-contract/links';
import type { ListItem } from '../list/model.ts';
import { publicationAt } from '../list/PublicationStatus.tsx';
import { QrComposer } from '../qr/ShortUrlQr.tsx';
import { AliasFailure, confirmAliasQr, notices, type AliasData } from './requests.ts';

export function AliasQr({ item, data, alias, invalidate }: {
  item:ListItem; data:AliasData; alias:LinkAlias; invalidate:(reason:keyof typeof notices)=>void;
}) {
  const [ready,setReady] = useState(false);
  const [error,setError] = useState('');
  const warning = useRef<HTMLDivElement>(null);
  // The activated download button disappears on a failed check. Keep the
  // keyboard in this dialog so Escape still returns to the original row.
  useLayoutEffect(()=>{ warning.current?.focus(); }, [error]);
  const verify = useCallback(async (signal:AbortSignal) => {
    try {
      await confirmAliasQr(item.id, item.shortUrl, data, alias, import.meta.env.VITE_STRICT_LIMITS_ENABLED === 'true',
        AbortSignal.any([signal, AbortSignal.timeout(15000)]));
      if (signal.aborted) return false;
      if (publicationAt(item, Date.now()).state !== 'active') throw new AliasFailure('stale');
      setReady(true);
      return true;
    } catch (reason) {
      if (!signal.aborted) {
        const failure = reason instanceof AliasFailure ? reason.reason : 'load';
        // A changed reservation or lost access also invalidates the controls
        // behind this view. A consumed counter is independent of the alias.
        if (failure !== 'exhausted' && failure !== 'wait') invalidate(failure);
        setError(failure === 'stale'
          ? '別名URLの登録状態が一致しません。別名の管理を閉じ、リンク一覧を再読み込みしてください。'
          : notices[failure]);
      }
      return false;
    }
  }, [item,data,alias,invalidate]);
  useEffect(()=>{
    const controller = new AbortController();
    void verify(controller.signal);
    return ()=>controller.abort();
  }, [verify]);

  return <Stack spacing={1.5}>
    <Typography dir="ltr" sx={{ fontFamily:'monospace', overflowWrap:'anywhere' }}>{alias.shortUrl}</Typography>
    {error ? <Alert severity="warning" ref={warning} tabIndex={-1}>{error}</Alert> : !ready
      ? <Typography role="status">別名URLの登録状態を確認中…</Typography> : <>
        <Typography variant="body2" color="text.secondary">
          QR経由の利用を区別するには、この別名をQRコードだけで配布してください。
        </Typography>
        <QrComposer shortUrl={alias.shortUrl} beforeDownload={verify} />
      </>}
  </Stack>;
}
