import { useEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import {
  borders, checkedPng, inks, levels, logoBox, logoFromPng, makeQr,
  papers, presets, sizes, svgUrl, type Style,
} from './qr.ts';

function Choice<T extends string|number>({ label, options, value, change, disabled }: {
  label:string;
  options:readonly (readonly [T,string])[];
  value:T;
  change:(value:T)=>void;
  disabled?:boolean;
}) {
  return <Stack component="label" sx={{ gap:0.5, minWidth:0, fontSize:'0.875rem' }}>
    {label}
    <Box component="select" value={value} disabled={disabled}
      sx={{ minHeight:48, pl:1, minWidth:0, border:1, borderColor:'divider', borderRadius:2,
        font:'inherit', color:'text.primary', bgcolor:'background.paper' }}
      onChange={event=>{
        const next = options.find(([key])=>String(key)===event.target.value);
        if (next) change(next[0]);
      }}>
      {options.map(([key,text])=><option key={key} value={key}>{text}</option>)}
    </Box>
  </Stack>;
}

function QrComposer({ shortUrl }: {shortUrl:string}) {
  const [style,setStyle] = useState<Style>(presets.標準);
  const fileInput=useRef<HTMLInputElement>(null);
  const [logo,setLogo] = useState<string>();
  const [expanded,setExpanded] = useState(false);
  const [loading,setLoading] = useState(false);
  const [invalidFile,setInvalidFile] = useState(false);
  const [checked,setChecked] = useState<{svg:string;png?:string}>();
  const {pixels,ink,paper,border} = style;
  const ecc = logo ? 'H' : style.ecc;
  const qr = useMemo(()=>makeQr(shortUrl,border,ecc),[shortUrl,border,ecc]);
  const svg = useMemo(()=>qr ? svgUrl(qr,pixels,ink,paper,logo) : '',[qr,pixels,ink,paper,logo]);
  useEffect(()=>{
    if (!svg) return;
    let current = true;
    const timer = window.setTimeout(()=>{
      checkedPng(svg,shortUrl).then(
        png=>{ if (current) setChecked({svg,png}); },
        ()=>{ if (current) setChecked({svg}); },
      );
    },100);
    return ()=>{ current=false; window.clearTimeout(timer); };
  },[svg,shortUrl]);
  if (!qr) return <Alert severity="error">QRコードを生成できません。短縮URLを確認してください。</Alert>;
  const { start, width } = logoBox(qr);
  const ready = !loading && checked?.svg===svg;
  const canSave = ready && Boolean(checked?.png);

  async function chooseLogo(file:File) {
    setLoading(true);
    setInvalidFile(false);
    try {
      setLogo(await logoFromPng(file));
    } catch {
      setInvalidFile(true);
    } finally {
      setLoading(false);
    }
  }

  function download(format:'png'|'svg') {
    if (!canSave || !checked?.png) return;
    const link = document.createElement('a');
    link.download = 'shoug-link.'+format;
    link.href = format==='svg' ? checked.svg : checked.png;
    link.click();
  }

  return <Stack spacing={2} sx={{minWidth:0}}>
    <svg role="img" aria-label="短縮URLのQRコード" viewBox={`0 0 ${qr.size} ${qr.size}`}
      width="100%" style={{ maxWidth:256, alignSelf:'center' }}>
      <rect width="100%" height="100%" fill={paper} />
      <path shapeRendering="crispEdges" fill={ink} d={qr.path} />
      {logo && <>
        <rect x={start} y={start} width={width} height={width} fill={paper} />
        <image href={logo} x={start+0.5} y={start+0.5} width={width-1} height={width-1} />
      </>}
    </svg>
    <Stack direction="row" sx={{flexWrap:'wrap',gap:0.5,justifyContent:'center'}} role="group" aria-label="プリセット">
      {Object.entries(presets).map(([name,preset])=>
        <Button key={name} aria-pressed={style===preset} sx={{ px:1.5 }}
          variant={style===preset?'contained':'outlined'} onClick={()=>setStyle(preset)}>{name}</Button>)}
    </Stack>
    <Box sx={{display:'grid',gap:1.5,gridTemplateColumns:'repeat(2,minmax(0,1fr))'}}>
      <Choice label="保存サイズ" value={pixels} options={sizes.map(n=>[n,n+' px'] as const)}
        change={pixels=>setStyle({...style,pixels})} />
      <Choice label="コードの色" value={ink} options={Object.entries(inks) as [Style['ink'],string][]}
        change={ink=>setStyle({...style,ink})} />
    </Box>
    <Button aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      {expanded ? '詳細設定を閉じる' : '背景色・余白・誤り訂正・ロゴ'}
    </Button>
    {expanded && <>
      <Box sx={{display:'grid',gap:1.5,gridTemplateColumns:'repeat(2,minmax(0,1fr))'}}>
        <Choice label="背景色" value={paper} options={Object.entries(papers) as [Style['paper'],string][]}
          change={paper=>setStyle({...style,paper})} />
        <Choice label="余白" value={border} options={borders.map(n=>[n,n+' セル'] as const)}
          change={border=>setStyle({...style,border})} />
        <Choice label="誤り訂正" value={ecc} disabled={!!logo} options={levels.map(n=>[n,n] as const)}
          change={ecc=>setStyle({...style,ecc})} />
      </Box>
      <Box>
        <Typography variant="body2">中央のロゴはPNG形式、1 MB・縦横各2048 pxまで。ロゴ使用時の誤り訂正は H です。</Typography>
        <input hidden type="file" accept="image/png" ref={fileInput} disabled={loading}
          onChange={event=>{
            const file=event.target.files?.[0];
            event.target.value='';
            if (file) void chooseLogo(file);
          }} />
        <Button disabled={loading} onClick={()=>fileInput.current?.click()}>{logo ? 'ロゴを変更' : 'ロゴを選択'}</Button>
        {logo && <Button disabled={loading} onClick={()=>{setLogo(undefined);setInvalidFile(false);}}>ロゴを外す</Button>}
        {invalidFile && <Alert severity="error">この画像は使用できません。PNG形式とサイズを確認してください。</Alert>}
      </Box>
    </>}
    {ready && !canSave ? <Alert severity="warning">画像を読み取れません。ロゴを外すか保存サイズを大きくしてください。</Alert>
      : <Typography role="status" variant="body2" color="text.secondary">
          {canSave ? '短縮URLとの一致を確認しました。印刷前に実機でも読み取ってください。' : '読み取りを確認中…'}
        </Typography>}
    <Stack direction="row" sx={{gap:1,flexWrap:'wrap',justifyContent:'center'}}>
      <Button disabled={!canSave} variant="contained" onClick={()=>download('png')}>PNGで保存</Button>
      <Button disabled={!canSave} variant="outlined" onClick={()=>download('svg')}>SVGで保存</Button>
    </Stack>
  </Stack>;
}

export function ShortUrlQr({shortUrl}:{shortUrl:string}) {
  const [open,setOpen] = useState(false);
  return <Stack spacing={2}>
    <Button aria-expanded={open} variant="outlined" onClick={()=>setOpen(!open)}>
      {open ? 'QRコードを閉じる' : 'QRコードを表示'}
    </Button>
    {open && <QrComposer key={shortUrl} shortUrl={shortUrl}/>}
  </Stack>;
}

export function LinkQrDialog({shortUrl}:{shortUrl:string}) {
  const [open,setOpen] = useState(false);
  return <>
    <Button aria-label={shortUrl+' のQRコード'} onClick={()=>setOpen(true)}>QR</Button>
    <Dialog open={open} onClose={()=>setOpen(false)} fullWidth maxWidth="xs" aria-label="QRコード"
      slotProps={{paper:{sx:{m:{xs:1,sm:4},width:{xs:'calc(100% - 16px)',sm:'calc(100% - 64px)'},maxHeight:{xs:'calc(100% - 16px)',sm:'calc(100% - 64px)'}}}}}>
      <DialogTitle>QRコード</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{overflowWrap:'anywhere',mb:2}}>{shortUrl}</Typography>
        {open && <QrComposer key={shortUrl} shortUrl={shortUrl}/>}
      </DialogContent>
      <DialogActions><Button onClick={()=>setOpen(false)}>閉じる</Button></DialogActions>
    </Dialog>
  </>;
}
