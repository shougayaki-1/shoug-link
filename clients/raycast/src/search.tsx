import { useEffect, useState } from 'react';
import { Action, ActionPanel, List } from '@raycast/api';
import { failed, type Item } from '@shoug-link/quick-links';
import { Access, type Execute } from './access';

function Search({execute,favorites}: {execute:Execute;favorites:boolean}) {
  const [query,setQuery] = useState('');
  const [items,setItems] = useState<Item[]>([]);
  const [cursor,setCursor] = useState<string>();
  const [next,setNext] = useState<string|null>(null);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(true);

  useEffect(()=>{
    let closed=false;
    setBusy(true); setError('');
    const timer = setTimeout(async ()=>{
      const response = await execute({kind:'list',q:query,favorite:favorites || undefined,cursor});
      if (closed) return;
      if (response.kind === 'list') {
        setItems(response.items); setNext(response.cursor);
      } else {
        setItems([]); setNext(null); setError(response.kind === 'error' ? response.error : failed);
      }
      setBusy(false);
    },300);
    return ()=>{closed=true;clearTimeout(timer);};
  },[execute,query,cursor,favorites]);

  return <List isLoading={busy} filtering={false} searchText={query} searchBarPlaceholder={favorites?'お気に入りを検索':'検索、空欄で最近のリンク'}
    onSearchTextChange={value=>{setQuery(value);setCursor(undefined);setNext(null);setItems([]);}}>
    {!busy && !items.length && <List.EmptyView title={error || '該当するリンクはありません。'} />}
    {items.map(item=><List.Item key={item.id} title={item.title || item.site} subtitle={item.shortUrl}
      accessories={item.title ? [{text:item.site}] : []} actions={<ActionPanel>
        <Action.CopyToClipboard title="短縮URLをコピー" content={item.shortUrl} />
        {next && <Action title="次の10件" onAction={()=>setCursor(next)} />}
        {cursor && <Action title="最初の10件" onAction={()=>setCursor(undefined)} />}
      </ActionPanel>} />)}
  </List>;
}

export function FindLinks({favorites}: {favorites:boolean}) {
  return <Access>{execute=><Search execute={execute} favorites={favorites} />}</Access>;
}
export default function Command() { return <FindLinks favorites={false} />; }
