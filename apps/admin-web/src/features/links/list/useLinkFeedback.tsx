import { useEffect, useRef, useState } from 'react';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import Snackbar from '@mui/material/Snackbar';
import { LinkQrDialog } from '../qr/ShortUrlQr.tsx';

export function useLinkFeedback(writeClipboard?: (text: string) => Promise<void>) {
  const [message, setMessage] = useState('');
  const [manual, setManual] = useState('');
  const [qr, setQr] = useState('');
  const copying = useRef(false);
  const output = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (manual) {
      output.current?.focus();
      output.current?.select();
    }
  }, [manual]);

  async function copy(shortUrl: string) {
    if (copying.current) return;
    copying.current = true;
    setMessage('');
    try {
      if (writeClipboard) await writeClipboard(shortUrl);
      else await navigator.clipboard.writeText(shortUrl);
      setMessage('コピーしました。');
    } catch {
      setManual(shortUrl);
    } finally {
      copying.current = false;
    }
  }

  const feedback = <>
    <Snackbar className="sl-toast" open={!!message} autoHideDuration={2400}
      onClose={() => setMessage('')} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
      <div role="status">{message}</div>
    </Snackbar>
    {qr && <LinkQrDialog shortUrl={qr} close={() => setQr('')} />}
    {manual && <Dialog open onClose={() => setManual('')} fullWidth maxWidth="xs" aria-labelledby="manual-copy">
      <DialogTitle id="manual-copy">短縮URLを手動でコピーしてください</DialogTitle>
      <DialogContent>
        <TextField label="短縮URL" fullWidth value={manual} inputRef={output} margin="dense" autoFocus
          onFocus={event => event.target.select()} slotProps={{ input: { readOnly: true } }} />
      </DialogContent>
      <DialogActions><Button onClick={() => setManual('')}>閉じる</Button></DialogActions>
    </Dialog>}
  </>;
  return { copy, notify: setMessage, qr: setQr, feedback };
}
