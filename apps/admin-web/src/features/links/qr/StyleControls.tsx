import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { inks, papers, presets, type Style } from './qr.ts';
import { readStyle, styleKey, writeStyle } from './saved-style.ts';

function initialStyle() {
  try {
    return { saved:readStyle(window.localStorage.getItem(styleKey)), unreadable:false, message:'' };
  } catch {
    return { saved:undefined, unreadable:true, message:'保存したスタイルを読み込めません。' };
  }
}

export function StyleControls({ style, ecc, change, canSave, children }: {
  style:Style; ecc:Style['ecc']; change:(style:Style)=>void; canSave:boolean; children:ReactNode;
}) {
  const [{ saved, unreadable, message }, setState] = useState(initialStyle);
  const feedback = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(()=>{
    feedback.current?.scrollIntoView({ block:'nearest' });
  },[saved,message]);
  function persist(next?: Style) {
    try {
      if (next) window.localStorage.setItem(styleKey, writeStyle(next));
      else window.localStorage.removeItem(styleKey);
      setState({ saved:next, unreadable:false, message:next ? 'この端末に保存しました。' : '保存したスタイルを削除しました。' });
    } catch {
      setState({ saved, unreadable, message:'端末に変更を保存できません。ブラウザーの設定を確認してください。' });
    }
  }
  const choices = saved ? { ...presets, マイスタイル:saved } : presets;
  const selected = Object.values(choices).some(choice=>choice===style) ? style :
    saved && saved.ink===style.ink && saved.paper===style.paper && saved.pixels===style.pixels &&
      saved.border===style.border && saved.ecc===ecc ? saved : undefined;
  return <Stack spacing={1} sx={{ minWidth:0 }}>
    <Box role="group" aria-label="プリセット" sx={{ display:'grid', gridTemplateColumns:'repeat(3,minmax(0,1fr))', gap:0.75 }}>
      {Object.entries(choices).map(([name, preset])=>{
        return <Button key={name} aria-pressed={selected===preset} sx={{ px:1, gridColumn:preset === saved ? '1 / -1' : 'auto' }}
          variant={selected===preset ? 'contained' : 'outlined'} onClick={()=>change(preset)}>{name}</Button>;
      })}
    </Box>
    {children}
    <Box component="details" sx={{ fontSize:'0.875rem', borderTop:1, borderColor:'divider',
      '& summary':{ cursor:'pointer', py:1.5, minHeight:48 } }}>
      <summary>この端末のスタイル</summary>
      <Typography variant="body2" color="text.secondary">色・背景・サイズ・余白・誤り訂正を1件保存します。URL・ラベルの表示設定・ロゴは保存しません。</Typography>
      {saved && <Typography variant="body2" sx={{ mt:1 }}>
        保存済み　{inks[saved.ink]}／{papers[saved.paper]}・{saved.pixels} px・余白{saved.border}・訂正{saved.ecc}
      </Typography>}
      <Button disabled={!canSave} onClick={()=>persist({ ...style, ecc })}>{saved ? 'スタイルを上書き' : 'スタイルを保存'}</Button>
      {(saved || unreadable) && <Button color="error" onClick={()=>persist()}>保存を削除</Button>}
      {message && <Typography ref={feedback} variant="body2" role="status">{message}</Typography>}
    </Box>
  </Stack>;
}
