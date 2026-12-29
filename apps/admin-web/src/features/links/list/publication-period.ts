import type { ListItem } from './model.ts';

export type Publication = Pick<ListItem, 'status' | 'startsAt' | 'expiresAt'>;

// Describes the setting and the [start, end) window only. A visit can still
// be subject to other conditions. An omitted date is not an open boundary.
export function publicationAt(item: Publication | undefined, now: number) {
  if (!item) return { state: 'unknown' } as const;
  if (item.status !== 'active') return { state: item.status };
  if (item.startsAt === undefined || item.expiresAt === undefined) return { state: 'unknown' } as const;
  const start = item.startsAt === null ? -Infinity : Date.parse(item.startsAt);
  const end = item.expiresAt === null ? Infinity : Date.parse(item.expiresAt);
  if (!(start < end)) return { state: 'invalid' } as const;
  if (now < start) return { state: 'scheduled', boundary: start } as const;
  if (now >= end) return { state: 'expired' } as const;
  return { state: 'active', boundary: end } as const;
}
