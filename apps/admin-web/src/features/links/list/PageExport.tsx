import { useState } from 'react';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { downloadPageExport, readMatchingLinks, type ExportItem, type PageExportFormat } from './page-export.ts';
import type { ListItem, ListLinks, ListQuery } from './model.ts';
import { scanLimit } from './scan-pages.ts';
import { useLinkScan } from './useLinkScan.ts';

type Props = {
  items: readonly ListItem[];
  selected: boolean;
  multiple: boolean;
  filters: ListQuery;
  listLinks: ListLinks;
  denied: () => void;
};

export function PageExport({ items, selected, multiple, filters, listLinks, denied }: Props) {
  const [message, setMessage] = useState('');
  const { state, start, cancel } = useLinkScan<ExportItem[]>();
  const all = state.phase !== 'idle';
  const scope = selected ? 'selection' : all ? 'matching' : 'current-page';
  const rows = state.phase === 'complete' ? state.result : all ? [] : items;
  const label = selected ? '選択したリンク' : all ? '条件に合う全ページ' : '現在のページ';

  function readAll() {
    setMessage('');
    void start((signal, progress) => readMatchingLinks(listLinks, filters, signal, progress), denied);
  }
  function save(format: PageExportFormat) {
    try {
      downloadPageExport(rows, format, scope);
      setMessage('ダウンロードを開始しました。');
    } catch {
      setMessage('ダウンロードを開始できませんでした。ブラウザの設定を確認してください。');
    }
  }
  if (!items.length) return null;
  return (
    <Stack component="section" aria-label={label+'のエクスポート'} spacing={1.5} sx={{ mt: 1 }}>
      {!!rows.length && <Typography variant="subtitle2" role="status">{label}を保存（{rows.length}件）</Typography>}
      <Typography variant="body2" color="text.secondary">
        転送先の完全なURL（クエリ・フラグメントを含む）と説明が入ります。共有先に注意してください。
      </Typography>
      {!!rows.length && <Typography variant="body2" color="text.secondary">
        主URLをリンクごとに1件出力します。別名URLの一覧、履歴、アクセス集計、利用回数は含まれません。
      </Typography>}
      {!!rows.length && <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
        <Button variant="outlined" color="inherit" sx={{ minHeight: 48 }} onClick={() => save('csv')}>CSVを保存</Button>
        <Button variant="outlined" color="inherit" sx={{ minHeight: 48 }} onClick={() => save('json')}>JSONを保存</Button>
      </Stack>}
      {message && <Typography role="status" variant="body2">{message}</Typography>}
      {!selected && multiple && <Stack spacing={1} sx={{ borderTop:1, borderColor:'divider', pt:1.5 }}>
        {!all && <Typography variant="subtitle2">条件に合う全ページ</Typography>}
        <Typography variant="body2" color="text.secondary">
          今の検索・絞り込み・並び順で先頭から再取得します。最大{scanLimit.toLocaleString('ja-JP')}件、元データ16 MiBまで。
          取得中の変更で内容が前後する場合があります。復旧用のバックアップには使えません。
        </Typography>
        {state.phase === 'reading' && <Typography role="status">全ページを取得中… {state.count}件</Typography>}
        {state.phase === 'error' && <Typography role="alert" color="error">
          {state.message} 途中までの結果は破棄しました。
        </Typography>}
        {state.phase === 'complete' && !rows.length && <Typography role="status">現在の条件に合うリンクはありません。</Typography>}
        {state.phase !== 'reading' && <Button variant="outlined" onClick={readAll}>
          {all ? '全ページを再取得' : '全ページを取得'}
        </Button>}
        {all && <Button onClick={() => { cancel(); setMessage(''); }}>
          {state.phase==='reading' ? '取得を中止' : '現在のページに戻る'}
        </Button>}
      </Stack>}
    </Stack>
  );
}
