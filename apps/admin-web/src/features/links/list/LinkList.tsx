import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import Alert from '@mui/material/Alert';
import useMediaQuery from '@mui/material/useMediaQuery';
import Button from '@mui/material/Button';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import Checkbox from '@mui/material/Checkbox';
import { ReauthenticateButton } from '../../../ui/ReauthenticateButton.tsx';
import { Header, type ManagementProps } from '../../../ui/Header.tsx';
import { Icon, IconButton } from '../../../ui/Icon.tsx';
import { Panel } from '../../../ui/Panel.tsx';
import { LinkCommand, type LinkAction } from '../LinkCommand.tsx';
import { LinkEditor } from '../LinkEditor.tsx';
import { findCreatedLink, type OpenCreated } from '../quick-create/created-detail.ts';
import { useCreatedPublication, type CreatedPublication } from '../quick-create/useCreatedPublication.ts';
import { useLinkMutation } from '../useLinkMutation.ts';
import { confirmDiscardRetry } from '../retry-window.ts';
import { BulkActions } from './BulkActions.tsx';
import { FilterPanel, Filters, orders } from './Filters.tsx';
import { EmptyLinkList } from './EmptyLinkList.tsx';
import { LinkRow, RowActions } from './LinkRow.tsx';
import { Navigation, viewName } from './Navigation.tsx';
import { FolderExplorer } from './FolderExplorer.tsx';
import { PageExport } from './PageExport.tsx';
import { PrimarySearch, PrimarySearchEmpty } from './PrimarySearch.tsx';
import { changeQuery, changeTarget, visibleChange, type RecentChange } from './recent-change.ts';
import { Search, type SearchDraft } from './Search.tsx';
import { ClassificationRevision, useClassificationChoices } from './useClassificationChoices.ts';
import { useDetail } from './useDetail.tsx';
import { useLinkCommands } from './useLinkCommands.tsx';
import { useLinkFeedback } from './useLinkFeedback.tsx';
import { useLinkPage } from './useLinkPage.ts';
import { fromLocation, saveFilters, type ListItem, type ListLinks, type ListQuery } from './model.ts';

export type CreationFolder = { id: string; name?: string; revision: number };
type Props = Omit<ManagementProps, 'importLinks'> & {
  importLinks?: (folder?: CreationFolder) => void;
  generation: number; listLinks: ListLinks; writeClipboard?: (text: string) => Promise<void>;
  create: (openCreated: OpenCreated, canRead: boolean, publication: CreatedPublication, folder?: CreationFolder) => ReactNode;
  destination?: RefObject<HTMLInputElement | null>;
  pageRefresh: number; onLinkChange: () => void;
};

