import { encode } from 'uqr';
import { parseShortUrl } from '../quick-create/model.ts';

export type Ink = '#000000' | '#182962';
export type Size = 256 | 512 | 1024 | 2048;

export function makeQr(shortUrl: string) {
  // Keep the URL out of SVG markup, filenames and external requests.
  // HTTPS prefix, DNS hostname, slash and at most 64 slug characters.
  if (shortUrl.length > 8 + 253 + 1 + 64 || !parseShortUrl(shortUrl)) return null;
  try {
    const { data, size } = encode(shortUrl, { border: 4, ecc: 'M' });
    const path = data.map((row, y) =>
      row.map((dark, x) => dark ? `M${x} ${y}h1v1h-1z` : '').join('')
    ).join('');
    return { path, size };
  } catch {
    return null;
  }
}

type Qr = NonNullable<ReturnType<typeof makeQr>>;

export function svgUrl(qr: Qr, pixels: Size, ink: Ink) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${pixels}" viewBox="0 0 ${qr.size} ${qr.size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path fill="${ink}" d="${qr.path}"/></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

export function pngUrl(qr: Qr, pixels: Size, ink: Ink) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = pixels;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, pixels, pixels);
  // Only whole pixels per module. Center the remainder in the quiet zone.
  const scale = Math.floor(pixels / qr.size);
  const offset = Math.floor((pixels - scale * qr.size) / 2);
  ctx.translate(offset, offset);
  ctx.scale(scale, scale);
  ctx.fillStyle = ink;
  ctx.fill(new Path2D(qr.path));
  const url = canvas.toDataURL('image/png');
  if (!url.startsWith('data:image/png;base64,')) throw new Error('PNG unavailable');
  return url;
}
