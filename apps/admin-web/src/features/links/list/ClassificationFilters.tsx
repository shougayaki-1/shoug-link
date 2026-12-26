import { CatalogEditor } from './CatalogEditor.tsx';
import { useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import TextField from '@mui/material/TextField';
import { webMutation } from '../quick-create/internal.ts';
import { useClassificationChoices } from './useClassificationChoices.ts';
import { folder, tag } from '@shoug-link/admin-contract/links';
import type { ListQuery } from './model.ts';

export function ClassificationFilters({draft,onChange}:{draft:ListQuery;onChange:(value:ListQuery)=>void}) {
  const [open,setOpen]=useState(Boolean(draft.folderId||draft.tagIds));
  const [name,setName]=useState('');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const pending=useRef<{path:string;body:object;key:string}|null>(null);
  const sending=useRef(false);
  async function create(resource:'folders'|'tags') {
    if (sending.current || !name.trim()) return;
    const path='/internal/api/'+resource;
    const body=resource==='folders'?{name:name.trim(),parentId:draft.folderId??null}:{name:name.trim()};
    if (pending.current && (pending.current.path!==path || JSON.stringify(pending.current.body)!==JSON.stringify(body))) {
      setMessage('直前の作成結果が不明です。同じ操作を再試行してください。');
      return;
    }
    pending.current??={path,body,key:crypto.randomUUID()};
    sending.current=true;
    setBusy(true);
    try {
      const {sent,response}=await webMutation(path,'POST',pending.current.key,body);
      if (sent && [409,422].includes(response.status)) {
        pending.current=null;
        setMessage(response.status===409?'同じ名前の分類があります。':'名前と親フォルダを確認してください。');
        return;
      }
      if (!sent || [401,403].includes(response.status)) {
        setMessage('ログイン状態と分類の作成権限を確認してください。');
        return;
      }
      if (response.status!==201) throw Error();
      const saved=(resource==='folders'?folder:tag).parse(await response.json());
      setName('');
      pending.current=null;
      setMessage(saved.name+'を作成しました。');
      invalidate();
    } catch {
      setMessage('結果を確認できません。同じ操作を再試行してください。');
    } finally {
      sending.current=false;
      setBusy(false);
    }
  }
  const {choices,failed,retry,invalidate}=useClassificationChoices(open);
  const selected=draft.tagIds?.split(',')??[];
  const missing=choices && (draft.folderId && !choices.folders.some(f=>f.id===draft.folderId) ||
    selected.some(id=>!choices.tags.some(tag=>tag.id===id)));
  return <Box sx={{gridColumn:'1 / -1',minWidth:0}}>
    <Button aria-expanded={open} onClick={()=>setOpen(!open)}>
      フォルダ・タグ{draft.folderId||selected.length?'（指定あり）':''}
    </Button>
    {open && <>
      {failed && <Box role="alert">分類を取得できませんでした。<Button onClick={retry}>再試行</Button></Box>}
      {!failed && !choices && <Box role="status">分類を読み込み中…</Box>}
      {choices && <>
        <Box component="select" aria-label="フォルダ" value={draft.folderId??''}
          onChange={event=>onChange({...draft,folderId:event.target.value||undefined})}
          sx={{display:'block',width:'100%',minHeight:48,font:'inherit',color:'text.primary',bgcolor:'background.paper',borderRadius:2}}>
          <option value="">すべてのフォルダ</option>
          {choices.folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}
        </Box>
        {choices.tags.length>0 && <Box component="fieldset" sx={{minWidth:0,border:0,p:0,m:0,mt:1}}>
          <legend>すべて含むタグ（最大10件）</legend>
          {choices.tags.map(tag=>{
            const checked=selected.includes(tag.id);
            return <FormControlLabel key={tag.id} label={tag.name} sx={{m:0,minHeight:48,overflowWrap:'anywhere'}}
              control={<Checkbox checked={checked} disabled={!checked&&selected.length>=10}
                onChange={()=>onChange({...draft,tagIds:(checked?selected.filter(id=>id!==tag.id):[...selected,tag.id]).join(',')||undefined})} />} />;
          })}
        </Box>}
        <Box component="details" sx={{mt:1}}>
          <summary style={{lineHeight:'48px',cursor:'pointer'}}>分類を作成</summary>
          <TextField label="分類名" fullWidth value={name} disabled={busy}
            onKeyDown={event=>{if (event.key==='Enter') event.preventDefault();}}
            onChange={event=>{setName(event.target.value);setMessage('');}} />
          <Button disabled={busy||!name.trim()||Boolean(missing)} onClick={()=>create('folders')}>
            {draft.folderId?'選択フォルダ内に作成':'最上位にフォルダを作成'}
          </Button>
          <Button disabled={busy||!name.trim()} onClick={()=>create('tags')}>タグを作成</Button>
        </Box>
        <CatalogEditor choices={choices} refresh={notice=>{setMessage(notice);invalidate();}} />
        {missing && <Box role="alert">指定した分類が見つかりません。条件を解除してください。</Box>}
      </>}
      {message && <Box role="status" sx={{overflowWrap:'anywhere'}}>{message}</Box>}
      {(draft.folderId||selected.length>0) && <Button onClick={()=>onChange({...draft,folderId:undefined,tagIds:undefined})}>分類を解除</Button>}
    </>}
  </Box>;
}
