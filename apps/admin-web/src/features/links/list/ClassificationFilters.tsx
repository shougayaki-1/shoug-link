import { useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import { folderPage, tagPage } from '@shoug-link/admin-contract/links';
import type { ListQuery } from './model.ts';

type Item = {id:string;name:string;parentId?:string|null};

async function load(resource:'folders'|'tags', signal:AbortSignal) {
  const items:Item[]=[];
  let cursor:string|null=null;
  do {
    const params=new URLSearchParams({limit:'200'});
    if (cursor) params.set('cursor',cursor);
    const response=await fetch('/internal/api/'+resource+'?'+params,{
      headers:{'X-Shoug-Web':'1'},credentials:'same-origin',mode:'same-origin',
      redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal,
    });
    if (response.status!==200 || response.headers.get('content-type')?.split(';')[0]!=='application/json') throw Error();
    const page=(resource==='folders'?folderPage:tagPage).parse(await response.json());
    for (const item of page.items) {
      if (item.id<=(items.at(-1)?.id??'')) throw Error();
      items.push(item);
    }
    cursor=page.nextCursor;
    if (cursor && (!page.items.length || cursor!==resource+'.'+items.at(-1)?.id)) throw Error();
  } while (cursor);
  return items;
}

function folderPaths(items:Item[]) {
  const byId=new Map(items.map(item=>[item.id,item]));
  return items.map(item=>{
    const names=[item.name];
    const visited=new Set([item.id]);
    let parent=item.parentId;
    while (parent) {
      const folder=byId.get(parent);
      if (!folder || visited.has(parent)) throw Error();
      visited.add(parent);
      names.unshift(folder.name);
      parent=folder.parentId;
    }
    return {...item,name:names.join(' / ')};
  }).sort((a,b)=>a.name.localeCompare(b.name,'ja'));
}

export function ClassificationFilters({draft,onChange}:{draft:ListQuery;onChange:(value:ListQuery)=>void}) {
  const [open,setOpen]=useState(Boolean(draft.folderId||draft.tagIds));
  const [attempt,retry]=useState(0);
  const [choices,setChoices]=useState<{folders:Item[];tags:Item[]}>();
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    if (!open || choices) return;
    const controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]);
    setFailed(false);
    Promise.all([load('folders',signal),load('tags',signal)]).then(([folders,tags])=>{
      if (!signal.aborted) setChoices({folders:folderPaths(folders),tags});
    }).catch(()=>{if (!controller.signal.aborted) setFailed(true);});
    return ()=>controller.abort();
  },[open,choices,attempt]);
  const selected=draft.tagIds?.split(',')??[];
  const missing=choices && (draft.folderId && !choices.folders.some(f=>f.id===draft.folderId) ||
    selected.some(id=>!choices.tags.some(tag=>tag.id===id)));
  return <Box sx={{gridColumn:'1 / -1',minWidth:0}}>
    <Button aria-expanded={open} onClick={()=>setOpen(!open)}>
      フォルダ・タグ{draft.folderId||selected.length?'（指定あり）':''}
    </Button>
    {open && <>
      {failed && <Box role="alert">分類を取得できませんでした。<Button onClick={()=>retry(n=>n+1)}>再試行</Button></Box>}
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
        {missing && <Box role="alert">指定した分類が見つかりません。条件を解除してください。</Box>}
      </>}
      {(draft.folderId||selected.length>0) && <Button onClick={()=>onChange({...draft,folderId:undefined,tagIds:undefined})}>分類を解除</Button>}
    </>}
  </Box>;
}
