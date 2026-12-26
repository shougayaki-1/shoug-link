import { useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import Typography from '@mui/material/Typography';
import type { UpdateLink } from '@shoug-link/admin-contract/links';
import { useClassificationChoices } from './list/useClassificationChoices.ts';
import type { ListItem } from './list/model.ts';

export type ClassificationPatch = Pick<UpdateLink,'folderId'|'tagIds'>;

type Props = {
  item: ListItem;
  value: ClassificationPatch;
  onChange: (patch: ClassificationPatch)=>void;
  disabled: boolean;
};

export function ClassificationEditor({item,value,onChange,disabled}:Props) {
  const [open,setOpen] = useState(false);
  const {choices,failed,retry} = useClassificationChoices(open);
  // A list response from an older deployment can omit the full tag set.
  // Never turn that omission into an empty replacement.
  if (item.folderId===undefined || !item.tagIds) {
    return <Typography variant="body2">分類を取得できないため、分類の編集はできません。</Typography>;
  }
  const folderId = value.folderId === undefined ? item.folderId ?? null : value.folderId;
  const tags = value.tagIds ?? item.tagIds ?? [];
  const unavailable = choices && (
    (folderId && !choices.folders.some(option=>option.id===folderId)) ||
    tags.some(id=>!choices.tags.some(option=>option.id===id))
  );

  function selectFolder(id:string|null) {
    const next={...value};
    if (id === (item.folderId ?? null)) delete next.folderId;
    else next.folderId=id;
    onChange(next);
  }

  function toggleTag(id:string) {
    const next={...value};
    const updated=tags.includes(id) ? tags.filter(tag=>tag!==id) : [...tags,id].sort();
    const original=item.tagIds ?? [];
    if (original.length===updated.length && original.every(tag=>updated.includes(tag))) delete next.tagIds;
    else next.tagIds=updated;
    onChange(next);
  }

  return <Box sx={{minWidth:0}}>
    <Button aria-expanded={open} onClick={()=>setOpen(!open)} sx={{px:0}}>
      分類を編集（{folderId?'フォルダあり':'未分類'}・タグ{tags.length}件）
    </Button>
    {open && <>
      {failed && <Box role="alert">
        分類を取得できませんでした。
        <Button onClick={retry}>再試行</Button>
      </Box>}
      {!failed && !choices && <Typography role="status">分類を読み込み中…</Typography>}
      {unavailable && <Typography role="alert">現在の分類を確認できません。一覧を更新してください。</Typography>}
      {choices && !unavailable && <>
        <Box component="label" sx={{display:'grid',gap:1}}>
          保存先フォルダ
          <Box component="select" disabled={disabled} value={folderId ?? ''}
            sx={{width:'100%',minWidth:0,minHeight:48,borderRadius:2,font:'inherit',
              bgcolor:'background.paper',color:'text.primary'}}
            onChange={event=>selectFolder(event.target.value || null)}>
            <option value="">フォルダなし</option>
            {choices.folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}
          </Box>
        </Box>
        {choices.tags.length>0 && <Box component="fieldset" sx={{border:0,p:0,m:0,mt:1,minWidth:0}}>
          <legend>タグ（最大50件）</legend>
          <Box sx={{maxHeight:216,overflowY:'auto'}}>
            {choices.tags.map(tag=>{
              const checked=tags.includes(tag.id);
              return <FormControlLabel key={tag.id} label={tag.name}
                sx={{m:0,minHeight:48,overflowWrap:'anywhere'}}
                control={<Checkbox checked={checked} disabled={disabled || (!checked && tags.length>=50)}
                  onChange={()=>toggleTag(tag.id)} />} />;
            })}
          </Box>
        </Box>}
        {!choices.tags.length && !choices.folders.length && <Typography variant="body2">
          一覧の「フォルダ・タグ」から分類を作成できます。
        </Typography>}
      </>}
    </>}
  </Box>;
}
