import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import {
  classificationReceipt, folder, tag, updateFolderInput, updateTagInput,
} from '@shoug-link/admin-contract/links';
import { webMutation } from '../quick-create/internal.ts';
import { confirmDiscardRetry, retryTime, withinRetryWindow, type RetryTime } from '../retry-window.ts';
import type { useClassificationChoices } from './useClassificationChoices.ts';

type Choices=NonNullable<ReturnType<typeof useClassificationChoices>['choices']>;
type Resource='folders'|'tags';
type Selection={resource:Resource;id:string};
type Entry={name:string;value:string;etag:string};
type Pending={method:'PATCH'|'DELETE';key:string;body?:object;startedAt:RetryTime;expired?:boolean};
const selectStyle={display:'block',width:'100%',minHeight:48,mt:0.5,font:'inherit',borderRadius:2,
  color:'text.primary',bgcolor:'background.paper'};

function Details({selection,choices,close,complete}:{
  selection:Selection;choices:Choices;close:()=>void;complete:(message:string)=>void;
}) {
  const {resource,id}=selection;
  const path='/internal/api/'+resource+'/'+id;
  const isFolder=resource==='folders';
  const noun=isFolder?'フォルダ':'タグ';
  const [entry,setEntry]=useState<Entry>();
  const [name,setName]=useState('');
  const [value,setValue]=useState('');
  const [message,setMessage]=useState('');
  const [deleting,setDeleting]=useState(false);
  const [busy,setBusy]=useState(false);
  const [stale,setStale]=useState(false);
  const [pending,setPending]=useState<Pending>();
  const running=useRef(false);
  useEffect(()=>{
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
    async function read() {
      const response=await fetch(path,{headers:{'X-Shoug-Web':'1'},credentials:'same-origin',mode:'same-origin',
        redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal});
      const etag=response.headers.get('etag');
      if (response.status!==200 || !etag || !/^"[!#-~]{1,256}"$/.test(etag) ||
          response.headers.get('content-type')?.split(';')[0]!=='application/json') throw Error();
      const item=(isFolder?folder:tag).parse(await response.json());
      if (item.id!==id) throw Error();
      if (signal.aborted) return;
      const field=('parentId' in item?item.parentId:item.color)??'';
      setEntry({name:item.name,value:field,etag});
      setName(item.name);
      setValue(field);
    }
    read().catch(()=>{if (!controller.signal.aborted) setMessage('分類を取得できませんでした。閉じて再取得してください。');});
    return ()=>controller.abort();
  },[path,isFolder,id]);

  // Exclude the current folder and every descendant. The server checks again
  // against the live tree inside the write, including concurrent moves.
  const byId=new Map(choices.folders.map(item=>[item.id,item.parentId]));
  const parents=isFolder?choices.folders.filter(item=>{
    let cursor:string|null|undefined=item.id;
    while (cursor) {
      if (cursor===id) return false;
      cursor=byId.get(cursor);
    }
    return true;
  }):[];
  const unavailable=isFolder && entry?.value && !parents.some(item=>item.id===entry.value);
  const disabled=busy || stale || Boolean(pending);
  const changed=entry && (entry.name!==name.trim() || entry.value!==value);
  const dirty=Boolean(entry && (entry.name!==name || entry.value!==value));
  useEffect(()=>{
    if (!dirty && !busy && !pending) return;
    const warn=(event:BeforeUnloadEvent)=>event.preventDefault();
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty,busy,pending]);
  function dismiss() {
    if (running.current) return;
    if (pending && !stale) {
      if (!confirmDiscardRetry()) return;
    } else if (dirty && !window.confirm('分類の未保存の変更を破棄しますか？')) return;
    close();
  }
  async function apply() {
    if (!entry || running.current || stale || pending?.expired) return;
    if (pending && !withinRetryWindow(pending.startedAt)) {
      setPending({...pending,expired:true});
      return setMessage('再試行できる時間を過ぎました。最初の変更結果は未確認です。閉じて分類を再取得してください。');
    }
    let attempt=pending;
    if (!attempt) {
      if (deleting) attempt={method:'DELETE',key:crypto.randomUUID(),startedAt:retryTime()};
      else {
        const changes={
          ...(entry.name!==name.trim() && {name:name.trim()}),
          ...(entry.value!==value && (isFolder?{parentId:value||null}:{color:value||null})),
        };
        const result=(isFolder?updateFolderInput:updateTagInput).safeParse(changes);
        if (!result.success) return setMessage(isFolder?'名前と親フォルダを確認してください。':'名前と色の形式を確認してください。');
        attempt={method:'PATCH',key:crypto.randomUUID(),startedAt:retryTime(),body:result.data};
      }
    }
    running.current=true;
    setBusy(true);
    setMessage('');
    setPending(attempt);
    try {
      const {response,sent}=await webMutation(path,attempt.method,attempt.key,attempt.body,entry.etag);
      if (pending && (!sent || response.status!==200)) {
        return setMessage('再試行できませんでした。最初の変更結果は未確認です。');
      }
      if (response.status===401 || response.status===403) {
        setStale(true);
        return setMessage('ログイン状態と分類の操作権限を確認してください。');
      }
      if (!sent) throw Error();
      if ([404,412].includes(response.status)) {
        setStale(true);
        return setMessage('分類が変更または削除されています。閉じて最新の内容を確認してください。');
      }
      if (response.status===409 || response.status===422) {
        const code=(await response.json()).code;
        if (code==='idempotency_conflict') {
          setStale(true);
          return setMessage('操作の結果が一致しません。閉じて内容を確認してください。');
        }
        setPending(undefined);
        return setMessage(code==='classification_in_use'
          ? 'リンクや子フォルダがあるため削除できません。ゴミ箱内のリンクも確認してください。'
          :code==='classification_name_taken'?'同じ名前の分類があります。':'入力内容と移動先を確認してください。');
      }
      if (response.status!==200 || response.headers.get('content-type')?.split(';')[0]!=='application/json' ||
          classificationReceipt.parse(await response.json()).id!==id) throw Error();
      complete(noun+(deleting?'を削除しました。':'を更新しました。'));
    } catch {
      setMessage('結果が未確認です。同じ操作を再試行するか、閉じて内容を確認してください。');
    } finally {
      running.current=false;
      setBusy(false);
    }
  }
  return <Dialog open fullWidth onClose={dismiss} aria-labelledby="catalog-edit">
    <DialogTitle id="catalog-edit">{noun}{deleting?'を削除':'を編集'}</DialogTitle>
    <DialogContent dividers sx={{display:'grid',gap:2,minWidth:0}}>
      {!entry && !message && <Typography role="status">分類を読み込み中…</Typography>}
      {entry && (deleting
        ? <Typography sx={{overflowWrap:'anywhere'}}>「{entry.name}」を削除します。元に戻せません。リンクや子フォルダがある場合は削除できません。</Typography>
        : <>
          <TextField label={noun+'名'} value={name} disabled={disabled} onChange={e=>setName(e.target.value)}
            slotProps={{htmlInput:{maxLength:128}}} />
          {isFolder ? <Box component="label">親フォルダ
            <Box component="select" value={value} disabled={disabled||Boolean(unavailable)}
              sx={selectStyle} onChange={event=>setValue(event.target.value)}>
              <option value="">最上位</option>
              {parents.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
            </Box>
          </Box> : <TextField label="タグの色" value={value} disabled={disabled}
            onChange={e=>setValue(e.target.value)} helperText="例 #1A73E8　空欄で色を解除" />}
          {unavailable && <Typography role="alert">親フォルダが変更されています。閉じて再取得してください。</Typography>}
        </>)}
      {message && <Typography role="alert">{message}</Typography>}
    </DialogContent>
    <DialogActions sx={{flexWrap:'wrap'}}>
      {entry && !disabled && <Button color={deleting?'inherit':'error'}
        onClick={()=>{setDeleting(!deleting);setMessage('');}}>{deleting?'編集に戻る':'削除を確認'}</Button>}
      <Button disabled={busy} onClick={dismiss}>閉じる</Button>
      {entry && !stale && !pending?.expired && <Button color={deleting?'error':'primary'} variant="contained"
        disabled={busy||(!deleting && (!changed||!name.trim()||Boolean(unavailable)))} onClick={apply}>
        {pending&&!busy?'同じ操作を再試行':deleting?'削除する':'変更を保存'}
      </Button>}
    </DialogActions>
  </Dialog>;
}

export function CatalogEditor({choices,refresh,managing,creating}:{
  choices:Choices; managing:boolean; creating:boolean; refresh:(notice:string)=>void;
}) {
  const [selection,setSelection]=useState<Selection>();
  const [open,setOpen]=useState(false);
  if (!choices.folders.length && !choices.tags.length) return null;
  return <Box component="details" open={managing || undefined} sx={{mt:1}}>
    <summary style={{lineHeight:'48px',cursor:'pointer'}}>分類を管理</summary>
    <Box component="label">編集・削除する分類
      <Box component="select" sx={selectStyle} value={selection?selection.resource+'/'+selection.id:''} onChange={event=>{
        const [resource,id]=event.target.value.split('/');
        if (id && (resource==='folders'||resource==='tags')) setSelection({resource,id});
        else setSelection(undefined);
      }}>
        <option value="">選択してください</option>
        {(['folders','tags'] as const).map(resource=><optgroup key={resource} label={resource==='folders'?'フォルダ':'タグ'}>
          {choices[resource].map(option=><option key={option.id} value={resource+'/'+option.id}>{option.name}</option>)}
        </optgroup>)}
      </Box>
    </Box>
    <Button disabled={!selection || creating} onClick={()=>setOpen(true)}>分類の設定を開く</Button>
    {open && selection && <Details selection={selection} choices={choices}
      close={()=>refresh('')} complete={refresh} />}
  </Box>;
}
