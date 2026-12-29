import { borders, inks, levels, papers, sizes, type Style } from './qr.ts';

export const styleKey = 'shoug-link-qr-style-v1';

// Keep both directions limited to fixed choices. In particular, a future
// field on the editor (logo, label, URL) must never enter browser storage.
function valid(value: unknown): value is Style {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 5) return false;
  const { ink, paper, pixels, border, ecc } = value as Style;
  return typeof ink === 'string' && Object.hasOwn(inks, ink) &&
    typeof paper === 'string' && Object.hasOwn(papers, paper) &&
    sizes.includes(pixels) && borders.includes(border) && levels.includes(ecc);
}

export function readStyle(value: string | null) {
  if (value === null) return;
  const parsed: unknown = value.length <= 128 && JSON.parse(value);
  if (!valid(parsed)) throw Error('Invalid QR style');
  return parsed;
}

export function writeStyle({ ink, paper, pixels, border, ecc }: Style) {
  const style = { ink, paper, pixels, border, ecc };
  if (!valid(style)) throw Error('Invalid QR style');
  return JSON.stringify(style);
}
