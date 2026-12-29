import { useEffect, useState } from 'react';
import { Action, ActionPanel, List } from '@raycast/api';
import { readPage, type SearchResult } from '@shoug-link/quick-links/input';
import { Access, type Execute } from './access';

export function Search({execute,favorites}: {execute:Execute;favorites:boolean}) {
  const [search,setSearch] = useState<{query:string;trail:string[]}>({query:'',trail:[]});
  const [page,setPage] = useState<SearchResult>();
  const {query,trail} = search;
  const items = page?.kind === 'list' ? page.items : [];
  const next = page?.kind === 'list' ? page.cursor : null;

  function go(query: string, trail: string[]) {
    setPage(undefined);
    setSearch({query,trail});
  }

  useEffect(()=>{
    let closed=false;
    const timer = setTimeout(async ()=>{
      const result = await readPage(execute,{...search,favorites});
      if (!closed) setPage(result);
    },300);
    return ()=>{closed=true;clearTimeout(timer);};
  },[execute,search,favorites]);

  const pages = <>
    {next && <Action title="次の10件" onAction={()=>go(query,[...trail,next])} />}
    {trail.length > 0 && <Action title="前の10件" onAction={()=>go(query,trail.slice(0,-1))} />}
    {trail.length > 1 && <Action title="最初の10件" onAction={()=>go(query,[])} />}
  </>;
  return <List isLoading={!page} filtering={false} searchText={query}
    navigationTitle={(favorites?'お気に入り':'リンク')+' ・ '+(trail.length+1)+'ページ目'}
    searchBarPlaceholder={favorites?'お気に入りを検索':'検索、空欄で最近のリンク'}
    onSearchTextChange={value=>{if (value!==query) go(value,[]);}}>
    {page && !items.length && <List.EmptyView title={page.kind==='error'?page.error:'該当するリンクはありません。'}
      actions={<ActionPanel>
        <Action title={page.kind==='error'?'再試行':'一覧を更新'} onAction={()=>go(query,trail)} />
        {pages}
      </ActionPanel>} />}
    {items.map(item=><List.Item key={item.id} title={item.title || item.site} subtitle={item.shortUrl}
      accessories={item.title ? [{text:item.site}] : []} actions={<ActionPanel>
        <Action.CopyToClipboard title="短縮URLをコピー" content={item.shortUrl} />
        {pages}
      </ActionPanel>} />)}
  </List>;
}

export function FindLinks({favorites}: {favorites:boolean}) {
  return <Access>{execute=><Search execute={execute} favorites={favorites} />}</Access>;
}
export default function Command() { return <FindLinks favorites={false} />; }
