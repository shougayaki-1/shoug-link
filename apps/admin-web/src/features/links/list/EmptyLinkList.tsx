import Button from '@mui/material/Button';
import type { ListQuery } from './model.ts';
import { clearEmptyFilters, emptyListState } from './empty-state.ts';

/** Read-only next steps for a successfully loaded, empty page. */
export function EmptyLinkList({ filters, hasEarlier, hasLater, apply, first, focusCreate }: {
  filters: ListQuery; hasEarlier: boolean; hasLater: boolean;
  apply: (query: ListQuery) => void; first: () => void; focusCreate?: () => void;
}) {
  const view = emptyListState(filters, hasEarlier, hasLater, !!focusCreate);
  return <div className="sl-empty sl-empty-guided">
    <p role="status">{view.title}</p>
    <p className="sl-empty-guidance">{view.note}</p>
    <div className="sl-empty-actions">
      {view.first && <Button variant="outlined" onClick={first}>先頭のページへ</Button>}
      {view.clearSearch && <Button variant="outlined" onClick={() => apply(clearEmptyFilters(filters, true))}>検索語だけを解除</Button>}
      {view.clearAll && <Button onClick={() => apply(clearEmptyFilters(filters))}>すべてのリンクを表示</Button>}
      {view.focusCreate && <Button variant="outlined" onClick={focusCreate}>URL入力欄へ</Button>}
    </div>
  </div>;
}
