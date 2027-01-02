import { useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import type { ListLinks } from '../list/model.ts';
import type { useLinkScan } from '../list/useLinkScan.ts';
import { ImportRows } from './ImportRows.tsx';
import { useImportActionsReady } from './useImportActionsReady.ts';
import { matchDestinations, selectRows, type Matches } from './matches.ts';
import type { Row } from './model.ts';

export type PriorSelection = { skippedLines: Set<number>; requested: boolean };
export function ImportSelection({ rows, offset, later, scan, creating, listLinks, prior, back, submit, denied }: {
  rows: Row[]; offset: number; later: Row[]; scan: ReturnType<typeof useLinkScan<Matches>>;
  creating: boolean; listLinks?: ListLinks;
  prior?: PriorSelection; back: (choices:PriorSelection) => void; submit: (rows:Row[], checked:boolean) => void; denied: () => void;
}) {
  const [excluded, setExcluded] = useState(() => new Set(rows.filter(
    row => prior?.skippedLines.has(row.line),
  ).map(row => row.key)));
  const [requested, setRequested] = useState(prior?.requested ?? false);
  const settled = useImportActionsReady(scan.state);
  const { state, start, cancel } = scan;
  const grouped = offset > 0 || later.length > 0;
  const reading = state.phase === 'reading';
  const matches = state.phase === 'complete' ? state.result : undefined;
  // A stale, cancelled or failed re-check must not silently reselect a row
  // the user already saw excluded. They can choose it again after resetting.
  useEffect(() => {
    if (matches?.size) setExcluded(previous => new Set([...previous,...matches.keys()]));
  }, [matches]);
  const locked = requested && !matches;
  const candidates = rows.filter(row => row.state === 'ready').length;
  const selected = selectRows(rows,excluded,matches);
  const existing = selected.filter(row => row.state === 'existing').length;
  const count = selected.filter(row => row.state === 'ready').length;
  const selectable = candidates - existing;
  const fromExport = selected.some(row => row.state === 'ready' && row.fromExport);

  function toggle(key:string) {
    const next = new Set(excluded);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setExcluded(next);
  }
  function selectRange() {
    const next = new Set(excluded);
    for (const row of selected) {
      if (row.state !== 'ready' && row.state !== 'skipped') continue;
      if (count === selectable) next.add(row.key);
      else next.delete(row.key);
    }
    setExcluded(next);
  }
  function readAll() {
    if (creating || !listLinks) return;
    setRequested(true);
    // One list scan serves the entire unprocessed part of the input. Only
    // rows visible in this range can ever enter the submission queue.
    void start((signal, progress) => matchDestinations(listLinks,[...rows,...later],signal,progress),denied);
  }

  return <>
    <Stack component="section" aria-label="公開する転送先" tabIndex={0} spacing={1.25}
      sx={{ overflowY:'auto', overscrollBehavior:'contain', minHeight:112, px:0.5 }}>
      <Typography variant="subtitle1" component="h3">登録する行を選択</Typography>
      {grouped && <Typography variant="body2">全{offset+rows.length+later.length}件のうち、{offset+1}〜{offset+rows.length}件目だけを確認します。</Typography>}
      <Typography variant="body2">省略部分を含むURLで新しいリンクを公開します。元の短縮名・保護・回数制限・分類は引き継ぎません。指定した保存先に登録します。</Typography>
      {listLinks && candidates > 0 && <Stack spacing={1}>
        {!matches && <Typography variant="body2" color="text.secondary">
          ゴミ箱以外の最大10,000件と照合し、URL全体が一致する行を除外できます。
        </Typography>}
        {reading && <Typography role="status">登録済みの転送先を確認中… {state.count}件</Typography>}
        {state.phase==='error' && <Typography role="alert" color="error">{state.message} 照合は完了していません。</Typography>}
        {requested && state.phase==='idle' && <Typography role="status">照合が必要です。もう一度確認してください。</Typography>}
        {matches && <Typography role="status" variant="body2">照合完了・登録済みの{existing}件を除外しました。
          {grouped && ' 表示中の範囲の件数です。'}
        </Typography>}
        <Stack direction={{ xs:'column', sm:'row' }} sx={{ gap:0.5 }}>
          <Button variant="outlined" sx={{ flexGrow:1 }} disabled={creating} onClick={reading ? cancel : readAll}>
            {reading ? '確認を中止' : requested ? '登録済みの転送先を再確認' : '登録済みの転送先を確認'}
          </Button>
          {requested && !reading && <Button onClick={() => {
            setRequested(false);
            cancel();
          }}>照合なしに戻る</Button>}
        </Stack>
      </Stack>}
      {selectable > 1 && <Button disabled={locked} onClick={selectRange}>
        {count === selectable ? 'この範囲の選択をすべて解除' : 'この範囲の候補をすべて選択'}
      </Button>}
      <ImportRows rows={selected} toggle={toggle} locked={locked} />
    </Stack>
    <Stack spacing={1} sx={{ borderTop:1, borderColor:'divider', pt:1.25, flexShrink:0 }}>
      <Typography variant="body2" role="status">
        {creating ? '単体の短縮が終わると照合・登録できます。' :
          locked && candidates ? '照合が終わるまで登録できません。' : rows.length+'件中'+(rows.length-count)+'件を除外'}
        {!creating && !requested && candidates > 0 && '・登録済み未確認'}
      </Typography>
      <Stack direction="row" sx={{ flexWrap:'wrap',justifyContent:'space-between',gap:1 }}>
        <Button disabled={!settled} onClick={() => back({ requested, skippedLines:new Set(selected.filter(
          row => row.state==='skipped' || row.state==='existing',
        ).map(row => row.line)) })}>{offset ? 'ここで終了' : '入力に戻る'}</Button>
        {grouped && !count ? <Button variant="outlined" disabled={!settled || creating || reading || (locked && candidates>0)}
          onClick={() => submit(selected, requested)}>この範囲を除外</Button>
          : candidates > 0 && <Button variant="contained" disabled={!settled || creating || !count || locked}
          onClick={() => submit(selected, !!matches)}>{fromExport && '保護なしで'}{count}件を公開登録</Button>}
      </Stack>
    </Stack>
  </>;
}
