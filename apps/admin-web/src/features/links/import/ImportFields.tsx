import { useState } from 'react';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { preview, type ImportFormat, type Row } from './model.ts';

export const emptyDraft = { format:'text' as ImportFormat, text:'', includeTitle:false };

export function ImportFields({ draft, change, review, disabled = false }: {
  disabled?: boolean;
  draft: typeof emptyDraft;
  change: (value: typeof emptyDraft) => void;
  review: (rows: Row[]) => void;
}) {
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState('');
  const [fileError, setFileError] = useState(false);
  const [split, setSplit] = useState<{ draft:typeof emptyDraft; count:number }>();
  const count = split?.draft === draft ? split.count : undefined;
  const { text, format, includeTitle } = draft;

  async function readFile(file: File) {
    // Keep the draft visible if this file fails. Never carry it into the
    // public preview as if it were the newly selected file.
    setFileError(true);
    setSplit(undefined);
    if (file.size > 328000) return setNotice('ファイルは328KB以内にしてください。');
    setReading(true);
    setNotice('');
    try {
      const content = new TextDecoder('utf-8', { fatal:true }).decode(await file.arrayBuffer());
      if (content.length > 82000) return setNotice('入力は82,000文字以内にしてください。');
      const extension = file.name.split('.').at(-1)?.toLowerCase();
      change({ text:content, format:extension==='json' || extension==='csv' ? extension : 'text', includeTitle:false });
      setFileError(false);
    } catch {
      setNotice('ファイルを読み込めませんでした。UTF-8のファイルを選んでください。');
    } finally {
      setReading(false);
    }
  }

  return <>
    <Typography variant="body2">転送先URLを最大1,000件、82,000文字まで読み込み、20件ずつ確認して公開する行を選べます。</Typography>
    <label>ファイルを開く（UTF-8）
      <input type="file" accept=".csv,.json,.txt" disabled={reading} style={{ display:'block',maxWidth:'100%',minHeight:48 }}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void readFile(file);
        }} />
    </label>
    <label>入力形式　<select disabled={reading} value={format} style={{ minHeight:48,font:'inherit' }}
      onChange={event => {
        change({ ...draft, format:event.target.value as ImportFormat, includeTitle:false });
        if (!fileError) setNotice('');
      }}>
      <option value="text">URL（1行1件）</option>
      <option value="csv">CSV</option>
      <option value="json">JSON</option>
    </select></label>
    {format !== 'text' && <div>
      <Typography variant="body2">
        {format==='csv' ? 'destinationUrl列を含むCSV' : 'URLの配列または書き出したJSON'}を貼り付けてください。
        停止・削除済みや公開期間付きの行は除外します。
      </Typography>
      <FormControlLabel sx={{ mx:0,minHeight:48 }} label="名前（title）も取り込む" control={
        <Checkbox disabled={reading} checked={includeTitle} onChange={e => change({ ...draft,includeTitle:e.target.checked })} />
      } />
      {format==='csv' && includeTitle && <Typography variant="body2" color="text.secondary">
        数式対策で付けた先頭の「'」も名前に残ります。元の文字列を使うにはJSONを選んでください。
      </Typography>}
    </div>}
    <TextField label="登録するURL" disabled={reading} multiline minRows={4} maxRows={10} value={text}
      slotProps={{ htmlInput:{ spellCheck:false,autoCapitalize:'none',autoComplete:'off' } }}
      onChange={e => { change({ ...draft,text:e.target.value }); setNotice(''); setFileError(false); }} />
    {notice && <Typography role="alert" color="error">{notice}
      {fileError && ' 別のファイルを選ぶか、入力欄を編集してください。'}
    </Typography>}
    {count && <Typography role="status" variant="body2">全{count}件です。入力全体で重複を除きます。次の範囲を自動で公開することはありません。</Typography>}
    <Button variant="contained" disabled={reading || fileError || disabled} onClick={() => {
      if (text.length > 82000) return setNotice('入力は82,000文字以内にしてください。');
      const items = preview(text,format,includeTitle,!!count);
      if (!items.length) return setNotice('転送先URLを1件以上入力してください。');
      if (items[0]?.splitCount) return setSplit({ draft, count:items[0].splitCount });
      review(items);
    }}>{count ? '20件ずつ確認' : '登録内容を確認'}</Button>
  </>;
}
