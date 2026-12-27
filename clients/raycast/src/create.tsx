import { useEffect, useRef, useState } from 'react';
import { Action, ActionPanel, Clipboard, Form } from '@raycast/api';
import { createRequest, failed, isDestination } from '@shoug-link/quick-links';
import { Access, type Execute } from './access';

function Create({execute,clipboard}: {execute:Execute;clipboard:boolean}) {
  const [url,setUrl] = useState('');
  const [slug,setSlug] = useState('');
  const [busy,setBusy] = useState(clipboard);
  const [result,setResult] = useState('');
  const [error,setError] = useState('');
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

  async function submit() {
    if (busy || writing.current || result) return;
    if (!isDestination(url.trim())) { setError('認証情報を含まない HTTP または HTTPS のURLを入力してください。'); return; }
    writing.current = true;
    setBusy(true); setError('');
    try {
      const intent = request.current.begin(url,slug);
      const response = await execute(intent);
      if (response.kind === 'created') { request.current.complete(intent); setResult(response.shortUrl); }
      else setError(response.kind === 'error' ? response.error : failed);
    } finally { writing.current=false; setBusy(false); }
  }

  if (result) return <Form actions={<ActionPanel>
    <Action.CopyToClipboard title="短縮URLをコピー" content={result} />
    <Action title="別のURLを短縮" onAction={()=>{
      setUrl(''); setSlug(''); setResult('');
    }} />
  </ActionPanel>}>
    <Form.Description title="作成した短縮URL" text={result} />
  </Form>;
  return <Form isLoading={busy} actions={busy ? undefined : <ActionPanel>
    <Action.SubmitForm title="短縮URLを作成" onSubmit={submit} />
  </ActionPanel>}>
    <Form.TextField id="url" title="転送先URL" value={url} placeholder="https://example.com/"
      onChange={value=>{ if(!busy){ setUrl(value); setError(''); } }} storeValue={false} />
    <Form.TextField id="slug" title="スラッグ" value={slug} placeholder="空欄なら自動生成"
      onChange={value=>{ if(!busy){ setSlug(value); setError(''); } }} storeValue={false} />
    <Form.Description text="クエリやフラグメントに秘密情報が含まれていないか、送信前にご確認ください。" />
    {error && <Form.Description title="確認" text={error} />}
  </Form>;
}

export function CreateLink({clipboard}: {clipboard:boolean}) {
  return <Access>{execute=><Create execute={execute} clipboard={clipboard} />}</Access>;
}
export default function Command() { return <CreateLink clipboard={false} />; }
