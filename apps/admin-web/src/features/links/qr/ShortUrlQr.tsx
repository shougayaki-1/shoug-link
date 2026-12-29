import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Dialog from '@mui/material/Dialog';
import DialogActions from '@mui/material/DialogActions';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import FormControlLabel from '@mui/material/FormControlLabel';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { PublicationNotice, usePublicationWarning, type Publication } from '../list/PublicationStatus.tsx';
import { StyleControls } from './StyleControls.tsx';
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

export function QrComposer({ shortUrl, beforeDownload, publication }: {
  shortUrl:string;
  beforeDownload?:(signal:AbortSignal)=>Promise<boolean>;
  publication?:Publication;
}) {
  const warning = usePublicationWarning(publication);
  const notice = useId();
  const [style,setStyle] = useState<Style>(presets.標準);
  const pending = useRef<AbortController | null>(null);
  const [verifying,setVerifying] = useState(false);
  const fileInput=useRef<HTMLInputElement>(null);
  const [logo,setLogo] = useState<string>();
  const [showUrl,setShowUrl] = useState(false);
  const [expanded,setExpanded] = useState(false);
  const [loading,setLoading] = useState(false);
  const [invalidFile,setInvalidFile] = useState(false);
  const [checked,setChecked] = useState<{svg:string;png?:string;height?:number}>();
  const {pixels,ink,paper,border} = style;
  const ecc = logo ? 'H' : style.ecc;
  const qr = useMemo(()=>makeQr(shortUrl,border,ecc),[shortUrl,border,ecc]);
  const svg = useMemo(()=>qr ? svgUrl(qr,pixels,ink,paper,logo,showUrl) : '',[qr,pixels,ink,paper,logo,showUrl]);
  // A delayed check must never save a previous style or a dismissed alias.
  useLayoutEffect(()=>{
    setVerifying(false);
    return ()=>{ pending.current?.abort(); pending.current=null; };
  },[svg,loading]);
  useEffect(()=>{
    if (!svg) return;
    let current = true;
    const timer = window.setTimeout(()=>{
      checkedPng(svg,shortUrl).then(
        image=>{ if (current) setChecked({svg,...image}); },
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

  async function download(format:'png'|'svg') {
    if (pending.current || !canSave || !checked?.png) return;
    if (beforeDownload) {
      const controller = pending.current = new AbortController();
      setVerifying(true);
      const allowed = await beforeDownload(controller.signal);
      if (controller.signal.aborted) return;
      pending.current=null;
      setVerifying(false);
      if (!allowed) return;
    }
    const link = document.createElement('a');
    link.download = 'shoug-link.'+format;
    link.href = format==='svg' ? checked.svg : checked.png;
    link.click();
  }

  return <Box sx={{ display:'grid', alignItems:'start', gap:2,
    gridTemplateColumns:{xs:'minmax(0,1fr)',sm:'minmax(0,1fr) minmax(236px,1fr)'} }}>
    <Stack spacing={1.5} sx={{ minWidth:0,
      // Leave room for the warning and save buttons on short desktop windows.
      // The download still uses the requested pixel size and full quiet zone.
      '& > img, & > svg': { alignSelf:'center', maxWidth:publication ? { xs:256, sm:'clamp(180px, 32dvh, 256px)' } : 256 },
      '& .MuiAlert-message': { textWrap:'balance' },
    }}>
      {showUrl ? <img src={svg} alt="短縮URLのQRコード" width="100%" />
        : <svg role="img" aria-label="短縮URLのQRコード" viewBox={`0 0 ${qr.size} ${qr.size}`}
        width="100%">
        <rect width="100%" height="100%" fill={paper} />
        <path shapeRendering="crispEdges" fill={ink} d={qr.path} />
        {logo && <>
          <rect x={start} y={start} width={width} height={width} fill={paper} />
          <image href={logo} x={start+0.5} y={start+0.5} width={width-1} height={width-1} />
        </>}
      </svg>}
      {ready && !canSave ? <Alert severity="warning">画像を読み取れません。ロゴを外すか保存サイズを大きくしてください。</Alert>
        : <Typography role="status" variant="body2" color="text.secondary" sx={{ minHeight:'3em' }}>
            {verifying ? '別名URLの登録状態を確認中…' : canSave ?
              '短縮URLとの一致を確認しました。印刷前に実機でも読み取ってください。' : '読み取りを確認中…'}
          </Typography>}
      <PublicationNotice id={notice} warning={warning} />
      <Stack direction="row" sx={{gap:1,flexWrap:'wrap',justifyContent:'center','& button':{px:1.5,flexGrow:1}}}>
        <Button disabled={!canSave || verifying} aria-describedby={warning ? notice : undefined}
          variant="contained" onClick={()=>download('png')}>PNGで保存</Button>
        <Button disabled={!canSave || verifying} aria-describedby={warning ? notice : undefined}
          variant="outlined" onClick={()=>download('svg')}>SVGで保存</Button>
      </Stack>
    </Stack>
    <StyleControls style={style} ecc={ecc} change={setStyle} canSave={canSave}>
      <Box sx={{display:'grid',gap:1.5,gridTemplateColumns:'repeat(2,minmax(0,1fr))'}}>
        <Choice label={showUrl ? '保存サイズ（幅）' : '保存サイズ'} value={pixels} options={sizes.map(n=>[n,n+' px'] as const)}
          change={pixels=>setStyle({...style,pixels})} />
        <Choice label="コードの色" value={ink} options={Object.entries(inks) as [Style['ink'],string][]}
          change={ink=>setStyle({...style,ink})} />
      </Box>
      <Box>
        <FormControlLabel sx={{ mx:0, minHeight:48 }} control={
          <Checkbox checked={showUrl} onChange={event=>setShowUrl(event.target.checked)} />
        } label={<Typography variant="body2">QRの下に短縮URLを表示</Typography>} />
        {showUrl && canSave && <Typography role="status" variant="body2" color="text.secondary">
          保存画像 {pixels} × {checked.height} px
        </Typography>}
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
    </StyleControls>
  </Box>;
}

export function LinkQrDialog({ shortUrl, publication, close }: { shortUrl: string; publication?: Publication; close: () => void }) {
  return <Dialog open onClose={close} fullWidth maxWidth="sm" aria-label="QRコード">
    <DialogTitle>QRコード</DialogTitle>
    <DialogContent>
      <Typography variant="body2" sx={{overflowWrap:'anywhere',mb:2}}>{shortUrl}</Typography>
      <QrComposer key={shortUrl} shortUrl={shortUrl} publication={publication} />
      {import.meta.env.VITE_WEB_API_ENABLED === 'true' && <Typography variant="body2" color="text.secondary" sx={{ mt:1 }}>
        別名のQRコードは、リンクの詳細で「その他の操作」から「別名URL」を開くと作成できます。
      </Typography>}
    </DialogContent>
    <DialogActions><Button onClick={close}>閉じる</Button></DialogActions>
  </Dialog>;
}
