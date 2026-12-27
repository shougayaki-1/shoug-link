import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { renderSVG } from 'uqr';
import { createRequest, failed, isDestination, notConfigured } from '@shoug-link/quick-links/input';
import type { Action, Reply, Item } from '@shoug-link/quick-links';
import type { Draft } from '../../lib/selection';
import './style.css';

type Mode = 'create'|'search';
type List = Extract<Reply,{kind:'list'}>;
type Prefill = Draft & {kind:'draft'; configured:boolean};

async function send(action: Action): Promise<Reply> {
  try { return await browser.runtime.sendMessage(action) ?? {kind:'error',error:failed}; }
  catch { return {kind:'error',error:failed}; }
}

function QR({value}: {value:string}) {
  try {
    const svg = renderSVG(value,{ecc:'M',border:4});
    return <img className="qr" alt="短縮URLのQRコード" src={'data:image/svg+xml,' + encodeURIComponent(svg)} />;
  } catch { return <p role="alert">QRコードを生成できませんでした。</p>; }
}

function LinkActions({url}: {url:string}) {
  const [message,notify] = useState('');
  const [show,setShow] = useState(false);
  async function copy() {
    try { await navigator.clipboard.writeText(url); notify('短縮URLをコピーしました。'); }
    catch { notify('コピーできません。表示されたURLを選択してコピーしてください。'); }
  }
  return <>
    <bdi className="url" dir="ltr">{url}</bdi>
    <div className="row">
      <button type="button" onClick={copy}>コピー</button>
      <button type="button" aria-expanded={show} onClick={()=>setShow(!show)}>QRコード{show?'を閉じる':''}</button>
    </div>
    <div role="status">{message}</div>
    {show && <QR value={url} />}
  </>;
}

function Popup() {
  const [mode,setMode] = useState<Mode>('create');
  const [url,setUrl] = useState('');
  const [source,setSource] = useState<Draft['source']>('manual');
  const [slug,setSlug] = useState('');
  const [configured,setConfigured] = useState(false);
  const [connected,setConnected] = useState(false);
  const [busy,setBusy] = useState(true);
  const [note,notify] = useState('');
  const [result,setResult] = useState('');
  const [query,setQuery] = useState('');
  const [list,setList] = useState<List>();
  const request = useRef(createRequest());

  function status(response: Reply) {
    if (response.kind === 'error') notify(response.error);
    if (response.kind === 'status') {
      setConnected(response.connected);
      notify(response.warning ?? '');
      if (!response.connected) {
        setResult(''); setQuery(''); setList(undefined);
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

  async function submit(action: Action) {
    if (busy) return;
    setBusy(true);
    notify('');
    try {
      const response = await send(action);
      status(response);
      if (response.kind === 'created') {
        if (action.kind === 'create') request.current.complete(action);
        setResult(response.shortUrl); setList(undefined);
      }
      if (response.kind === 'list') {
        setList(response);
        notify(response.items.length ? '' : '該当するリンクはありません。');
      }
    } finally { setBusy(false); }
  }
  function changeMode(next: Mode) {
    setMode(next); notify('');
    if (next === 'search' && connected && !list && !query) void submit({kind:'list'});
  }
  const validUrl = isDestination(url.trim());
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
      <button type="button" onClick={()=>{
        setUrl(''); setSlug(''); setSource('manual'); setResult(''); notify('');
      }}>別のURLを短縮</button>
    </> : mode==='create' ? <>
      <form onSubmit={e=>{
        e.preventDefault();
        if (connected && validUrl && !result) void submit(request.current.begin(url,slug));
      }}>
        <label htmlFor="url">{{page:'現在のページ',link:'選択したリンク',invalid:'リンク',manual:'リンク'}[source]}のURL</label>
        <textarea id="url" value={url} dir="ltr" rows={3} required maxLength={4096} disabled={busy}
          placeholder="https://example.com/" spellCheck={false} autoComplete="off" aria-describedby="privacy"
          onChange={e=>{setUrl(e.target.value);setSource('manual');setResult('');notify('');}} />
        {(source==='invalid' || (url && !validUrl)) && <p role="alert">認証情報を含まない HTTP または HTTPS のURLを入力してください。</p>}
        <p id="privacy">クエリやフラグメントに秘密情報が含まれていないか、送信前にご確認ください。</p>
        <label htmlFor="slug">スラッグ（任意）</label>
        <input id="slug" value={slug} disabled={busy} placeholder="空欄なら自動生成" maxLength={64}
          pattern="[A-Za-z0-9][A-Za-z0-9_\x2d]{0,63}" autoComplete="off" spellCheck={false}
          onChange={e=>{setSlug(e.target.value);setResult('');notify('');}} />
        <button className="main" disabled={!connected || busy || !validUrl}>短縮URLを作成</button>
      </form>
    </> : <>
      <form onSubmit={e=>{e.preventDefault();if(connected) void submit({kind:'list',q:query});}}>
        <label htmlFor="query">リンクを検索</label>
        <div className="row">
          <input type="search" id="query" disabled={busy} value={query} maxLength={256} placeholder="空欄で最近のリンク"
            autoComplete="off" onChange={e=>{setQuery(e.target.value); setList(undefined); notify('');}} />
          <button className="main" disabled={!connected || busy}>検索</button>
        </div>
      </form>
      {list?.items.map((item:Item) => <section key={item.id}>
        <bdi>{item.title || item.site}</bdi>
        {item.title && <small>{item.site}</small>}
        <LinkActions url={item.shortUrl} />
      </section>)}
      {list?.cursor && <button type="button" disabled={busy}
        onClick={()=>submit({kind:'list',q:query,cursor:list.cursor!})}>次の10件</button>}
    </>}
    <div role="status" aria-live="polite">{busy?'処理中…':note}</div>
  </>;
}

createRoot(document.getElementById('app')!).render(<Popup />);
