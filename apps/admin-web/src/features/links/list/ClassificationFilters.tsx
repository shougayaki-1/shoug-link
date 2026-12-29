import { CatalogEditor } from './CatalogEditor.tsx';
import { useEffect, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import TextField from '@mui/material/TextField';
import { webMutation } from '../quick-create/internal.ts';
import { retryTime, withinRetryWindow, type RetryTime } from '../retry-window.ts';
import type { useClassificationChoices } from './useClassificationChoices.ts';
import { folder, tag } from '@shoug-link/admin-contract/links';
import type { ListQuery } from './model.ts';

type Catalog = ReturnType<typeof useClassificationChoices>;
type Creation = {
  resource: 'folders' | 'tags'; key: string; parentName?: string; startedAt: RetryTime; expired?: boolean;
  body: { name: string; parentId?: string | null };
};

// The filter sheet may be dismissed while a request is in flight. Keep the
// exact intent outside it, including the parent selected at submission.
export function useCatalogCreation(invalidate: () => void) {
  const [name, setName] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<Creation>();
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const hasDraft = Boolean(name || pending);
  useEffect(() => {
    if (!hasDraft) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasDraft]);

  function finish() {
    if (!pending || sending.current || !window.confirm('作成結果は未確認です。入力と再試行情報を破棄し、分類を再取得しますか？ 作成済みの分類は削除されません。')) return;
    setPending(undefined);
    setName('');
    setMessage('再試行を終了しました。作成済みかどうかを分類一覧で確認してください。');
    invalidate();
  }

  async function create(resource: Creation['resource'], parent?: {id:string;name:string}) {
    if (sending.current || pending?.expired || (!pending && !name.trim())) return;
    if (pending && !withinRetryWindow(pending.startedAt)) {
      setPending({ ...pending, expired:true });
      setMessage('');
      return;
    }
    const attempt = pending ?? {
      resource, key: crypto.randomUUID(), startedAt:retryTime(), parentName:parent?.name,
      body: resource === 'folders' ? { name: name.trim(), parentId: parent?.id ?? null } : { name: name.trim() },
    };
    sending.current = true;
    setBusy(true);
    setPending(attempt);
    setMessage('');
    try {
      const { sent, response } = await webMutation('/internal/api/' + attempt.resource, 'POST', attempt.key, attempt.body);
      // A rejected retry cannot settle the first POST. Keep the original
      // key, parent and name until a matching receipt or explicit dismissal.
      if (pending && (!sent || response.status !== 201)) {
        setMessage('再試行できませんでした。最初の作成結果は未確認です。');
        return;
      }
      if (sent && [409, 422].includes(response.status)) {
        setPending(undefined);
        setMessage(response.status === 409 ? '同じ名前の分類があります。' : '名前と親フォルダを確認してください。');
        return;
      }
      if (!sent || [401, 403].includes(response.status)) {
        setMessage('ログイン状態と分類の作成権限を確認してください。');
        return;
      }
      if (response.status !== 201 || response.headers.get('content-type')?.split(';')[0] !== 'application/json') throw Error();
      const saved = (attempt.resource === 'folders' ? folder : tag).parse(await response.json());
      if (saved.name !== attempt.body.name.normalize('NFC') || ('parentId' in saved && saved.parentId !== attempt.body.parentId)) throw Error();
      setName('');
      setPending(undefined);
      setMessage(saved.name + 'を作成しました。');
      invalidate();
    } catch {
      setMessage('結果を確認できません。同じ操作を再試行してください。');
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return { name, setName, message, setMessage, busy, pending, create, finish };
}

export function ClassificationFilters({ draft, onChange, catalog, creation, managing }: {
  draft: ListQuery; onChange: (value: ListQuery) => void; catalog: Catalog;
  creation: ReturnType<typeof useCatalogCreation>; managing: boolean;
}) {
  const { name, setName, message, setMessage, busy, pending, create, finish } = creation;
  const { choices, failed, retry, invalidate } = catalog;
  const selected=draft.tagIds?.split(',')??[];
  const parent=choices?.folders.find(f=>f.id===draft.folderId);
  const missing=choices && (draft.folderId && !parent ||
    selected.some(id=>!choices.tags.some(tag=>tag.id===id)));
  return <Box sx={{minWidth:0}}>
      {failed && <Box role="alert">分類を取得できませんでした。<Button onClick={retry}>再試行</Button></Box>}
      {!failed && !choices && <Box role="status">分類を読み込み中…</Box>}
      {choices && <>
        {!(managing && pending) && <Box component="label" sx={{display:'block'}}>{managing ? '新しいフォルダの作成先' : 'フォルダ'}
        <Box component="select" aria-label={managing ? '新しいフォルダの作成先' : 'フォルダ'} value={draft.folderId??''}
          onChange={event=>onChange({...draft,folderId:event.target.value||undefined})}
          sx={{display:'block',width:'100%',minHeight:48,font:'inherit',color:'text.primary',bgcolor:'background.paper',borderRadius:2}}>
          <option value="">{managing ? '最上位' : 'すべてのフォルダ'}</option>
          {draft.folderId && !parent && <option value={draft.folderId} disabled>選択したフォルダが見つかりません</option>}
          {choices.folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}
        </Box></Box>}
        {!managing && choices.tags.length>0 && <Box component="fieldset" sx={{minWidth:0,border:0,p:0,m:0,mt:1}}>
          <legend>すべて含むタグ（最大10件）</legend>
          {choices.tags.map(tag=>{
            const checked=selected.includes(tag.id);
            return <FormControlLabel key={tag.id} label={tag.name} sx={{m:0,minHeight:48,overflowWrap:'anywhere'}}
              control={<Checkbox checked={checked} disabled={!checked&&selected.length>=10}
                onChange={()=>onChange({...draft,tagIds:(checked?selected.filter(id=>id!==tag.id):[...selected,tag.id]).join(',')||undefined})} />} />;
          })}
        </Box>}
        <Box component="details" open={managing || !!pending || undefined} sx={{mt:1}}>
          <summary style={{lineHeight:'48px',cursor:'pointer'}}>分類を作成</summary>
          <TextField label="分類名" fullWidth value={name} disabled={!!pending}
            onKeyDown={event=>{if (event.key==='Enter') event.preventDefault();}}
            onChange={event=>{setName(event.target.value);setMessage('');}} />
          {pending ? <>
          <Box sx={{overflowWrap:'anywhere'}}>{pending.resource === 'folders'
            ? '送信時のフォルダ作成先　' + (pending.parentName ?? '最上位') : '送信した操作　タグを作成'}</Box>
          {!pending.expired && <Button disabled={busy} onClick={() => create(pending.resource)}>
            {busy ? '作成中…' : '同じ操作を再試行'}
          </Button>}</> : <>
          <Button disabled={!name.trim()||Boolean(draft.folderId && !parent)} onClick={()=>create('folders', parent)}>
            {draft.folderId?'選択フォルダ内に作成':'最上位にフォルダを作成'}
          </Button>
          <Button disabled={!name.trim()} onClick={()=>create('tags')}>タグを作成</Button>
          </>}
        </Box>
        <CatalogEditor managing={managing} creating={busy} choices={choices} refresh={notice=>{setMessage(notice);invalidate();}} />
        {missing && <Box role="alert">指定した分類が見つかりません。条件を解除してください。</Box>}
      </>}
      {message && <Box role="status" sx={{overflowWrap:'anywhere'}}>{message}</Box>}
      {pending && !busy && <>
        {!choices && <Box sx={{overflowWrap:'anywhere'}}>作成結果が未確認の{pending.resource === 'folders' ? 'フォルダ' : 'タグ'}　{pending.body.name}</Box>}
        {pending.expired && <Box role="alert">再試行できる時間を過ぎました。最初の作成結果は未確認です。</Box>}
        <Button onClick={finish}>再試行を終了して分類を再取得</Button>
      </>}
      {!managing && (draft.folderId||selected.length>0) && <Button onClick={()=>onChange({...draft,folderId:undefined,tagIds:undefined})}>分類を解除</Button>}
  </Box>;
}
