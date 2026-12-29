import { useState } from 'react';
import { ImportRows } from './ImportRows.tsx';
import { batchSize, type Row } from './model.ts';

export function ImportResults({ rows, current }: { rows:Row[]; current?:string }) {
  const count = Math.ceil(rows.length / batchSize);
  const [page, setPage] = useState(count - 1);
  const start = page * batchSize;
  return <>
    {count > 1 && !current && <label>結果の表示範囲　<select value={page}
      style={{ minHeight:48,font:'inherit' }} onChange={event => setPage(Number(event.target.value))}>
      {Array.from({ length:count }, (_,i) => <option key={i} value={i}>
        {i*batchSize+1}〜{Math.min((i+1)*batchSize,rows.length)}件目
      </option>)}
    </select></label>}
    <ImportRows rows={rows.slice(start,start+batchSize)} current={current} />
  </>;
}
