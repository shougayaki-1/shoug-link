import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { LinkActions } from './LinkActions';
import { LinkSearch, recent } from './LinkSearch';
import {
  createFieldProblem, createRequest, destinationHost, expiredRequest, failed, notConfigured, uncertainCreate,
  type CreateIssue, type ResumeOption,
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
  const [options,setOptions] = useState<ResumeOption[]>([]);
  const [configured,setConfigured] = useState(false);
  const [connected,setConnected] = useState(false);
  const [sessionPending,setSessionPending] = useState<'status'|'login'|'logout'|null>('status');
  const [busy,setBusy] = useState(true);
  const [note,notify] = useState('');
  const [result,setResult] = useState<{shortUrl:string; host?:string; sentTitle?:string}>();
  const [search,setSearch] = useState(recent);
  const request = useRef(createRequest());
  const sending = useRef(false);
  const focusInput = useRef(false);

  useLayoutEffect(()=>{
    if (!focusInput.current) return;
    focusInput.current = false;
    document.getElementById('url')?.focus();
  },[url,slug,title,result]);

  function clearDraft() {
    setUrl(''); setSlug(''); setTitle(''); setSource('manual'); setResult(undefined); setProblem(undefined);
    setOptions(request.current.options());
  }

  function edit(url: string, slug: string, title: string) {
    setUrl(url); setSlug(slug); setTitle(title);
    setProblem(request.current.retry(url,slug,title)); notify('');
    setOptions(request.current.options({url,slug,title}));
  }

  function status(response: Reply, logout = false) {
    if (response.kind === 'error') notify(response.error);
    if (response.kind === 'status') {
      setConnected(response.connected);
      notify(response.warning ?? '');
      if (!response.connected) {
        request.current = createRequest();
        if (logout) clearDraft();
        setSearch(recent);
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
      finally { setSessionPending(null); setBusy(false); }
    })();
  }, []);

  async function submit(action: Command) {
    if (busy || sending.current) return;
    sending.current = true;
    setSessionPending(action.kind==='create' ? null : action.kind);
    setBusy(true);
    notify('');
    try {
      const response = await send(action);
      if (action.kind === 'create') {
        if (response.kind === 'created') {
          request.current.complete(action);
          setResult({shortUrl:response.shortUrl,host:destinationHost(action.destinationUrl),sentTitle:action.title});
          setSearch(recent); setProblem(undefined);
          setOptions(request.current.options());
        } else {
          const failure = request.current.reject(action,response);
          setProblem(failure);
          setOptions(request.current.options({url,slug,title}));
          if (failure.uncertain) setSearch(recent);
        }
        return;
      }
      status(response,action.kind === 'logout');
    } finally { sending.current = false; setSessionPending(null); setBusy(false); }
  }
  function changeMode(next: Mode) {
    setMode(next); notify('');
  }
  function restore(id:number) {
    if (busy || sending.current) return;
    const next = request.current.restore(id,result ? undefined : {url,slug,title});
    if (!next) return;
    focusInput.current = true;
    setResult(undefined); setSource('manual');
    edit(next.url,next.slug,next.title);
  }
  const invalid = createFieldProblem(url,slug,title);
  const visible = invalid && (source==='invalid' || url) ? invalid : undefined;
  const host = destinationHost(url);
  const progress = sessionPending==='status' ? '接続状態を確認しています。' : sessionPending==='login'
    ? '接続結果を待っています。' : sessionPending==='logout' ? 'ログアウトしています。' : '作成結果を待っています。';
  function validation(field:'url'|'title'|'slug') {
    return visible?.field===field ? <p id={'error-'+field} role="alert">{visible.message}</p> : null;
  }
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
      <section><LinkActions key={result.shortUrl} url={result.shortUrl} sentTitle={result.sentTitle} destination={result.host} /></section>
      <button type="button" disabled={busy} onClick={clearDraft}>別のURLを短縮</button>
    </> : mode==='create' ? <>
      <form onSubmit={e=>{
        e.preventDefault();
        if (!connected || busy || sending.current || invalid || result || problem?.expired) return;
        const intent = request.current.begin(url,slug,title);
        if (intent) void submit(intent);
        else setProblem(expiredRequest);
      }}>
        <label htmlFor="url">{{page:'現在のページ',link:'選択したリンク',invalid:'リンク',manual:'リンク'}[source]}のURL</label>
        <textarea id="url" value={url} dir="ltr" rows={3} required disabled={busy}
          placeholder="https://example.com/" spellCheck={false} autoComplete="off" aria-invalid={visible?.field==='url' || undefined}
          aria-describedby={[host && 'destination-host','privacy',visible?.field==='url' && 'error-url'].filter(Boolean).join(' ')}
          onChange={e=>{edit(e.target.value,slug,title);setSource('manual');}} />
        {validation('url')}
        {host && <p id="destination-host">転送先のホスト：<bdi dir="ltr">{host}</bdi></p>}
        <p id="privacy">クエリやフラグメントに秘密情報が含まれていないか、送信前にご確認ください。</p>
        <label htmlFor="title">名前（任意）</label>
        <input id="title" value={title} disabled={busy} placeholder="あとで検索する名前" autoComplete="off"
          aria-invalid={visible?.field==='title' || undefined} aria-describedby={visible?.field==='title' ? 'error-title' : undefined}
          onChange={e=>edit(url,slug,e.target.value)} />
        {validation('title')}
        <label htmlFor="slug">スラッグ（任意）</label>
        <input id="slug" value={slug} disabled={busy} placeholder="空欄なら自動生成" autoComplete="off" spellCheck={false}
          aria-invalid={visible?.field==='slug' || undefined} aria-describedby={visible?.field==='slug' ? 'error-slug' : undefined}
          onChange={e=>edit(url,e.target.value,title)} />
        {validation('slug')}
        {problem && !busy && <p role="alert">{problem.error}</p>}
        {problem?.uncertain && !busy && <button type="button" onClick={()=>{setSearch(recent);changeMode('search');}}>最近のリンクを確認</button>}
        {!problem?.expired && <button className="main" disabled={!connected || busy || !!invalid}>
          {problem?.uncertain?'同じ内容で再試行':'短縮URLを作成'}
        </button>}
      </form>
    </> : connected && !busy && <LinkSearch search={search} update={setSearch} send={send} />}
    {mode==='create' && connected && options.length>0 && <section className="resume" aria-label="入力を戻す">
      <b>入力を戻す</b>
      <small>選んでも送信されません。この画面を閉じると消えます。</small>
      {options.map(({id,label})=><button key={id} type="button" disabled={busy}
        onClick={()=>restore(id)}><bdi>{label}</bdi></button>)}
    </section>}
    <div role="status" aria-live="polite">{busy ? progress : note}</div>
  </>;
}

createRoot(document.getElementById('app')!).render(<Popup />);
