import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { renderSVG } from 'uqr';
import {
  createProblem, createRequest, expiredCreate, failed, notConfigured, readPage, uncertainCreate,
  type SearchQuery, type SearchResult,
} from '@shoug-link/quick-links/input';
import type { Action, Reply } from '@shoug-link/quick-links';
import type { Draft } from '../../lib/selection';
import './style.css';

type Mode = 'create'|'search';
type Command = Exclude<Action,{kind:'list'}> | {kind:'list';trail:readonly string[]};
type Failure = Extract<Reply,{kind:'error'}>;
type Prefill = Draft & {kind:'draft'; configured:boolean};
const recent: SearchQuery = {query:'',favorites:false,trail:[]};

async function send(action: Action): Promise<Reply> {
  const fallback: Failure = action.kind === 'create' ? uncertainCreate : {kind:'error',error:failed};
  try { return await browser.runtime.sendMessage(action) ?? fallback; }
  catch { return fallback; }
}

function QR({value,message}: {value:string;message:string}) {
  const image = useRef<HTMLImageElement>(null);
  // A copy notice above the code can push its bottom edge out of the popup.
  useLayoutEffect(()=>{ image.current?.scrollIntoView({block:'nearest'}); },[message]);
  try {
    const svg = renderSVG(value,{ecc:'M',border:4});
    return <img ref={image} className="qr" alt="短縮URLのQRコード" src={'data:image/svg+xml,' + encodeURIComponent(svg)} />;
  } catch { return <p role="alert">QRコードを生成できませんでした。</p>; }
}

function LinkActions({url}: {url:string}) {
  const [message,notify] = useState('');
  const [show,setShow] = useState(false);
  const text = useRef<HTMLElement>(null);
  async function copy() {
    try { await navigator.clipboard.writeText(url); notify('短縮URLをコピーしました。'); }
    catch {
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
      notify('コピーできません。短縮URLを手動でコピーしてください。');
    }
  }
  return <>
    <bdi ref={text} className="url" dir="ltr">{url}</bdi>
    <div className="row">
      <button type="button" onClick={copy}>コピー</button>
      <button type="button" aria-expanded={show} onClick={()=>setShow(!show)}>QRコード{show?'を閉じる':''}</button>
    </div>
    <div role="status">{message}</div>
    {show && <QR value={url} message={message} />}
  </>;
}

