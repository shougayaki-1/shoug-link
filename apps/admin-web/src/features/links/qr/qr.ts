import { encode } from 'uqr';
import { isPublicShortUrl } from '@shoug-link/admin-contract/links';

export const inks = { '#000000': '黒', '#182962': '紺', '#00483D': '深緑', '#53274B': '紫' } as const;
export const papers = { '#FFFFFF': '白', '#FFF7E3': 'クリーム', '#E5F5FF': '水色' } as const;
export const sizes = [256, 512, 1024, 2048] as const;
export const borders = [4, 6, 8, 12] as const;
export const levels = ['L', 'M', 'Q', 'H'] as const;
export type Ink = keyof typeof inks;
type Paper = keyof typeof papers;
export type Size = typeof sizes[number];
export type Style = {
  ink: Ink;
  paper: Paper;
  pixels: Size;
  border: typeof borders[number];
  ecc: typeof levels[number];
};

export const presets = {
  標準: { ink: '#000000', paper: '#FFFFFF', pixels: 512, border: 4, ecc: 'M' },
  印刷: { ink: '#000000', paper: '#FFFFFF', pixels: 2048, border: 8, ecc: 'H' },
  カード: { ink: '#182962', paper: '#E5F5FF', pixels: 1024, border: 6, ecc: 'Q' },
} as const satisfies Record<string,Style>;

export function makeQr(shortUrl: string, border: Style['border'] = 4, ecc: Style['ecc'] = 'M') {
  if (shortUrl.length > 8 + 253 + 1 + 64 ||
      !isPublicShortUrl({ shortUrl, slug:shortUrl.slice(shortUrl.lastIndexOf('/')+1) })
      || !borders.includes(border) || !levels.includes(ecc)) return null;
  try {
    const { data, size } = encode(shortUrl, { border, ecc, boostEcc: false });
    const path = data.map((row, y) =>
      row.map((dark, x) => dark ? `M${x} ${y}h1v1h-1z` : '').join('')
    ).join('');
    return { path, size, border, ecc, shortUrl } as const;
  } catch {
    return null;
  }
}

type Qr = NonNullable<ReturnType<typeof makeQr>>;

export function logoBox(qr: Qr) {
  // Cover at most the central 17% of the symbol width, including the light rim.
  const width = Math.floor((qr.size - 2 * qr.border) / 6);
  return { start: (qr.size - width) / 2, width };
}

// Keep the same readable type size relative to the printed square at every
// resolution. Balance long runs without inserting hyphens or dropping bytes.
function urlLabel(qr: Qr, pixels: Size, ink: Ink) {
  const unit = pixels / 256;
  const rows = (value:string)=>Math.ceil(value.length / 27);
  const slash = qr.shortUrl.lastIndexOf('/');
  const host = qr.shortUrl.slice(0,slash), path = qr.shortUrl.slice(slash);
  const parts = rows(host)+rows(path) === rows(qr.shortUrl) ? [host,path] : [qr.shortUrl];
  const lines = parts.flatMap(part=>{
    const count = rows(part);
    const edge = (n:number)=>Math.round(n * part.length / count);
    return Array.from({ length:count }, (_, i)=>part.slice(edge(i),edge(i+1)));
  }).map((line,index)=>{
    // isPublicShortUrl limits the entire string to ASCII without XML markup.
    return `<text x="${pixels/2}" y="${pixels+(15+20*index)*unit}" textLength="${line.length*8.5*unit}" lengthAdjust="spacingAndGlyphs">${line}</text>`;
  });
  return {
    height:pixels+(lines.length*20+6)*unit,
    text:`<g font-family="monospace" font-size="${14*unit}" text-anchor="middle" fill="${ink}">${lines.join('')}</g>`,
  };
}

export function svgUrl(qr: Qr, pixels: Size, ink: Ink, paper: Paper = '#FFFFFF', logo?: string, showUrl = false) {
  if (!sizes.includes(pixels) || !Object.hasOwn(inks, ink) || !Object.hasOwn(papers, paper)) {
    throw new Error('Unsupported QR style');
  }
  const { start, width } = logoBox(qr);
  if (logo && (qr.ecc !== 'H' || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(logo))) {
    throw new Error('Invalid QR logo');
  }
  const mark = logo ? `<rect x="${start}" y="${start}" width="${width}" height="${width}" fill="${paper}"/><image href="${logo}" x="${start+0.5}" y="${start+0.5}" width="${width-1}" height="${width-1}"/>` : '';
  // Center an integer number of pixels per module, including at 256px.
  const scale = Math.floor(pixels / qr.size);
  const offset = Math.floor((pixels - scale * qr.size) / 2);
  const { height, text } = showUrl ? urlLabel(qr,pixels,ink) : { height:pixels, text:'' };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pixels}" height="${height}" viewBox="0 0 ${pixels} ${height}"><rect width="100%" height="100%" fill="${paper}"/><g transform="translate(${offset} ${offset}) scale(${scale})"><path shape-rendering="crispEdges" fill="${ink}" d="${qr.path}"/>${mark}</g>${text}</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

// Re-encode a single small raster locally. No filenames, raw uploads, external
// image URLs, SVG documents or source metadata are embedded into the export.
export async function logoFromPng(file: File) {
  if (file.type !== 'image/png' || file.size > 1024 * 1024 || file.size < 33) throw new Error('Invalid PNG');
  const header = new DataView(await file.slice(0,24).arrayBuffer());
  const width = header.getUint32(16), height = header.getUint32(20);
  if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 ||
      !width || !height || width > 2048 || height > 2048) throw new Error('Invalid PNG');
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 192;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas unavailable');
    const ratio = canvas.width / Math.max(image.width, image.height);
    const w = image.width * ratio, h = image.height * ratio;
    context.drawImage(image, (canvas.width-w)/2, (canvas.height-h)/2, w, h);
    return canvas.toDataURL('image/png');
  } finally {
    image.close();
  }
}

export async function checkedPng(svg: string, expected: string) {
  const image = new Image();
  image.src = svg;
  const [, { default: decode }] = await Promise.all([image.decode(), import('jsqr')]);
  const canvas = document.createElement('canvas');
  const width = canvas.width = image.naturalWidth;
  const height = canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.drawImage(image, 0, 0);
  const png = canvas.toDataURL('image/png');
  if (!png.startsWith('data:image/png;base64,')) throw new Error('PNG unavailable');
  // Limit decoder memory for print-size images. Decode the rendered pixels,
  // never the source matrix, so this includes decorations and backgrounds.
  if (width > 768) {
    canvas.width = 768;
    canvas.height = Math.round(height * 768 / width);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  }
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  if (decode(data, canvas.width, canvas.height, { inversionAttempts:'dontInvert' })?.data !== expected) {
    throw new Error('QR read failed');
  }
  return { png, height };
}
