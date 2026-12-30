import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { periodBoundaryText } from './publicationPresentation.ts';
import { publicationAt, type Publication } from './list/publication-period.ts';

export const periodLabels = {
  active: '公開期間内', scheduled: '公開予定（開始前）', expired: '期間終了',
  paused: '停止中', deleted: '削除済み', invalid: '公開期間を確認', unknown: '公開期間未確認',
};

// A long confirmation list needs only one timer, at the next relevant boundary.
export function usePublicationPreviews(items: Array<Publication | undefined>) {
  const [now, setNow] = useState(Date.now);
  const periods = items.map(item => publicationAt(item, now));
  const next = Math.min(...periods.map(period => period.boundary ?? Infinity));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => setNow(Date.now()),
      Math.min(2_147_483_647, Math.max(1, next - Date.now())));
    return () => window.clearTimeout(timer);
  }, [next, now]);
  return { states: periods.map(period => period.state), now };
}

export function PublicationPreview({ item, changed }: { item: Publication; changed: boolean }) {
  const { states: [state = 'unknown'] } = usePublicationPreviews([item]);
  const limits = import.meta.env.VITE_STRICT_LIMITS_ENABLED === 'true' && item.status === 'active';
  const hint = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    // Keep the edited period above the sticky save bar without moving focus.
    if (changed) hint.current?.scrollIntoView({ block: 'nearest' });
  }, [changed, item.status, item.startsAt, item.expiresAt]);
  if (state === 'active' && !item.startsAt && !item.expiresAt && !changed && !limits) return null;
  return <p className="sl-hint" role="status" ref={hint} style={{ scrollMarginBottom: '6rem' }}>
    <strong>{changed && '保存後は'}{periodLabels[state]}</strong>
    {state === 'scheduled' && '。開始までは転送しません。'}
    {state === 'expired' && '。期限を延ばすか解除するまで転送しません。'}
    {limits && <><br />上限到達時は転送しません。</>}
    {(item.startsAt || item.expiresAt || changed || item.startsAt === undefined || item.expiresAt === undefined) && <><br />日本時間（JST / UTC+9）{'　'}
      {periodBoundaryText(item.startsAt, 'start')} 〜 {periodBoundaryText(item.expiresAt, 'end')}
    </>}
  </p>;
}

export function publicationNotice(item: Publication) {
  switch (publicationAt(item, Date.now()).state) {
    case 'active': return '変更を保存しました。公開期間内です。';
    case 'scheduled': return '変更を保存しました。公開予定です。開始までは転送しません。';
    case 'expired': return '変更を保存しました。期間終了のため転送しません。';
    case 'paused': return '変更を保存しました。停止中です。';
    default: return '変更を保存しました。';
  }
}
