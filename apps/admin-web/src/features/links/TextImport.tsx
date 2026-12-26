import { useRef, useState } from 'react';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { parseDestination, parseShortUrl, type CreateLink } from './quick-create/model.ts';

type Row = {
  line:number;
  url:string;
  key:string;
  state:'ready'|'duplicate'|'invalid'|'retry'|'created';
  result?:string;
};
const labels = {ready:'登録予定',duplicate:'入力内で重複',invalid:'無効',retry:'要再試行',created:'作成済み'};
const eligible = (row:Row) => row.state==='ready'||row.state==='retry';

function preview(text:string):Row[] {
  const seen=new Set<string>();
  return text.split(/\r\n?|\n/).flatMap((input,index):Row[]=>{
    if (!input.trim()) return [];
    const parsed=parseDestination(input);
    const url=parsed ? new URL(parsed).href : '';
    const state=!url ? 'invalid' : seen.has(url) ? 'duplicate' : 'ready';
    seen.add(url);
    return [{line:index+1,url,state,key:crypto.randomUUID()}];
  });
}

export function TextImport({createLink,onChange}:{createLink:CreateLink;onChange:()=>void}) {
  const [text,setText]=useState('');
  const [rows,setRows]=useState<Row[]>([]);
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const running=useRef(false);
  const started=useRef<number|null>(null);
  const remaining=rows.filter(eligible).length;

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
        if (Date.now()-started.current>=23*3600000) {
          setNotice('再試行期限を過ぎました。一覧で登録状況を確認してください。');
          return;
        }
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
      <Typography variant="body2">1行に1件、最大20件。入力内の重複だけを除外し、新しい公開URLを作成します。再読み込みすると再試行情報が失われます。</Typography>
      {!rows.length ? <>
        <TextField label="登録するURL" multiline minRows={4} maxRows={10} value={text}
          slotProps={{htmlInput:{spellCheck:false}}}
          onChange={e=>setText(e.target.value)} />
        <Button onClick={()=>{
          if (text.length>82000) return setNotice("入力は82,000文字以内にしてください。");
          const items=preview(text);
          if (!items.length || items.length>20) return setNotice('空行を除き1〜20件で入力してください。');
          setRows(items);
          setNotice('');
        }}>登録内容を確認</Button>
      </> : <>
        {rows.map(row=><Typography key={row.key} variant="body2">
          {row.line}行目・{labels[row.state]}　{row.result ?? row.url.split(/[?#]/)[0]}
        </Typography>)}
        {remaining>0 && <Button variant="contained" disabled={busy} onClick={submit}>
          {busy?'登録中…':started.current?'残りを再試行':remaining+'件を公開登録'}
        </Button>}
        <Button disabled={busy} onClick={()=>{
          if (started.current && remaining && !window.confirm('再試行情報を破棄しますか？ 再登録すると重複する場合があります。')) return;
          if (started.current) setText('');
          started.current=null;
          setRows([]);
          setNotice('');
        }}>{started.current?'結果を閉じる':'入力に戻る'}</Button>
      </>}
      {notice && <Typography role="status">{notice}</Typography>}
    </Stack>
  </details>;
}
