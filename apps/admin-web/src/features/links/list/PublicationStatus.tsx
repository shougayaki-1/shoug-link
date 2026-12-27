import { useEffect, useState } from 'react';
import type { ListItem } from './model.ts';

// This label only describes configuration and dates. It does not claim
// that a particular visit can pass password, usage or other checks.
export function PublicationStatus({ item, compact, id }: { item: ListItem; compact?: boolean; id?: string }) {
  const [now, setNow] = useState(Date.now);
  const start = item.startsAt ? Date.parse(item.startsAt) : -Infinity;
  const end = item.expiresAt ? Date.parse(item.expiresAt) : Infinity;
  useEffect(() => {
    if (item.status !== 'active') return;
    const boundary = now < start ? start : end;
    if (!Number.isFinite(boundary) || boundary <= now) return;
    const timer = window.setTimeout(() => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(1, boundary - Date.now())));
    return () => window.clearTimeout(timer);
  }, [item.status, now, start, end]);
  const label = item.status === 'deleted' ? '削除済み' : item.status === 'paused' ? '停止中'
    : now < start ? '公開予定' : now >= end ? '期間終了' : '公開設定';
  if (compact && (label === '公開設定' || label === '削除済み')) {
    return id ? <span hidden id={id}>{label}</span> : null;
  }
  return <span id={id} className="sl-state">{label}</span>;
}
