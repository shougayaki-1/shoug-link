import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { LinkActions } from './LinkActions';
import { LinkSearch, recent } from './LinkSearch';
import {
  createProblem, createRequest, expiredRequest, failed, notConfigured, uncertainCreate,
  type CreateIssue,
} from '@shoug-link/quick-links/input';
import type { Action, Reply } from '@shoug-link/quick-links';
import type { Draft } from '../../lib/selection';
import './style.css';

type Mode = 'create'|'search';
type Command = Exclude<Action,{kind:'list'|'primary'}>;
type Failure = Extract<Reply,{kind:'error'}>;
type Prefill = Draft & {kind:'draft'; configured:boolean};

async function send(action: Action): Promise<Reply> {
  const fallback: Failure = action.kind === 'create' ? uncertainCreate : {kind:'error',error:failed};
  try { return await browser.runtime.sendMessage(action) ?? fallback; }
  catch { return fallback; }
}

function Popup() {
  const [mode,setMode] = useState<Mode>('create');
  const [url,setUrl] = useState('');
  const [source,setSource] = useState<Draft['source']>('manual');
  const [slug,setSlug] = useState('');
  const [title,setTitle] = useState('');
  const [problem,setProblem] = useState<CreateIssue>();
  const [configured,setConfigured] = useState(false);
  const [connected,setConnected] = useState(false);
  const [busy,setBusy] = useState(true);
  const [note,notify] = useState('');
  const [result,setResult] = useState('');
  const [search,setSearch] = useState(recent);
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
  }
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
        if (!connected || busy || invalid || result || problem?.expired) return;
        const intent = request.current.begin(url,slug,title);
        if (intent) void submit(intent);
        else setProblem(expiredRequest);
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
        {problem?.uncertain && !busy && <button type="button" onClick={()=>{setSearch(recent);changeMode('search');}}>最近のリンクを確認</button>}
        {!problem?.expired && <button className="main" disabled={!connected || busy || !!invalid}>
          {problem?.uncertain?'同じ内容で再試行':'短縮URLを作成'}
        </button>}
      </form>
    </> : connected && !busy && <LinkSearch search={search} update={setSearch} send={send} />}
    <div role="status" aria-live="polite">{busy?'処理中…':note}</div>
  </>;
}

createRoot(document.getElementById('app')!).render(<Popup />);
