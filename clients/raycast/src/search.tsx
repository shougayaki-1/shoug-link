import { useCallback, useEffect, useRef, useState } from 'react';
import { Action, ActionPanel, Clipboard, Form, List, showHUD, showToast, Toast } from '@raycast/api';
import { period, periodLabel, primaryTerm, readPage, watchPeriods, type SearchResult } from '@shoug-link/quick-links/input';
import type { Item } from '@shoug-link/quick-links';
import { Access, type Execute } from './access';
import { LinkReport } from './report';
import { recentQuery, resetSearchTitle, type Query } from './searchNavigation';

function Inspect({item,copy}: {item:Item;copy:()=>Promise<void>}) {
  const [,repaint] = useState(0);
  useEffect(()=>watchPeriods([item],()=>repaint(n=>n+1)),[item]);
  const state = period(item);
  const label = periodLabel(item);
  return <Form actions={state === 'expired' ? undefined : <ActionPanel>
    <Action title={state === 'scheduled' ? '開始前のURLをコピー' : '短縮URLをコピー'} onAction={copy} />
  </ActionPanel>}>
    <Form.Description title="短縮URL" text={item.shortUrl} />
    {label && <Form.Description title="公開期間" text={label} />}
    {item.title && <Form.Description title="名前" text={item.title} />}
    <Form.Description title="転送先のホスト" text={item.site} />
  </Form>;
}

export function Search({execute,favorites}: {execute:Execute;favorites:boolean}) {
  const [search,setSearch] = useState<Query>(recentQuery);
  const current = useRef(search);
  const selected = useCallback(()=>current.current===search,[search]);
  const [snapshot,setSnapshot] = useState<{search:Query;execute:Execute;favorites:boolean;page:SearchResult}>();
  const [,repaint] = useState(0);
  const {query,trail,primary} = search;
  const page = snapshot?.search === search && snapshot.execute === execute && snapshot.favorites === favorites
    ? snapshot.page : undefined;
  const items = page?.kind === 'list' ? page.items : [];
  const next = page?.kind === 'list' ? page.cursor : null;
  const switchable = query.length <= 256 && primaryTerm(query);

  function go(next:Query) {
    current.current = next;
    setSearch(next);
  }
  function move(trail:string[], exact=primary) {
    if (current.current === search) go({query,trail,primary:exact});
  }

  useEffect(()=>{
    let closed=false;
    const timer = setTimeout(async ()=>{
      const result = await readPage(execute,{...search,favorites});
      if (!closed) setSnapshot({search,execute,favorites,page:result});
    },300);
    return ()=>{closed=true;clearTimeout(timer);};
  },[execute,search,favorites]);
  useEffect(()=>page?.kind === 'list' ? watchPeriods(page.items,()=>repaint(n=>n+1)) : undefined,[page]);

  async function copy(item:Item, confirmed=false) {
    // An action for the previous row can arrive after the next keystroke.
    if (current.current !== search) return;
    const state = period(item);
    if (state === 'expired' || (state === 'scheduled' && !confirmed)) {
      repaint(n=>n+1);
      await showToast({style:Toast.Style.Failure,title:periodLabel(item)});
      return;
    }
    try { await Clipboard.copy(item.shortUrl); }
    catch {
      await showToast({style:Toast.Style.Failure,title:'コピーできません。リンクを確認してください。'});
      return;
    }
    await showHUD('短縮URLをコピーしました。');
  }

  const change = switchable && <Action title={primary?'通常検索に戻る':'短縮URLで探す'} onAction={()=>move([],!primary)} />;
  const refresh = <Action title={page?.kind==='error'?'再試行':'一覧を更新'} onAction={()=>move(trail)} />;
  // Reset the ordinary search and its page cursor, but keep the Favorites command's own scope.
  const resetTitle = resetSearchTitle(search,favorites);
  const reset = resetTitle && <Action title={resetTitle}
    onAction={()=>{ if(current.current===search) go(recentQuery()); }} />;
  const pages = primary ? trail.length > 0 && <Action title="最初から探す" onAction={()=>move([])} /> : <>
    {next && <Action title="次の10件" onAction={()=>move([...trail,next])} />}
    {trail.length > 0 && <Action title="前の10件" onAction={()=>move(trail.slice(0,-1))} />}
    {trail.length > 1 && <Action title="最初の10件" onAction={()=>move([])} />}
  </>;
  const empty = primary ? next ? '未確認の候補があります。' : 'この条件で一致する主URLはありません。'
    : '該当するリンクはありません。';
  return <List isLoading={!page} filtering={false} searchText={query}
    navigationTitle={(favorites?'お気に入り':'リンク')+' ・ '+(primary?'主URLの完全一致':
      (switchable?'通常検索 ・ ':'')+(trail.length+1)+'ページ目')}
    searchBarPlaceholder={favorites?'お気に入りを検索':'検索、空欄で最近のリンク'}
    onSearchTextChange={value=>{
      if (value!==current.current.query) go({query:value,trail:[],primary:value.length>256 && !!primaryTerm(value)});
    }}>
    {page && !items.length && <List.EmptyView title={page.kind==='error'?page.error:empty}
      description={page.kind==='error' || next ? undefined : '停止中・削除済みのリンクと別名は対象外です。'}
      actions={<ActionPanel>
        {primary && next && <Action title="続きを探す" onAction={()=>move([...trail,next])} />}
        {page.kind==='error' && refresh}
        {change}
        {page.kind!=='error' && refresh}
        {pages}
        {reset}
      </ActionPanel>} />}
    {items.map(item=>{
      const state = period(item);
      const label = periodLabel(item);
      const name = item.title.trim() || item.site;
      return <List.Item key={item.id} id={item.id} title={{value:item.shortUrl,tooltip:item.shortUrl}}
        subtitle={{value:name,tooltip:item.title ? name+' ・ '+item.site : name}}
        accessories={[
          ...(item.favorite ? [{text:'★',tooltip:'お気に入り'}] : []),
          ...(label ? [{text:state==='expired'?'期限切れ':state==='scheduled'?'開始前':item.periodUnknown?'期間未確認':'期限あり',tooltip:label}] : []),
        ]} actions={<ActionPanel>
          {state === 'current' && <Action title="短縮URLをコピー" onAction={()=>copy(item)} />}
          <Action.Push title={state==='scheduled'?'開始前のリンクを確認':'リンクを確認'}
            target={<Inspect item={item} copy={()=>copy(item,true)} />} />
          {change}
          {pages}
          {refresh}
          {reset}
          {/* Preserve both default shortcuts, even when Copy is unavailable. */}
          <Action.Push title="前日までの7日間の分析"
            target={<LinkReport item={item} read={execute.report} selected={selected} />} />
        </ActionPanel>} />;
    })}
  </List>;
}

export function FindLinks({favorites}: {favorites:boolean}) {
  return <Access>{execute=><Search execute={execute} favorites={favorites} />}</Access>;
}
export default function Command() { return <FindLinks favorites={false} />; }
