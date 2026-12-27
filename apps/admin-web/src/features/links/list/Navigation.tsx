import { ManagementLinks, type ManagementProps } from '../../../ui/Header.tsx';
import { Icon, IconButton, type IconName } from '../../../ui/Icon.tsx';
import type { ListQuery } from './model.ts';
import type { useClassificationChoices } from './useClassificationChoices.ts';

type Catalog = ReturnType<typeof useClassificationChoices>;

export function viewName(filters: ListQuery, catalog: Catalog) {
  if (filters.status === 'deleted') return 'ごみ箱';
  if (filters.folderId) return catalog.choices?.folders.find(f => f.id === filters.folderId)?.name ?? 'フォルダ';
  return filters.favorite ? 'お気に入り' : 'すべてのリンク';
}

export function Navigation({ filters, catalog, change, classify, manage, importLinks, inert }: ManagementProps & {
  filters: ListQuery; catalog: Catalog; change: (query: ListQuery) => void; classify: () => void; manage: () => void; inert: boolean;
}) {
  const { choices, failed, retry } = catalog;
  const trash = filters.status === 'deleted';
  const active = trash ? 'trash' : filters.folderId ? 'folder' : filters.favorite ? 'star' : 'link';
  const entries: [IconName, string, () => void][] = [
    ['link', 'リンク', () => change({})],
    ['star', 'お気に入り', () => change({ favorite: 'true' })],
    ...(import.meta.env.VITE_WEB_API_ENABLED === 'true' ? [['folder', 'フォルダ', classify] as [IconName, string, () => void]] : []),
    ['trash', 'ごみ箱', () => change({ status: 'deleted' })],
  ];
  return <nav aria-label="メイン" className="sl-nav" inert={inert}>
    <div className="sl-sections">
      {entries.map(([icon, label, click]) =>
        <button key={icon} type="button" onClick={click} className={icon === 'folder' ? 'sl-folder-shortcut' : undefined}
          aria-current={active === icon ? 'page' : undefined} title={label}>
          <span><Icon name={icon} filled={icon === 'star' && active === icon} /></span>{label}
        </button>)}
    </div>
    {import.meta.env.VITE_WEB_API_ENABLED === 'true' && <div className="sl-folders">
      <div className="sl-folder-heading">
        <button type="button" onClick={classify}>フォルダ</button>
        <IconButton icon="tune" label="フォルダ・タグを管理" onClick={manage} />
      </div>
      {failed ? <button type="button" onClick={retry}>フォルダを再取得</button>
        : !choices ? <span role="status">読み込み中…</span>
        : !choices.folders.length ? <button type="button" onClick={manage}><Icon name="plus" />分類を作成</button>
        : choices.folders.map(folder =>
          <button type="button" key={folder.id} title={folder.name} aria-current={!trash && filters.folderId === folder.id ? 'page' : undefined}
            onClick={() => change({ folderId: folder.id })}>
            <Icon name="folder" /><span>{folder.name}</span>
          </button>)}
    </div>}
    <div className="sl-nav-management">
      <ManagementLinks importLinks={importLinks} />
    </div>
  </nav>;
}
