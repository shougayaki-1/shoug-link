import { useEffect, useState } from 'react';
import type { ListItem } from './model.ts';

// This describes configuration and dates only. Passwords and shared limits
// still apply to each visit, including visits through an alias.
export function publicationAt(item: ListItem, now: number) {
  const start = item.startsAt == null ? -Infinity : Date.parse(item.startsAt);
  const end = item.expiresAt == null ? Infinity : Date.parse(item.expiresAt);
  if (item.status !== 'active') return { state:item.status };
  if (!(start < end)) return { state:'invalid' } as const;
  if (now < start) return { state:'scheduled', boundary:start } as const;
  if (now >= end) return { state:'expired' } as const;
  return { state:'active', boundary:end } as const;
}

export function usePublicationState(item: ListItem) {
  const [now, setNow] = useState(Date.now);
  const { state, boundary } = publicationAt(item, now);
  useEffect(() => {
    if (boundary === undefined || !Number.isFinite(boundary)) return;
    const timer = window.setTimeout(() => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(1, boundary - Date.now())));
    return () => window.clearTimeout(timer);
  }, [now, boundary]);
  return state;
}

const labels = { active:'公開設定', scheduled:'公開予定', expired:'期間終了',
  paused:'停止中', deleted:'削除済み', invalid:'公開期間を確認' };

export function PublicationStatus({ item, compact, id }: { item: ListItem; compact?: boolean; id?: string }) {
  const label = labels[usePublicationState(item)];
  if (compact && (label === '公開設定' || label === '削除済み')) {
    return id ? <span hidden id={id}>{label}</span> : null;
  }
  return <span id={id} className="sl-state">{label}</span>;
}
