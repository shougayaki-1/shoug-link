import { useEffect, useRef, useState } from 'react';
import { Action, ActionPanel, Clipboard, Form } from '@raycast/api';
import { createProblem, createRequest, expiredCreate, isDestination } from '@shoug-link/quick-links';
import { Access, type Execute } from './access';
import { Search } from './search';

function Create({execute,clipboard}: {execute:Execute;clipboard:boolean}) {
  const [url,setUrl] = useState('');
  const [slug,setSlug] = useState('');
  const [title,setTitle] = useState('');
  const [busy,setBusy] = useState(clipboard);
  const [result,setResult] = useState('');
  const [error,setError] = useState('');
  const [retry,setRetry] = useState(false);
  const request = useRef(createRequest());
  const writing = useRef(false);

  useEffect(()=>{
    if (!clipboard) return;
    let closed = false;
    void Clipboard.readText().then(value => {
      if (closed) return;
      const text = value?.trim();
      if (isDestination(text)) setUrl(text);
      else setError('クリップボードに短縮できるURLがありません。');
    }).catch(()=>{ if (!closed) setError('クリップボードを読み取れませんでした。'); })
      .finally(()=>{ if (!closed) setBusy(false); });
    return ()=>{ closed=true; };
  },[clipboard]);

  function edit(url: string, slug: string, title: string) {
    if (busy) return;
    setUrl(url); setSlug(slug); setTitle(title);
    const issue = request.current.retry(url,slug,title);
    setError(issue?.error ?? ''); setRetry(!!issue);
  }

  async function submit() {
    if (busy || writing.current || result) return;
    const invalid = createProblem(url,slug,title);
    if (invalid) { setError(invalid); return; }
    const intent = request.current.begin(url,slug,title);
    if (!intent) { setError(expiredCreate); setRetry(false); return; }
    writing.current = true;
    setBusy(true); setError('');
    try {
      const response = await execute(intent);
      if (response.kind === 'created') { request.current.complete(intent); setResult(response.shortUrl); }
      else {
        const issue = request.current.reject(intent,response);
        setError(issue.error); setRetry(!!issue.uncertain);
      }
    } finally { writing.current=false; setBusy(false); }
  }

  if (result) return <Form actions={<ActionPanel>
    <Action.CopyToClipboard title="短縮URLをコピー" content={result} />
    <Action title="別のURLを短縮" onAction={()=>{
      setUrl(''); setSlug(''); setTitle(''); setResult(''); setRetry(false);
    }} />
  </ActionPanel>}>
    <Form.Description title="作成した短縮URL" text={result} />
  </Form>;
  return <Form isLoading={busy} actions={busy ? undefined : <ActionPanel>
    {retry && <Action.Push title="最近のリンクを確認" target={<Search execute={execute} favorites={false} />} />}
    <Action.SubmitForm title={retry?'同じ内容で再試行':'短縮URLを作成'} onSubmit={submit} />
  </ActionPanel>}>
    <Form.TextField id="url" title="転送先URL" value={url} placeholder="https://example.com/"
      onChange={value=>edit(value,slug,title)} storeValue={false} />
    <Form.TextField id="title" title="名前" value={title} placeholder="あとで検索する名前（任意）"
      onChange={value=>edit(url,slug,value)} storeValue={false} />
    <Form.TextField id="slug" title="スラッグ" value={slug} placeholder="空欄なら自動生成"
      onChange={value=>edit(url,value,title)} storeValue={false} />
    <Form.Description text="クエリやフラグメントに秘密情報が含まれていないか、送信前にご確認ください。" />
    {error && <Form.Description title="確認" text={error} />}
  </Form>;
}

export function CreateLink({clipboard}: {clipboard:boolean}) {
  return <Access>{execute=><Create execute={execute} clipboard={clipboard} />}</Access>;
}
export default function Command() { return <CreateLink clipboard={false} />; }
