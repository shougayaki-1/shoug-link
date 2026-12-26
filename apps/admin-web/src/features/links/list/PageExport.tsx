import { useState } from 'react';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { downloadPageExport, type PageExportFormat } from './page-export.ts';
import type { ListItem } from './model.ts';

export function PageExport({ items, selected }: { selected:boolean; items: readonly ListItem[] }) {
  const [message, setMessage] = useState('');
  function save(format: PageExportFormat) {
    try {
      downloadPageExport(items, format, selected);
      setMessage('ダウンロードを開始しました。');
    } catch {
      setMessage('ダウンロードを開始できませんでした。ブラウザの設定を確認してください。');
    }
  }
  if (!items.length) return null;
  return (
    <Stack component="section" aria-label="現在のページのエクスポート" spacing={0.5} sx={{ mt: 2 }}>
      <Typography variant="subtitle2">{selected?'選択したリンク':'現在のページ'}を保存（{items.length}件）</Typography>
      <Typography variant="body2" color="text.secondary">
        転送先の完全なURL（クエリ・フラグメントを含む）と説明が入ります。共有先に注意してください。
      </Typography>
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
        <Button variant="outlined" color="inherit" sx={{ minHeight: 48 }} onClick={() => save('csv')}>CSVを保存</Button>
        <Button variant="outlined" color="inherit" sx={{ minHeight: 48 }} onClick={() => save('json')}>JSONを保存</Button>
      </Stack>
      <Typography role="status" variant="body2">{message}</Typography>
    </Stack>
  );
}
