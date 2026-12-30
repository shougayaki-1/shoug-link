import { useState } from 'react';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import type { Row } from './model.ts';

export function CreatedUrls({ rows, writeClipboard }: {
  rows: Row[]; writeClipboard?: (text:string) => Promise<void>;
}) {
  const [status, setStatus] = useState<'idle'|'writing'|'copied'|'manual'>('idle');
  const urls = rows.flatMap(row => row.state === 'created' && row.result ? [row.result] : []);
  const text = urls.join('\n');
  if (!urls.length) return null;
  async function copy() {
    if (status === 'writing') return;
    setStatus('writing');
    try {
      if (writeClipboard) await writeClipboard(text);
      else await navigator.clipboard.writeText(text);
      setStatus('copied');
    } catch {
      setStatus('manual');
    }
  }
  return <>
    <Typography variant="body2" color="text.secondary">登録時点の短縮URLです。停止・削除など最新の状態は一覧で確認してください。</Typography>
    <Typography variant="body2" color="text.secondary">行の表示範囲・絞り込みとは別に、作成済みの{urls.length}件すべてを入力順でコピーします。</Typography>
    <Button variant="outlined" onClick={copy} disabled={status==='writing'}>短縮URLをコピー（{urls.length}件）</Button>
    {status==='copied' && <Typography role="status">入力順に短縮URLをコピーしました。</Typography>}
    {status==='manual' && <>
      <Typography role="status">コピーできませんでした。短縮URLを選択して手動でコピーしてください。</Typography>
      <TextField label="作成済みの短縮URL" value={text} autoFocus multiline maxRows={6}
        onFocus={event => event.target.select()} slotProps={{ input:{ readOnly:true } }} />
    </>}
  </>;
}
