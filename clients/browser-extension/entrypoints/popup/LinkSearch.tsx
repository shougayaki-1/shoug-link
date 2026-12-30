import { useEffect, useState } from 'react';
import { primaryTerm, readPage, type SearchQuery, type SearchResult } from '@shoug-link/quick-links/input';
import type { Action, Reply } from '@shoug-link/quick-links';
import { LinkActions } from './LinkActions';

type Search = SearchQuery & { submitted:boolean };
export const recent:Search = {query:'',favorites:false,trail:[],submitted:true};

export function LinkSearch({search,update,send}:{
  search:Search; update:(value:Search)=>void; send:(action:Action)=>Promise<Reply>;
}) {
  const {query,favorites,trail,primary,submitted} = search;
  const [snapshot,setSnapshot] = useState<{search:Search;page:SearchResult}>();
  // A request belongs to a single submission, even if the user types A → B → A.
  // Switching tabs unmounts the results. Returning rechecks the same page.
  useEffect(()=>{
    if (!submitted) return;
    let closed = false;
    void readPage(send,search).then(page=>{ if (!closed) setSnapshot({search,page}); });
    return ()=>{ closed=true; };
  },[search,send,submitted]);
  const page = snapshot?.search === search ? snapshot.page : undefined;
  const loading = submitted && !page;
  const next = page?.kind === 'list' ? page.cursor : null;
  const canonical = primaryTerm(query);
  const long = !!canonical && query.length > 256;
  function run(primary=false, trail:readonly string[]=[]) {
    update({query,favorites,trail,primary,submitted:true});
  }
  return <>
    <form onSubmit={e=>{e.preventDefault(); if(!loading) run(long || primary);}}
      onKeyDown={e=>{
        if (e.key==='Enter' && (e.repeat || e.nativeEvent.isComposing || e.nativeEvent.keyCode===229)) e.preventDefault();
      }}>
      <label htmlFor="query">リンクを検索</label>
      <div className="row">
        <input type="search" id="query" value={query} placeholder="空欄で最近のリンク" autoFocus
          autoComplete="off" spellCheck={false} onChange={e=>update({query:e.target.value,favorites,trail:[],submitted:false})} />
        <button className="main" disabled={loading}>{long || primary ? '完全一致' : '検索'}</button>
      </div>
      <label className="row favorites">
        <input type="checkbox" checked={favorites} onChange={e=>update({query,favorites:e.target.checked,trail:[],primary,submitted:false})}/>
        お気に入りのみ
      </label>
      {canonical && !long && <button type="button" disabled={loading} onClick={()=>run(!primary)}>
        {primary?'通常検索に戻る':'短縮URLで探す'}
      </button>}
      {(query !== '' || favorites || trail.length > 0 || primary) &&
        <button type="button" onClick={()=>update({...recent})}>条件を解除して最近のリンクへ</button>}
    </form>
    {!submitted && <p role="status">検索すると現在の条件の結果を表示します。</p>}
    {loading && <div className="row">
      <div role="status">{primary?'主URLを照合中…':'検索中…'}</div>
      <button type="button" onClick={()=>update({...search,submitted:false})}>中止</button>
    </div>}
    {page && canonical && !primary && <p>通常検索（名前・転送先など）</p>}
    {page?.kind==='error' && <>
      <p role="alert">{page.error}</p>
      <button type="button" onClick={()=>run(primary,trail)}>再試行</button>
    </>}
    {page?.kind==='list' && <>
      <div role="status">{primary
        ? page.items.length ? '主URLの完全一致 ・ 1件' : next ? '未確認の候補があります。' : 'この条件で一致する主URLはありません。'
        : page.items.length ? (trail.length+1)+'ページ目・'+page.items.length+'件' : '該当するリンクはありません。'}</div>
      {!query && !primary && <p>{favorites ? 'お気に入りのリンク' : '最近のリンク'}</p>}
      {page.items.map(item=><section key={item.id} aria-label={item.shortUrl}>
        <LinkActions url={item.shortUrl} item={item} />
      </section>)}
      {primary && next && <button type="button" onClick={()=>run(true,[...trail,next])}>続きを探す</button>}
      {!page.items.length && !next && <p>停止中・削除済みのリンクと別名は対象外です。</p>}
    </>}
    {page && !primary && (trail.length>0 || next) && <div className="row pages" role="group" aria-label="ページ移動">
      <button type="button" disabled={!trail.length} onClick={()=>run(false,trail.slice(0,-1))}>前の10件</button>
      <button type="button" disabled={!next} onClick={()=>next && run(false,[...trail,next])}>次の10件</button>
    </div>}
  </>;
}
