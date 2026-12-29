import { useEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import Snackbar from '@mui/material/Snackbar';
import { LinkQrDialog } from '../qr/ShortUrlQr.tsx';
import { PublicationNotice, usePublicationWarning, type Publication } from './PublicationStatus.tsx';

// Keep the destination, title and notes out of the sharing dialogs.
type ShareTarget = Publication & { shortUrl: string };
function shareTarget({ shortUrl, status, startsAt, expiresAt }: ShareTarget): ShareTarget {
  return { shortUrl, status, startsAt, expiresAt };
}

export function useLinkFeedback(writeClipboard?: (text: string) => Promise<void>) {
  const [message, setMessage] = useState<string | Publication>('');
  const [manual, setManual] = useState<ShareTarget>();
  const [qr, setQr] = useState<ShareTarget>();
  const warning = usePublicationWarning(typeof message === 'string' ? manual : message);
  const copying = useRef(false);
  const output = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (manual) {
      output.current?.focus();
      output.current?.select();
    }
  }, [manual]);

  async function copy(item: ShareTarget) {
    if (copying.current) return;
    copying.current = true;
    setMessage('');
    try {
      if (writeClipboard) await writeClipboard(item.shortUrl);
      else await navigator.clipboard.writeText(item.shortUrl);
      setMessage(shareTarget(item));
    } catch {
      setManual(shareTarget(item));
    } finally {
      copying.current = false;
    }
  }

  const feedback = <>
    <Snackbar className="sl-toast" open={!!message} autoHideDuration={warning ? 6000 : 2400}
      onClose={() => setMessage('')} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
      <div role="status">{typeof message === 'string' ? message : <><span>コピーしました。</span>{warning}</>}</div>
    </Snackbar>
    {qr && <LinkQrDialog shortUrl={qr.shortUrl} publication={qr} close={() => setQr(undefined)} />}
    {manual && <Dialog open onClose={() => setManual(undefined)} fullWidth maxWidth="xs"
      aria-labelledby="manual-copy" aria-describedby={warning ? 'manual-warning' : undefined}>
      <DialogTitle id="manual-copy">短縮URLを手動でコピーしてください</DialogTitle>
      <DialogContent>
        <PublicationNotice id="manual-warning" warning={warning} />
        <TextField label="短縮URL" fullWidth value={manual.shortUrl} inputRef={output} margin="dense" autoFocus
          onFocus={event => event.target.select()} slotProps={{ input: { readOnly: true } }} />
      </DialogContent>
      <DialogActions><Button onClick={() => setManual(undefined)}>閉じる</Button></DialogActions>
    </Dialog>}
  </>;
  return { copy, notify: setMessage, qr: (item: ShareTarget) => setQr(shareTarget(item)), feedback };
}