function Popup() {
  const [mode,setMode] = useState<Mode>('create');
  const [url,setUrl] = useState('');
  const [source,setSource] = useState<Draft['source']>('manual');
  const [slug,setSlug] = useState('');
  const [title,setTitle] = useState('');
  const [problem,setProblem] = useState<Failure>();
  const [configured,setConfigured] = useState(false);
  const [connected,setConnected] = useState(false);
  const [busy,setBusy] = useState(true);
  const [note,notify] = useState('');
  const [result,setResult] = useState('');
  const [search,setSearch] = useState<SearchQuery & {page?: SearchResult}>(recent);
  const {query,favorites,trail,page} = search;
  const request = useRef(createRequest());
  const sending = useRef(false);

  function clearDraft() {
    setUrl(''); setSlug(''); setTitle(''); setSource('manual'); setResult(''); setProblem(undefined);
  }

  function edit(url: string, slug: string, title: string) {
    setUrl(url); setSlug(slug); setTitle(title);
    setProblem(request.current.retry(url,slug,title)); notify('');
  }

  function status(response: Reply, logout = false) {
    if (response.kind === 'error') notify(response.error);
    if (response.kind === 'status') {
      setConnected(response.connected);
      notify(response.warning ?? '');
      if (!response.connected) {
        if (logout) clearDraft();
        setSearch(recent);
        request.current = createRequest();
      }
    }
  }
  useEffect(() => {
    void (async () => {
      try {
        const draft: Prefill = await browser.runtime.sendMessage({kind:'draft'});
        if (draft.kind !== 'draft') throw new Error();
        setSource(draft.source);
        setUrl(draft.url);
        setConfigured(draft.configured);
        if (draft.configured) status(await send({kind:'status'}));
      } catch { notify(failed); }
      finally { setBusy(false); }
    })();
  }, []);

  async function submit(action: Command) {
    if (busy || sending.current) return;
    sending.current = true;
    setBusy(true);
    notify('');
    try {
      if (action.kind === 'list') {
        const params = {query,favorites,trail:action.trail};
        setSearch(params);
        const page = await readPage(send,params);
        setSearch({...params,page});
        return;
      }
      const response = await send(action);
      if (action.kind === 'create') {
        if (response.kind === 'created') {
          request.current.complete(action);
          setResult(response.shortUrl); setSearch(recent); setProblem(undefined);
        } else {
          const failure = request.current.reject(action,response);
          setProblem(failure);
          if (failure.uncertain) setSearch(recent);
        }
        return;
      }
      status(response,action.kind === 'logout');
    } finally { sending.current = false; setBusy(false); }
  }
  function changeMode(next: Mode) {
    setMode(next); notify('');
    if (next === 'search' && connected && !page && !query) void submit({kind:'list',trail:[]});
  }
  function filters(query: string, favorites: boolean) {
    setSearch({query,favorites,trail:[]});
    notify('');
  }
  const next = page?.kind === 'list' ? page.cursor : null;
  const invalid = createProblem(url,slug,title);
  return <>
    <header>
      <img width="32" height="32" src="/link-192.png" alt="" />
      <strong>shoug-link</strong>
      <small>検証用</small>
      {configured && <button type="button" disabled={busy} className="session"
        onClick={()=>submit({kind:connected?'logout':'login'})}>{connected?'ログアウト':'接続'}</button>}
    </header>
    <nav aria-label="操作">
      <button aria-pressed={mode==='create'} disabled={busy} onClick={()=>changeMode('create')}>リンクを短縮</button>
      <button aria-pressed={mode==='search'} disabled={busy} onClick={()=>changeMode('search')}>検索・最近のリンク</button>
    </nav>
    {!busy && !connected && <p className="warning">{configured?'接続するとリンクを作成・検索できます。':notConfigured}</p>}
    {mode==='create' && result ? <>
      <h1>短縮URLを作成しました。</h1>
      <section><LinkActions key={result} url={result} /></section>
      <button type="button" onClick={clearDraft}>別のURLを短縮</button>
    </> : mode==='create' ? <>
      <form onSubmit={e=>{
        e.preventDefault();
        if (!connected || busy || invalid || result) return;
        const intent = request.current.begin(url,slug,title);
        if (intent) void submit(intent);
        else setProblem({kind:'error',error:expiredCreate});
      }}>
        <label htmlFor="url">{{page:'現在のページ',link:'選択したリンク',invalid:'リンク',manual:'リンク'}[source]}のURL</label>
        <textarea id="url" value={url} dir="ltr" rows={3} required disabled={busy}
          placeholder="https://example.com/" spellCheck={false} autoComplete="off" aria-describedby="privacy"
          onChange={e=>{edit(e.target.value,slug,title);setSource('manual');}} />
        <p id="privacy">クエリやフラグメントに秘密情報が含まれていないか、送信前にご確認ください。</p>
        <label htmlFor="title">名前（任意）</label>
        <input id="title" value={title} disabled={busy} placeholder="あとで検索する名前" autoComplete="off"
          onChange={e=>edit(url,slug,e.target.value)} />
        <label htmlFor="slug">スラッグ（任意）</label>
        <input id="slug" value={slug} disabled={busy} placeholder="空欄なら自動生成" autoComplete="off" spellCheck={false}
          onChange={e=>edit(url,e.target.value,title)} />
        {(source==='invalid' || url) && invalid && <p role="alert">{invalid}</p>}
        {problem && !busy && <p role="alert">{problem.error}</p>}
        <button className="main" disabled={!connected || busy || !!invalid}>
          {problem?.uncertain?'同じ内容で再試行':'短縮URLを作成'}
        </button>
      </form>
    </> : <>
      <form onSubmit={e=>{e.preventDefault();if(connected) void submit({kind:'list',trail:[]});}}>
        <label htmlFor="query">リンクを検索</label>
        <div className="row">
          <input type="search" id="query" disabled={busy} value={query} placeholder="空欄で最近のリンク"
            autoComplete="off" onChange={e=>filters(e.target.value,favorites)} />
          <button className="main" disabled={!connected || busy}>検索</button>
        </div>
        <label className="row favorites">
          <input type="checkbox" disabled={busy} checked={favorites} onChange={e=>filters(query,e.target.checked)}/>
          お気に入りのみ
        </label>
      </form>
      {page?.kind==='error' && <>
        <p role="alert">{page.error}</p>
        <button type="button" disabled={busy} onClick={()=>submit({kind:'list',trail})}>再試行</button>
      </>}
      {page?.kind==='list' && <div role="status">
        {page.items.length ? (trail.length+1)+'ページ目・'+page.items.length+'件' : '該当するリンクはありません。'}
      </div>}
      {page?.kind==='list' && page.items.map(item => <section key={item.id} aria-label={item.title || item.site}>
        <bdi>{item.title || item.site}</bdi>
        {item.title && <small>{item.site}</small>}
        <LinkActions url={item.shortUrl} />
      </section>)}
      {page && (trail.length>0 || next) && <div className="row pages" role="group" aria-label="ページ移動">
        <button type="button" disabled={busy || !trail.length}
          onClick={()=>submit({kind:'list',trail:trail.slice(0,-1)})}>前の10件</button>
        <button type="button" disabled={busy || !next}
          onClick={()=>next && submit({kind:'list',trail:[...trail,next]})}>次の10件</button>
      </div>}
    </>}
    <div role="status" aria-live="polite">{busy?'処理中…':note}</div>
  </>;
}

createRoot(document.getElementById('app')!).render(<Popup />);
