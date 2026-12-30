import { useEffect, useRef, useState } from 'react';
import { Action, ActionPanel, Clipboard, Form } from '@raycast/api';
import {
  createFieldProblem, createRequest, destinationHost, expiredRequest, isDestination, uncertainCreate,
  type CreateFields, type CreateIssue, type ResumeOption,
} from '@shoug-link/quick-links/input';
import { Access, type Execute } from './access';
import { Search } from './search';

function Create({execute,clipboard}: {execute:Execute;clipboard:boolean}) {
  const [fields,setFields] = useState<CreateFields>({url:'',slug:'',title:''});
  const {url,slug,title} = fields;
  const current = useRef(fields);
  const [busy,setBusy] = useState(clipboard);
  const [result,setResult] = useState<{shortUrl:string; host?:string; sentTitle?:string}>();
  const [showEmptyError,setShowEmptyError] = useState(false);
  const [issue,setIssue] = useState<CreateIssue>();
  const [options,setOptions] = useState<ResumeOption[]>([]);
  const request = useRef(createRequest());
  const writing = useRef(false);
  const invalid = createFieldProblem(url,slug,title);
  const inline = invalid && (fields[invalid.field] || showEmptyError) ? invalid : undefined;
  const host = destinationHost(url);

  function display(next:CreateFields) {
    current.current = next;
    setFields(next);
  }

  useEffect(()=>{
    if (!clipboard) return;
    let closed = false;
    void Clipboard.readText().then(value => {
      if (closed) return;
      const text = value?.trim();
      if (isDestination(text)) display({url:text,slug:'',title:''});
      else setIssue({kind:'error',error:'クリップボードに短縮できるURLがありません。'});
    }).catch(()=>{ if (!closed) setIssue({kind:'error',error:'クリップボードを読み取れませんでした。'}); })
      .finally(()=>{ if (!closed) setBusy(false); });
    return ()=>{ closed=true; };
  },[clipboard]);

  function active() {
    return !busy && !writing.current && current.current===fields;
  }

  function edit(next:CreateFields) {
    if (!active()) return;
    display(next); setResult(undefined);
    setIssue(request.current.retry(next.url,next.slug,next.title));
    setOptions(request.current.options(next));
  }

  async function submit(input:CreateFields) {
    if (!active() || result || issue?.expired ||
        input.url!==url || (input.slug ?? '')!==slug || (input.title ?? '')!==title) return false;
    if (invalid) { setShowEmptyError(true); return false; }
    const intent = request.current.begin(url,slug,title);
    if (!intent) { setIssue(expiredRequest); return; }
    writing.current = true;
    setBusy(true); setIssue(undefined);
    try {
      const response = await execute(intent).catch(()=>uncertainCreate);
      // Old native actions must not be able to resubmit this snapshot.
      display({...fields});
      if (response.kind === 'created') {
        request.current.complete(intent);
        setShowEmptyError(false);
        setResult({shortUrl:response.shortUrl,host:destinationHost(intent.destinationUrl),sentTitle:intent.title});
      }
      else setIssue(request.current.reject(intent,response));
      setOptions(request.current.options(response.kind==='created' ? undefined : fields));
    } finally { writing.current=false; setBusy(false); }
  }

  const resume = options.length>0 && <ActionPanel.Section title="入力を戻す">
    {options.map(({id,label})=><Action key={id} title={label} onAction={()=>{
      if (!active()) return;
      const next = request.current.restore(id,result ? undefined : fields);
      if (next) edit(next);
    }} />)}
  </ActionPanel.Section>;
  const hint = options.length>0 && <Form.Description title="入力を戻す"
    text={'⌘K から選択できます（'+options.length+'件）。選んでも送信されません。この画面を閉じると消えます。'} />;
  if (result) return <Form actions={<ActionPanel>
    <Action.CopyToClipboard title="短縮URLをコピー" content={result.shortUrl} />
    <Action title="別のURLを短縮" onAction={()=>edit({url:'',slug:'',title:''})} />
    {resume}
  </ActionPanel>}>
    <Form.Description title="作成した短縮URL" text={result.shortUrl} />
    {result.host && <Form.Description title="転送先のホスト" text={result.host} />}
    {result.sentTitle && <Form.Description title="送信した名前" text={result.sentTitle} />}
    {hint}
  </Form>;
  return <Form isLoading={busy} actions={busy ? undefined : <ActionPanel>
    {issue?.uncertain && <Action.Push title="最近のリンクを確認" target={<Search execute={execute} favorites={false} />} />}
    {!issue?.expired && <Action.SubmitForm title={issue?.uncertain?'同じ内容で再試行':'短縮URLを作成'} onSubmit={submit} />}
    {resume}
  </ActionPanel>}>
    <Form.TextField id="url" title="転送先URL" value={url} placeholder="https://example.com/"
      onChange={url=>edit({...fields,url})} storeValue={false} error={inline?.field==='url' ? inline.message : undefined} />
    {host && <Form.Description title="転送先のホスト" text={host} />}
    <Form.TextField id="title" title="名前" value={title} placeholder="あとで検索する名前（任意）"
      onChange={title=>edit({...fields,title})} storeValue={false} error={inline?.field==='title' ? inline.message : undefined} />
    <Form.TextField id="slug" title="スラッグ" value={slug} placeholder="空欄なら自動生成"
      onChange={slug=>edit({...fields,slug})} storeValue={false} error={inline?.field==='slug' ? inline.message : undefined} />
    <Form.Description text="クエリやフラグメントに秘密情報が含まれていないか、送信前にご確認ください。" />
    {issue && <Form.Description title="確認" text={issue.error} />}
    {!busy && hint}
  </Form>;
}

export function CreateLink({clipboard}: {clipboard:boolean}) {
  return <Access>{execute=><Create execute={execute} clipboard={clipboard} />}</Access>;
}
export default function Command() { return <CreateLink clipboard={false} />; }
