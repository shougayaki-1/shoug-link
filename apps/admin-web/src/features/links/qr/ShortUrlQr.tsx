import { useMemo, useState } from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import { makeQr, pngUrl, svgUrl, type Ink, type Size } from './qr.ts';

const sizes = [256, 512, 1024, 2048] as const;
const selectStyle = {
  minHeight: 48, pl: 1, border: 1, borderColor: 'divider', borderRadius: 2,
  font: 'inherit', color: 'text.primary', bgcolor: 'background.paper',
};

export function ShortUrlQr({ shortUrl }: { shortUrl: string }) {
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState<Size>(512);
  const [ink, setInk] = useState<Ink>('#000000');
  const [failed, setFailed] = useState(false);
  const qr = useMemo(() => open ? makeQr(shortUrl) : null, [open, shortUrl]);

  function download(format: 'png' | 'svg') {
    if (!qr) return;
    setFailed(false);
    try {
      const link = document.createElement('a');
      link.download = 'shoug-link.' + format;
      link.href = format === 'png' ? pngUrl(qr, size, ink) : svgUrl(qr, size, ink);
      link.click();
    } catch {
      setFailed(true);
    }
  }

  return (
    <Stack spacing={2}>
      <Button aria-expanded={open} variant="outlined" onClick={() => setOpen(!open)}>
        {open ? 'QRコードを閉じる' : 'QRコードを表示'}
      </Button>
      {open && (!qr ? (
        <Alert severity="error">QRコードを生成できません。短縮URLをコピーしてください。</Alert>
      ) : (
        <Stack spacing={2} sx={{ alignItems: 'center' }}>
          <svg role="img" aria-label="短縮URLのQRコード" viewBox={`0 0 ${qr.size} ${qr.size}`}
            width="100%" style={{ maxWidth: 256 }} shapeRendering="crispEdges">
            <rect width="100%" height="100%" fill="white" />
            <path fill={ink} d={qr.path} />
          </svg>
          <Stack direction="row" sx={{ gap: 2, flexWrap: 'wrap', justifyContent: 'center' }}>
            <Stack component="label">保存サイズ
              <Box component="select" value={size} sx={selectStyle} onChange={event => {
                const next = sizes.find(value => value === Number(event.target.value));
                if (next) setSize(next);
              }}>
                {sizes.map(value => <option key={value} value={value}>{value} px</option>)}
              </Box>
            </Stack>
            <Stack component="label">コードの色
              <Box component="select" value={ink} sx={selectStyle} onChange={event =>
                setInk(event.target.value === '#182962' ? '#182962' : '#000000')}>
                <option value="#000000">黒</option>
                <option value="#182962">紺</option>
              </Box>
            </Stack>
          </Stack>
          <Stack direction="row" sx={{ gap: 1, flexWrap: 'wrap', justifyContent: 'center' }}>
            <Button variant="contained" onClick={() => download('png')}>PNGで保存</Button>
            <Button variant="outlined" onClick={() => download('svg')}>SVGで保存</Button>
          </Stack>
          {failed && <Alert severity="error">画像を作れません。別の形式をお試しください。</Alert>}
        </Stack>
      ))}
    </Stack>
  );
}
