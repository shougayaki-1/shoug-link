import type { ListLinks } from '../list/model.ts';
import { scanPages } from '../list/scan-pages.ts';
import type { Row } from './model.ts';

export type Matches = Map<string, { active: number; paused: number }>;

export async function matchDestinations(
  list: ListLinks, rows: readonly Row[], signal: AbortSignal, progress: (count: number) => void,
) {
  const candidates = new Map(rows.filter(row => row.state === 'ready' || row.state === 'retry').map(row => [row.url, row.key]));
  const matches: Matches = new Map();
  // No imported destination is sent as a search term. Compare the entire URL,
  // including query and fragment, against the non-trash list in this tab.
  await scanPages(list, {}, signal, (page, count) => {
    for (const item of page) {
      const key = candidates.get(new URL(item.destinationUrl).href);
      if (!key || item.status === 'deleted') continue;
      const total = matches.get(key) ?? { active:0, paused:0 };
      total[item.status]++;
      matches.set(key, total);
    }
    progress(count);
  });
  return matches;
}

export function selectRows(rows: readonly Row[], excluded: Set<string>, matches?: Matches): Row[] {
  return rows.map(row => {
    if (row.state !== 'ready') return row;
    const existing = matches?.get(row.key);
    if (existing) return { ...row, state:'existing',
      reason:'公開設定 ' + existing.active + '件・停止中 ' + existing.paused + '件' };
    return excluded.has(row.key) ? { ...row, state:'skipped' } : row;
  });
}
