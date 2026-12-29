import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';

export function PrimarySearch({ exact, textAllowed, disabled, change }: {
  exact:boolean; textAllowed:boolean; disabled:boolean; change:()=>void;
}) {
  return <Box role="group" aria-label="URLの検索方法"
    sx={{ mx:'var(--gutter)', mb:1, display:'flex', alignItems:'center', flexWrap:'wrap', gap:'0 12px' }}>
    <Typography variant="body2" color="text.secondary" role="status">
      {exact ? '短縮URLの完全一致（主URLのみ）' : '通常検索（タイトル・転送先など）'}
    </Typography>
    {textAllowed && <Button disabled={disabled} variant={exact ? 'text' : 'outlined'} sx={{ minHeight:48 }} onClick={change}>
      {exact ? '通常検索に戻る' : '短縮URLで探す'}
    </Button>}
  </Box>;
}

export function PrimarySearchEmpty({ checked, more, deleted, disabled, toggleTrash }: {
  checked?:number; more:()=>void; deleted:boolean; disabled:boolean; toggleTrash:()=>void;
}) {
  return <div className="sl-empty">
    {checked ? <>
      <p role="status">候補を{checked}件確認しました。</p>
      <Button variant="outlined" disabled={disabled} onClick={more}>続きを探す</Button>
    </> : <>
      <p role="status">この条件で一致する主URLはありません。</p>
      <Button disabled={disabled} onClick={toggleTrash}>{deleted ? 'ごみ箱以外で探す' : 'ごみ箱で探す'}</Button>
    </>}
  </div>;
}
