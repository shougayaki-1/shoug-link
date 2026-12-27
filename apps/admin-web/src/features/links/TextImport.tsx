import { useRef, useState } from 'react';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { preview, type ImportFormat, type Row } from './import/model.ts';
import { markCreateReview } from './quick-create/review.ts';
import { canRetryCreate, parseShortUrl, type CreateLink } from './quick-create/model.ts';

const labels = {ready:'登録予定',duplicate:'入力内で重複',invalid:'無効',retry:'要再試行',created:'作成済み'};
const eligible = (row:Row) => row.state==='ready'||row.state==='retry';

export function TextImport({createLink,onChange}:{createLink:CreateLink;onChange:()=>void}) {
  const [format,setFormat]=useState<ImportFormat>('text');
  const [text,setText]=useState('');
  const [rows,setRows]=useState<Row[]>([]);
  const [notice,setNotice]=useState('');
  const [reading,setReading]=useState(false);
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const started=useRef<number|null>(null);
  const remaining=rows.filter(eligible).length;

  async function readFile(file:File) {
    if (file.size>328000) return setNotice('ファイルは328KB以内にしてください。');
    setReading(true);
    setNotice('');
    setText('');
    try {
      const content=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
      if (content.length>82000) return setNotice('入力は82,000文字以内にしてください。');
      const extension=file.name.split('.').at(-1)?.toLowerCase();
      setFormat(extension==='json'||extension==='csv'?extension:'text');
      setText(content);
    } catch {
      setNotice('ファイルを読み込めませんでした。UTF-8のファイルを選んでください。');
    } finally {
      setReading(false);
    }
  }

  async function submit() {
    if (running.current || !remaining) return;
    if (!navigator.onLine) return setNotice('接続を確認してから再試行してください。');
    started.current ??= Date.now();
    running.current=true;
    setBusy(true);
    let changed=false;
    const next=[...rows];
    try {
      for (const [i,row] of rows.entries()) {
        if (!eligible(row)) continue;
        if (!canRetryCreate(started.current, Date.now())) {
          setNotice('再試行期限を過ぎました。一覧で登録状況を確認してください。');
          return;
        }
        // Keep the reminder across partial success until every row is settled.
        markCreateReview(true, 'import');
        const outcome=await createLink({destinationUrl:row.url,idempotencyKey:row.key})
          .catch(()=>({kind:'unknown'} as const));
        const result=outcome.kind==='created' && parseShortUrl(outcome.shortUrl);
        if (result) {
          changed=true;
          next[i]={...row,state:'created',result};
        } else if (outcome.kind==='rejected' && outcome.reason==='invalid' && row.state==='ready') {
          next[i]={...row,state:'invalid'};
        } else {
          next[i]={...row,state:'retry'};
          setRows([...next]);
          setNotice('登録を中断しました。ログイン状態と接続を確認し、同じ操作として再試行してください。');
          return;
        }
        setRows([...next]);
      }
      markCreateReview(false, 'import');
      setNotice('処理が完了しました。行ごとの結果を確認してください。');
    } finally {
      running.current=false;
      setBusy(false);
      if (changed) onChange();
    }
  }

  return <details style={{minWidth:0}}>
    <summary style={{cursor:'pointer',lineHeight:'48px'}}>URLをまとめて登録</summary>
    <Stack spacing={2} sx={{p:1,overflowWrap:'anywhere'}}>
      <Typography variant="body2">最大20件。転送先URLだけを取り込みます。入力内の重複だけを除外し、新しい公開URLを作成します。再読み込みすると再試行情報が失われます。</Typography>
      {!rows.length ? <>
        <label>ファイルを開く（UTF-8）
          <input type="file" accept=".csv,.json,.txt" disabled={reading} style={{display:'block',maxWidth:'100%',minHeight:48}}
            onChange={event=>{
              const file=event.target.files?.[0];
              event.target.value='';
              if (file) void readFile(file);
            }} />
        </label>
        <label>入力形式　<select disabled={reading} value={format} style={{minHeight:48,font:'inherit'}}
          onChange={event=>{setFormat(event.target.value as ImportFormat);setNotice('');}}>
          <option value="text">URL（1行1件）</option>
          <option value="csv">CSV</option>
          <option value="json">JSON</option>
        </select></label>
        {format!=='text' && <Typography variant="body2">
          {format==='csv'?'destinationUrl列を含むCSV':'URLの配列または書き出したJSON'}を貼り付けてください。停止・削除済みや公開期間付きの行は除外します。
        </Typography>}
        <TextField label="登録するURL" disabled={reading} multiline minRows={4} maxRows={10} value={text}
          slotProps={{htmlInput:{spellCheck:false}}}
          onChange={e=>setText(e.target.value)} />
        <Button disabled={reading} onClick={()=>{
          if (text.length>82000) return setNotice("入力は82,000文字以内にしてください。");
          const items=preview(text,format);
          if (!items.length || items.length>20) return setNotice('空行を除き1〜20件で入力してください。');
          setRows(items);
          setNotice('');
        }}>登録内容を確認</Button>
      </> : <>
        {rows.map(row=><Typography key={row.key} variant="body2">
          {row.line}行目・{labels[row.state]}　{row.result ?? row.reason ?? row.url.split(/[?#]/)[0]}
        </Typography>)}
        {remaining>0 && <Button variant="contained" disabled={busy} onClick={submit}>
          {busy?'登録中…':started.current?'残りを再試行':remaining+'件を公開登録'}
        </Button>}
        <Button disabled={busy} onClick={()=>{
          if (started.current && remaining && !window.confirm('一覧で登録状況を確認しましたか？ 再試行情報を破棄すると、再登録時に重複する場合があります。')) return;
          if (started.current) {
            markCreateReview(false, 'import');
            setText('');
          }
          started.current=null;
          setRows([]);
          setNotice('');
        }}>{started.current?'結果を閉じる':'入力に戻る'}</Button>
      </>}
      {notice && <Typography role="status">{notice}</Typography>}
    </Stack>
  </details>;
}