export function LinkList({ generation, listLinks, writeClipboard, create, importLinks, destination, pageRefresh, onLinkChange }: Props) {
  const list = useLinkPage(listLinks, generation, pageRefresh);
  const { filters, cursors, page, loading } = list;
  const publication = useCreatedPublication(page?.items);
  const [selection, select] = useState<string[] | null>(null);
  const [batch, setBatch] = useState<ListItem[]>();
  const [panel, setPanel] = useState<'export' | 'filters' | 'manage'>();
  const [folderView,setFolderView]=useState(()=>new URLSearchParams(location.search).get('view')==='folders');
  const [menu, setMenu] = useState<{ item: ListItem; anchor: HTMLElement }>();
  const [action, setAction] = useState<LinkAction>();
  const [recentChange,setRecentChange]=useState<RecentChange>();
  const [starTarget, setStarTarget] = useState<ListItem>();
  const [lockedId, lockFavorite] = useState<string>();
  const star = useLinkMutation();
  const feedback = useLinkFeedback(writeClipboard);
  const wide = useMediaQuery('(min-width: 1200px)');
  const picker = panel === 'filters' || panel === 'manage';
  const folders = wide || folderView || !!filters.folderId || picker;
  const catalog = useClassificationChoices(import.meta.env.VITE_WEB_API_ENABLED === 'true' && folders, picker);
  const [classificationRevision, setClassificationRevision] = useState(0);
  function refreshClassifications() {
    catalog.invalidate();
    setClassificationRevision(value => value + 1);
  }
  const search = useRef<SearchDraft>(null);
  const [editingSearch, setEditingSearch] = useState(false);
  const [lookup, setLookup] = useState<AbortSignal>();
  const heading = useRef<HTMLHeadingElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  const restore = useRef<{ id: string; action: string } | null>(null);
  const detail = useDetail(() => reset(fromLocation()),
    editingSearch || selection || lookup ? undefined : page?.items);
  const current = detail.item;
  const chosen = page?.items.filter(item => selection?.includes(item.id)) ?? [];
  const editable = chosen.filter(item => item.status !== 'deleted');
  const closePanel = () => setPanel(undefined);

  function reset(query: ListQuery, exact?: boolean) {
    search.current?.cancel();
    setFolderView(new URLSearchParams(location.search).get('view')==='folders');
    select(null);
    setMenu(undefined);
    setRecentChange(undefined);
    // Back can change the list beneath an open classification editor.
    // Only the sheet itself may dismiss its draft or pending operation.
    setPanel(value => value === 'filters' || value === 'manage' ? value : undefined);
    list.reset(query, exact);
    results.current?.scrollTo(0, 0);
  }

  function apply(query: ListQuery, replace = false, cancel?: () => void, exact?: boolean, nextFolderView?: boolean) {
    detail.navigate(wasOpen => {
      const clean: ListQuery = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined));
      saveFilters(clean, wasOpen || replace, nextFolderView);
      reset(clean,exact);
      if (window.scrollY > 0) window.scrollTo(0, 0);
    }, cancel);
  }

  function filter(query: ListQuery) {
    apply({ ...query, q: search.current?.read() || undefined }, false, () => search.current?.cancel());
  }

  function turnPage(next: string[]) {
    detail.guardLeave(() => {
      detail.close(false);
      select(null);
      setRecentChange(undefined);
      list.changePage(next);
      results.current?.scrollTo(0, 0);
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: 'nearest' });
    });
  }

  useLayoutEffect(()=>{setRecentChange(undefined);},[generation]);

  function refresh(notice?: string, closeCurrent = true, updated?:ListItem) {
    onLinkChange();
    if (closeCurrent && current) {
      if (!detail.fromCreation) restore.current = { id: current.id, action: '.sl-row-main' };
      detail.close(detail.fromCreation);
    }
    select(null);
    list.reload();
    if (notice) feedback.notify(notice);
    setRecentChange(notice && updated ? changeTarget(updated) : undefined);
  }

  // A create refresh returns to page one and can evict the old detail. Don't
  // navigate back while the user is already opening its replacement.
  useLayoutEffect(() => {
    if (!page || lookup || !current || detail.fromCreation || page.items.some(row => row.id===current.id)) return;
    if (!detail.guard.current.dirty && !detail.guard.current.busy) detail.close(false);
  }, [page,lookup]);

  useLayoutEffect(() => {
    if (loading) {
      setMenu(undefined);
      setPanel(value => value === 'export' ? undefined : value);
      return;
    }
    if (list.failure) setRecentChange(undefined);
    if (page) {
      // If the changed row is already visible, ordinary result confirmation
      // needs no additional prompt. Only retain this latest, local receipt
      // while the current page doesn't show the committed revision.
      setRecentChange(target=>target && visibleChange(target,page.items) ? undefined : target);
      const ids = new Set(page.items.map(item => item.id));
      select(previous => previous && ids.size ? previous.filter(id => ids.has(id)) : null);
    }
    const target = restore.current;
    restore.current = null;
    if (target && document.activeElement === document.body) {
      const index = page?.items.findIndex(item => item.id === target.id) ?? -1;
      const row = results.current?.querySelectorAll('li')[index];
      (row?.querySelector<HTMLElement>(target.action) ?? heading.current)?.focus({ preventScroll: true });
    }

    // Keep the whole scroll range (including the pager) during a reload.
    // The browser may restore the document position before the request ends.
    const surface = results.current;
    if (!surface) return;
    const measure = () => { height.current = surface.scrollHeight; };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(surface);
    return () => observer.disconnect();
  }, [loading, page]);

  function favorite(row: ListItem) {
    // Never mix the revision of a newer list read with an older edit draft.
    const same = current?.id === row.id;
    const item = same ? current : row;
    if (lockedId === row.id || (same && detail.guard.current.busy)) return;
    const removes = !!filters.favorite && item.isFavorite;
    const submit = async () => {
      if (star.busy) return;
      const fromRow = document.activeElement?.closest('.sl-row')?.id === 'row-' + item.id;
      setStarTarget(item);
      const result = await star.save(item, { kind: 'edit', patch: { isFavorite: !item.isFavorite } });
      if (!result || !('updated' in result)) return;
      publication.committed(result.updated);
      setStarTarget(undefined);
      // The detail may have been opened *after* this request began.
      if (same && removes && !detail.fromCreation) detail.close(false);
      else detail.setItem(value => value?.id === item.id && value.etag === item.etag ? result.updated : value);
      if (!detail.modal && fromRow && !removes) {
        restore.current = { id: item.id, action: '.sl-star' };
      }
      if (removes) select(previous => previous?.filter(id => id !== item.id) ?? null);
      setRecentChange(undefined);
      list.reloadAfterFavorite();
      feedback.notify(item.isFavorite ? 'お気に入りから解除しました。' : 'お気に入りに追加しました。');
    };
    if (same && removes && !detail.fromCreation) detail.guardLeave(submit);
    else void submit();
  }

  function reloadFavorite() {
    if (starTarget?.id === current?.id && !detail.guard.current.dirty) detail.close(detail.fromCreation);
    star.reset();
    setStarTarget(undefined);
    list.reload();
  }

  function rowActions(item: ListItem) {
    return {
      item, copy: () => feedback.copy(item), open: (target: HTMLElement) => {
        search.current?.cancel();
        setRecentChange(undefined);
        detail.open(item, target);
      },
      favorite: () => favorite(item), starring: star.busy || lockedId === item.id,
    };
  }

  const openCreated: OpenCreated = async (receipt, target, signal) => {
    if (detail.guard.current.busy) return '保存が終わってから、もう一度お試しください。';
    search.current?.cancel();
    setLookup(signal);
    try {
      const item = await findCreatedLink(receipt, listLinks, signal);
      if (typeof item === 'string') return item;
      if (!signal.aborted) {
        publication.committed(item);
        detail.open(item, target, 'created');
      }
    } finally {
      setLookup(previous => previous === signal ? undefined : previous);
    }
  };

  function beginRelated(items: ListItem[], run: () => void) {
    if (current && items.some(item => item.id === current.id)) {
      detail.guardLeave(() => { detail.close(false); run(); });
    } else run();
  }

  const classify = (mode: 'filters' | 'manage') => {
    catalog.invalidate();
    setPanel(mode);
  };
  const scope = viewName(filters, catalog,folderView);
  const openFolder=(id?:string)=>apply(id?{folderId:id}:{},false,undefined,undefined,true);
  const navigateSection=(query:ListQuery)=>apply(query,false,undefined,undefined,false);
  const folder = filters.folderId && filters.status !== 'deleted' && import.meta.env.VITE_WEB_API_ENABLED === 'true'
    ? { id:filters.folderId, name:catalog.choices?.folders.find(item=>item.id===filters.folderId)?.name, revision:classificationRevision } : undefined;
  const openImport = importLinks && (()=>importLinks(folder));
  const commands = useLinkCommands({
    modal: detail.modal, navigate: apply, manage: () => classify('manage'), importLinks:openImport,
    focusDetail: () => detail.pane.current?.focus({ preventScroll: true }),
    search: () => search.current?.focus(),
    create: destination && (() => destination.current?.focus()),
  });
  return <ClassificationRevision value={classificationRevision}>
  <div className={'sl-shell' + (current ? ' has-detail' : '')}>
    <Header inert={detail.modal} importLinks={openImport} commands={commands.show} creation={!!destination}
      openTrash={()=>navigateSection({status:'deleted'})}
      exportLinks={page?.items.length ? ()=>{if(!editingSearch)setPanel('export');} : undefined} exportDisabled={editingSearch}>
      <Search ref={search} suspended={commands.open || detail.modal || !!panel || !!batch} value={filters.q ?? ''} onEditing={setEditingSearch} search={(value, replace, cancel) =>
        apply({ ...filters, q: value || undefined }, replace, cancel)} />
    </Header>
    <Navigation inert={detail.modal} filters={filters} catalog={catalog} change={navigateSection}
      folderView={folderView} openFolder={openFolder} manage={()=>classify('manage')} />
    <main className="sl-work" inert={detail.modal}>
      <div className="sl-work-heading">
        <h1 ref={heading} tabIndex={-1} title={scope}>{scope}</h1>
        {importLinks && <Button className="sl-import-primary" startIcon={<Icon name="upload" size={20}/>} onClick={openImport}>インポート</Button>}
      </div>
      {folderView && <FolderExplorer catalog={catalog} folderId={filters.folderId} open={openFolder} manage={()=>classify('manage')} />}
      <FilterPanel mode={picker ? panel : undefined}
        filters={filters} apply={filter} close={closePanel} catalog={{ ...catalog, invalidate: refreshClassifications }} />
      {create(openCreated, !!page, publication, folder)}
      {recentChange && page && !visibleChange(recentChange,page.items) && <Box component="section" aria-label="直前の変更結果"
        sx={{mx:'var(--gutter)',mb:1.5,p:1.5,border:1,borderColor:'divider',borderRadius:2,minWidth:0}}>
        <Typography variant="body2" sx={{fontWeight:600}}>最新の変更結果が現在の一覧に見えていません。</Typography>
        <Typography variant="body2" dir="ltr" sx={{overflowWrap:'anywhere',my:0.5}}>{recentChange.shortUrl}</Typography>
        <Typography variant="caption" color="text.secondary">以下の操作で現在の絞り込みを変更します。</Typography>
        <Box sx={{display:'flex',flexWrap:'wrap',gap:0.5,mt:0.5}}>
          <Button disabled={editingSearch || !!panel || !!batch || !!action || !!selection || !!lookup || commands.open}
            sx={{minHeight:44}} onClick={()=>apply(changeQuery(recentChange),false,undefined,true)}>
            {recentChange.status==='deleted'?'このURLをごみ箱で確認':'この短縮URLで絞り込む'}
          </Button>
          <Button sx={{minHeight:44}} onClick={()=>setRecentChange(undefined)}>閉じる</Button>
        </Box>
      </Box>}
      <section aria-label="リンク一覧" className={'sl-list' + (selection ? ' selecting' : '')}>
        {selection && page?.items.length ? <div className="sl-selection">
          <Checkbox checked={chosen.length === page.items.length} indeterminate={!!chosen.length && chosen.length < page.items.length}
            slotProps={{ input: { 'aria-label': 'このページをすべて選択' } }}
            onChange={event => select(event.target.checked ? page.items.map(item => item.id) : [])} />
          <span role="status">{chosen.length}件を選択</span>
          {import.meta.env.VITE_WEB_API_ENABLED === 'true' && editable.length > 0 &&
            <Button onClick={() => beginRelated(editable, () => setBatch(editable))} aria-haspopup="dialog">一括操作</Button>}
          {!!chosen.length && <IconButton icon="download" label="エクスポート" aria-haspopup="dialog" disabled={editingSearch} onClick={()=>setPanel('export')}/>}
          <IconButton icon="close" label="選択解除" onClick={() => select(null)} />
        </div> : <div className="sl-list-tools"><Filters filters={filters} apply={filter} classify={() => classify('filters')} clear={() => apply({})} />
          {(loading || !!page?.items.length) && <Button aria-label="複数選択" startIcon={<Icon name="select" size={18}/>}
            disabled={!page?.items.length} sx={{visibility:page?.items.length?'visible':'hidden'}} onClick={() => select([])}>選択</Button>}
        </div>}
        {list.target && !selection && <PrimarySearch exact={list.exact} textAllowed={list.target.textAllowed} disabled={editingSearch}
          change={() => search.current?.read() === filters.q && detail.guardLeave(() => {
            detail.close(false);
            reset(filters, !list.exact);
          })} />}
        <div className="sl-results" ref={results} aria-busy={loading}>
          {list.failure ? <Alert severity="error" action={list.authenticationRequired ? <ReauthenticateButton /> : <Button color="inherit" onClick={list.reload}>再試行</Button>}>
            {list.failure}
          </Alert> : !page ? <div className="sl-empty" role="status" style={{ minHeight: height.current }}><span>読み込み中…</span></div>
          : list.exact && !page.items.length ? <PrimarySearchEmpty checked={page.searchAfter?.checked} more={list.moreMatches}
              disabled={editingSearch} deleted={filters.status === 'deleted'}
              toggleTrash={() => apply({ ...filters, status:filters.status === 'deleted' ? undefined : 'deleted' })} />
          : !page.items.length ? <EmptyLinkList filters={filters} hasEarlier={cursors.length > 0} hasLater={!!page.nextCursor}
              apply={query => { heading.current?.focus({ preventScroll: true }); apply(query); }}
              first={() => turnPage([])} focusCreate={destination && (() => destination.current?.focus())} />
          : <ul>
            {page.items.map(item => <LinkRow key={item.id} {...rowActions(item)}
              focused={current?.id === item.id} selecting={selection !== null} checked={!!selection?.includes(item.id)}
              toggle={() => select(ids => ids?.includes(item.id) ? ids.filter(id => id !== item.id) : [...(ids ?? []), item.id])}
              menu={anchor => setMenu({ item, anchor })} />)}
          </ul>}
          {page && (cursors.length > 0 || page.nextCursor) && <nav aria-label="一覧のページ" className="sl-pager">
            <Button disabled={!cursors.length} onClick={() => turnPage(cursors.slice(0, -1))}>前へ</Button>
            <span role="status">{cursors.length + 1}ページ目・{page.items.length}件（{orders[filters.sort ?? 'newest']}）</span>
            <Button disabled={!page.nextCursor} onClick={() => page.nextCursor && turnPage([...cursors, page.nextCursor])}>次へ</Button>
          </nav>}
        </div>
      </section>
    </main>
    {current && <>
      {detail.modal && <div className="sl-scrim" onClick={() => detail.guardLeave(() => detail.close())} />}
      <aside key={detail.editorKey} className="sl-detail" ref={detail.pane} onKeyDown={detail.trapTab} tabIndex={-1} aria-labelledby="detail-heading"
        role={detail.modal ? 'dialog' : 'region'} aria-modal={detail.modal || undefined}>
        <LinkEditor key={current.id} item={current} close={() => detail.guardLeave(() => detail.close())}
          guard={detail.guard} copy={() => feedback.copy(current)} qr={() => feedback.qr(current)}
          starring={star.busy && starTarget?.id === current.id} favoriteBusy={star.busy || lockedId === current.id} lockFavorite={lockFavorite}
          toggleFavorite={() => favorite(current)} command={setAction} complete={(notice, updated) => {
            if (updated) publication.committed(updated);
            refresh(notice,true,updated);
          }} />
      </aside>
    </>}
    {menu && <RowActions {...rowActions(menu.item)} anchor={menu.anchor} close={() => setMenu(undefined)}
      qr={() => feedback.qr(menu.item)}
      trash={() => beginRelated([menu.item], () => setAction({ item: menu.item, command: { kind: 'delete' } }))}
      restore={() => setAction({ item: menu.item, command: { kind: 'restore' } })} />}
    {batch && <BulkActions items={batch} onCommitted={publication.committed} dismiss={changed => {
      setBatch(undefined);
      if (changed) refresh(undefined, false);
    }} />}
    {action && <LinkCommand action={action} writeClipboard={writeClipboard} close={() => setAction(undefined)} completed={(notice, updated) => {
      if (updated) publication.committed(updated);
      setAction(undefined);
      refresh(notice, action.item.id === current?.id,updated);
    }} />}
    {panel === 'export' && page && <Panel title="エクスポート" close={closePanel}>
      <PageExport key={chosen.length ? 'selection' : 'page'} items={chosen.length ? chosen : page.items}
        selected={!!chosen.length} multiple={!!page.nextCursor || cursors.length>0} filters={filters}
        listLinks={listLinks} denied={() => {
          closePanel();
          list.reload();
          feedback.notify('エクスポートを中止しました。ログイン状態と権限を確認してください。');
        }} />
    </Panel>}
    {star.failure && starTarget && <Panel title="お気に入り" close={() => {
      if (!star.failure?.uncertain || confirmDiscardRetry()) reloadFavorite();
    }}>
      <p role="alert">{star.failure.message}</p>
      {star.failure.uncertain && <Button onClick={() => favorite(starTarget)}>同じ操作を再試行</Button>}
      <Button onClick={reloadFavorite}>一覧を再取得</Button>
    </Panel>}
    {commands.dialog}
    {detail.confirmation}
    {feedback.feedback}
  </div>
  </ClassificationRevision>;
}
