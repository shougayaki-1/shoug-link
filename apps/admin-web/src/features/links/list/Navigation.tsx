import { Icon, IconButton, type IconName } from '../../../ui/Icon.tsx';
import type { ListQuery } from './model.ts';
import type { useClassificationChoices } from './useClassificationChoices.ts';
import { FolderTree } from './FolderExplorer.tsx';

type Catalog = ReturnType<typeof useClassificationChoices>;
const foldersEnabled = import.meta.env.VITE_WEB_API_ENABLED === 'true';
const analyticsEnabled=foldersEnabled && import.meta.env.VITE_ANALYTICS_ENABLED === 'true';
export function viewName(filters: ListQuery, catalog: Catalog, folderView=false) {
  if (filters.status === 'deleted') return 'ごみ箱';
  if (filters.folderId) return catalog.choices?.folders.find(f => f.id === filters.folderId)?.leafName ?? catalog.choices?.folders.find(f=>f.id===filters.folderId)?.name ?? 'フォルダ';
  return folderView?'フォルダ':filters.favorite ? 'お気に入り' : 'すべてのリンク';
}

export function Navigation({ filters, catalog, change, folderView, openFolder, manage, inert }: {
  filters: ListQuery; catalog: Catalog; change: (query: ListQuery) => void; folderView:boolean;openFolder:(id?:string)=>void;manage:()=>void;inert: boolean;
}) {
  const trash = filters.status === 'deleted';
  const active = trash ? 'trash' : folderView || filters.folderId ? 'folder' : filters.favorite ? 'star' : 'link';
  const entries: [IconName, string, () => void][] = [
    ['link', 'リンク', () => change({})],
    ...(foldersEnabled ? [['folder', 'フォルダ', () => openFolder()] as [IconName, string, () => void]] : []),
    ['star', 'お気に入り', () => change({ favorite: 'true' })],
    ...(!analyticsEnabled ? [['trash', 'ごみ箱', () => change({ status: 'deleted' })] as [IconName,string,()=>void]] : []),
  ];
  return <nav aria-label="メイン" className="sl-nav" inert={inert}>
    <div className="sl-sections">
      {entries.map(([icon, label, click]) =>
        <button key={icon} type="button" onClick={click} aria-current={active === icon ? 'page' : undefined} title={label}>
          <span><Icon name={icon} filled={icon === 'star' && active === icon} /></span>{label}
        </button>)}
      {analyticsEnabled && <a href="/analytics" aria-label="アクセス分析"><span><Icon name="analytics"/></span>分析</a>}
    </div>
    {foldersEnabled && <div className="sl-folders">
      <div className="sl-folder-heading">
        <button type="button" onClick={()=>openFolder()}>フォルダ一覧</button>
        <IconButton icon="tune" label="フォルダ・タグを管理" onClick={manage} />
      </div>
      <FolderTree catalog={catalog} folderId={trash?undefined:filters.folderId} open={openFolder}/>
    </div>}
  </nav>;
}

// The analytics page is a separate route. Retain the same four destinations
// on phones without mounting the list or fetching its catalog.
export function ManagementNavigation({analytics}: {analytics:boolean}) {
  if(!analyticsEnabled)return null;
  return <nav className="sl-nav sl-management-nav" aria-label="メイン"><div className="sl-sections">
    <a href="/"><span><Icon name="link"/></span>リンク</a>
    <a href="/?view=folders"><span><Icon name="folder"/></span>フォルダ</a>
    <a href="/?favorite=true"><span><Icon name="star"/></span>お気に入り</a>
    <a href="/analytics" aria-current={analytics?'page':undefined} aria-label="アクセス分析"><span><Icon name="analytics"/></span>分析</a>
  </div></nav>;
}
