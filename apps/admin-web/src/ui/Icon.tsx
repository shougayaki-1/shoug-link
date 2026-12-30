import type { ComponentProps } from 'react';

// Local, 24-unit strokes. No icon font or external requests on the Access origin.
const paths = {
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM9.1 9.1a3 3 0 1 1 5.2 2l-1.2 1.1c-.8.7-1.1 1.1-1.1 2.3M12 17.5h.01',
  keyboard: 'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM6 9h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M6 12h.1m3.9 0h.1m3.9 0h.1m3.9 0h.1M8 15h8',
  link: 'M10 8H7a4 4 0 0 0 0 8h3m4-8h3a4 4 0 0 1 0 8h-3M8 12h8',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM15.3 15.3 21 21',
  star: 'm12 3 2.79 5.85 6.48.86-4.76 4.46 1.23 6.41L12 17.42l-5.74 3.16 1.23-6.41-4.76-4.46 6.48-.86Z',
  trash: 'M3.5 6h17M9 6V3.5h6V6M6 6l.8 13a2 2 0 0 0 2 2h6.4a2 2 0 0 0 2-2L18 6m-8 4v7m4-7v7',
  folder: 'M3 7a2 2 0 0 1 2-2h5l2.5 2.5H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  settings: 'M10 3h4l.6 2.4 2 .98 2.4-.6L21 9l-1.8 1.7v2.6L21 15l-2 3.22-2.4-.6-2 .98L14 21h-4l-.6-2.4-2-.98-2.4.6L3 15l1.8-1.7v-2.6L3 9l2-3.22 2.4.6 2-.98ZM15.25 12a3.25 3.25 0 1 1-6.5 0 3.25 3.25 0 1 1 6.5 0Z',
  copy: 'M9 5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2ZM5 7v12a2 2 0 0 0 2 2h9',
  more: 'M12 5.5v.01M12 12v.01M12 18.5v.01',
  close: 'm6 6 12 12M6 18 18 6',
  back: 'M20 12H4m7-7-7 7 7 7',
  down: 'm7 10 5 5 5-5',
  right: 'm10 7 5 5-5 5',
  check: 'm4.5 12 5 5L20 6.5',
  select: 'M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7m-12 0 4 4L21 5',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM19.75 14v2M14 19v1m3 0h3v-1',
  edit: 'm4 16 12-12a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L8 20l-5 1Zm10-10 4 4',
  tune: 'M3 7h9m4 0h5M3 17h5m4 0h9M16 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM12 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  filter: 'M3 6h18M6 12h12M10 18h4',
  sort: 'M7 20V4m-4 4 4-4 4 4m6-4v16m-4-4 4 4 4-4',
  analytics: 'M4 4v16h16M8 15v-4m5 4V5m5 10V8',
  health: 'M2 12h5l3-8 4 16 3-8h5',
  webhook: 'M9 11 6 16m10 0h-6m4-7 3 3M15 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM9 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM21 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  upload: 'M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3M12 15V4m-5 5 5-5 5 5',
  download: 'M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2M12 3v12m-5-5 5 5 5-5',
  restore: 'M4 5v5h5M4 10a8 8 0 1 1 .6 6m7.4-8v4l3 2',
  palette: 'M21 12a9 9 0 1 0-9 9 2 2 0 0 0 2-2v-1a2 2 0 0 1 2-2h1a4 4 0 0 0 4-4ZM7 12h.3M10 8h.3M15 8h.3M17 12h.3',
  plus: 'M12 5v14M5 12h14',
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 22, filled, className }: {
  name: IconName; size?: number; filled?: boolean; className?: string;
}) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'}
    stroke="currentColor" strokeWidth={name === 'more' ? 3.5 : 1.8} strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false" className={className}>
    <path d={paths[name]} transform={name === 'link' ? 'rotate(-38 12 12)' : undefined} />
  </svg>;
}

type Props = Omit<ComponentProps<'button'>,'children'> & { icon: IconName; label: string; filled?: boolean };

export function IconButton({ icon, label, filled, className = '', ...props }: Props) {
  return <button type="button" className={'sl-icon ' + className} title={label} aria-label={label} {...props}>
    <Icon name={icon} filled={filled} />
  </button>;
}
