import { useState } from 'react';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { ImportRows } from './ImportRows.tsx';
import { batchSize, type Row } from './model.ts';

export function ImportResults({ rows, current }: { rows:Row[]; current?:string }) {
  const [filter,setFilter] = useState<'all'|'created'|'remaining'|'excluded'>('all');
  const selected = current || filter==='all' ? rows : rows.filter(row=>filter==='created' ? row.state==='created'
    : filter==='remaining' ? row.state==='ready' || row.state==='retry'
    : row.state!=='created' && row.state!=='ready' && row.state!=='retry');
  const count = Math.max(1,Math.ceil(selected.length / batchSize));
  const [chosen, setPage] = useState<number>();
  const page = current ? Math.max(0,Math.floor(rows.findIndex(row=>row.key===current)/batchSize))
    : Math.min(chosen ?? count-1,count-1);
  const start = page * batchSize;
  return <>
    {!current && <Stack spacing={1}>
      <label>結果を絞り込む　<select value={filter} style={{minHeight:48,font:'inherit'}}
        onChange={event=>{setFilter(event.target.value as typeof filter);setPage(0);}}>
        <option value="all">すべて</option>
        <option value="created">作成済みの行</option>
        <option value="remaining">未確認・未送信の行</option>
        <option value="excluded">除外・無効の行</option>
      </select></label>
      {filter!=='all' && <Typography variant="body2" role="status">{rows.length}件中 {selected.length}件を表示</Typography>}
      {count>1 && <Stack direction="row" sx={{flexWrap:'wrap',gap:1,alignItems:'center'}}>
        <label>結果の表示範囲　<select value={page} style={{minHeight:48,font:'inherit'}} onChange={event=>setPage(Number(event.target.value))}>
          {Array.from({length:count},(_,i)=><option key={i} value={i}>
            {i*batchSize+1}〜{Math.min((i+1)*batchSize,selected.length)}件目
          </option>)}
        </select></label>
        <Button disabled={page===0} onClick={()=>setPage(page-1)}>前の結果</Button>
        <Button disabled={page+1===count} onClick={()=>setPage(page+1)}>次の結果</Button>
      </Stack>}
      {!selected.length && <Typography variant="body2">この条件に該当する行はありません。</Typography>}
    </Stack>}
    <ImportRows rows={selected.slice(start,start+batchSize)} current={current} />
  </>;
}
