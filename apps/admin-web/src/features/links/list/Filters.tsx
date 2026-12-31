import { useState } from 'react';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import { Icon, IconButton } from '../../../ui/Icon.tsx';
import { Panel } from '../../../ui/Panel.tsx';
import { availableClassification } from '../ClassificationEditor.tsx';
import { ClassificationFilters, useCatalogCreation } from './ClassificationFilters.tsx';
import { isStatus, sortFilter, type ListQuery } from './model.ts';
import type { useClassificationChoices } from './useClassificationChoices.ts';

export const orders = { newest: '新しい順', oldest: '古い順', updated: '更新が新しい順' };
const statuses = { active: '公開設定', paused: '停止中', deleted: 'ごみ箱' };

type Props = { filters: ListQuery; apply: (query: ListQuery) => void };

export function Filters({ filters, apply, classify, clear }: Props & {
  classify: () => void; clear: () => void;
}) {
  const count = Number(!!filters.folderId) + Number(!!filters.favorite) + (filters.tagIds?.split(',').length ?? 0);
  const filtered = filters.q || filters.status || filters.favorite || filters.tagIds || filters.folderId;
  return <div className="sl-filters">
    <label className="sl-filter" data-active={!!filters.status}>
      <span>{filters.status ? statuses[filters.status] : '状態'}<Icon name="down" size={18} /></span>
      <select aria-label="状態" value={filters.status ?? ''} onChange={event => {
        const status = event.target.value;
        apply({ ...filters, status: isStatus(status) ? status : undefined });
      }}>
        <option value="">すべて（ごみ箱を除く）</option>
        <option value="active">公開設定（期間外を含む）</option>
        <option value="paused">停止中</option>
        <option value="deleted">ごみ箱</option>
      </select>
    </label>
    <label className="sl-filter" data-active={!!filters.sort}>
      <span>{filters.sort === 'updated' ? '更新順' : filters.sort ? orders[filters.sort] : '並び替え'}<Icon name="down" size={18} /></span>
      <select aria-label="並び順" value={filters.sort ?? 'newest'}
        onChange={event => apply({ ...filters, sort: sortFilter(event.target.value) })}>
        {Object.entries(orders).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
    </label>
    <button type="button" className="sl-filter sl-filter-more" data-active={!!(filters.folderId || filters.tagIds || filters.favorite)}
      aria-label={count ? '絞り込み（' + count + '条件）' : '絞り込み'} onClick={classify} aria-haspopup="dialog">
      <span><Icon name="filter" size={19} /><span>絞り込み</span>{count > 0 && count}</span>
    </button>
    {filtered && <IconButton icon="close" label="条件を解除" onClick={clear} />}
  </div>;
}

export function FilterPanel({ filters, apply, catalog, close, mode }: Props & {
  catalog: ReturnType<typeof useClassificationChoices>; close: () => void;
  mode?: 'filters' | 'manage';
}) {
  const creation = useCatalogCreation(catalog.invalidate);
  if (!mode) return null;
  return <FilterFields filters={filters} apply={apply} close={close} catalog={catalog}
    creation={creation} managing={mode === 'manage'} />;
}

function FilterFields({ filters, apply, catalog, close, creation, managing }: Props & {
  catalog: ReturnType<typeof useClassificationChoices>; close: () => void;
  creation: ReturnType<typeof useCatalogCreation>; managing: boolean;
}) {
  const [draft, setDraft] = useState(filters);
  const selection = { folderId: draft.folderId, tagIds: draft.tagIds?.split(',') };
  const valid = import.meta.env.VITE_WEB_API_ENABLED !== 'true' || availableClassification(catalog.choices, selection);
  const content = <><div className="sl-filter-options">
      {!managing && <FormControlLabel label="お気に入りのみ"
        control={<Checkbox checked={draft.favorite === 'true'} onChange={event =>
          setDraft({ ...draft, favorite: event.target.checked ? 'true' : undefined })} />} />}
      {import.meta.env.VITE_WEB_API_ENABLED === 'true' &&
        <ClassificationFilters draft={draft} onChange={setDraft} catalog={catalog} creation={creation} managing={managing} />}
    </div>
    {!managing && <div className="sl-panel-actions">
      <Button onClick={close}>キャンセル</Button>
      <Button variant="contained" disabled={!valid} onClick={() => {
        close();
        // Keep the current history entry's status and sort if Back was used.
        apply({ ...filters, favorite: draft.favorite, folderId: draft.folderId, tagIds: draft.tagIds });
      }}>適用</Button>
    </div>}</>;
  if (managing) return <section className="sl-classification-page" aria-label="フォルダ・タグを管理">
    <div className="sl-folder-toolbar"><h2>フォルダ・タグを管理</h2><IconButton icon="close" label="閉じる" onClick={close}/></div>
    {content}
  </section>;
  return <Panel title="絞り込み" close={close}>{content}</Panel>;
}
