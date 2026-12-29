import { useLayoutEffect, useState } from 'react';
import Alert from '@mui/material/Alert';
import { publicationAt, type Publication } from './publication-period.ts';

export { publicationAt, type Publication };

export function usePublicationState(item: Publication | undefined) {
  const [now, setNow] = useState(Date.now);
  const { state, boundary } = publicationAt(item, now);
  useLayoutEffect(() => {
    if (boundary === undefined || !Number.isFinite(boundary)) return;
    // The clipboard may resolve after a boundary that wasn't being watched.
    const current = Date.now();
    if (current >= boundary) {
      setNow(current);
      return;
    }
    const timer = window.setTimeout(() => setNow(Date.now()),
      Math.min(2_147_483_647, boundary - current));
    return () => window.clearTimeout(timer);
  }, [now, boundary]);
  return state;
}

const labels = { active:'公開設定', scheduled:'公開予定', expired:'期間終了',
  paused:'停止中', deleted:'削除済み', invalid:'公開期間を確認', unknown:'期間未確認' };

export const publicationWarnings = {
  active:'',
  scheduled:'公開予定です。開始前は転送されません。',
  expired:'期間終了のため転送されません。',
  paused:'停止中のため転送されません。',
  deleted:'削除済みのため転送されません。',
  invalid:'公開期間が不正です。配布前に設定を確認してください。',
  unknown:'公開期間を確認できません。配布前に一覧を再取得してください。',
};

export function usePublicationWarning(item?: Publication) {
  const state = usePublicationState(item);
  return item ? publicationWarnings[state] : '';
}

export function PublicationNotice({ warning, id }: { warning: string; id?: string }) {
  return warning ? <Alert id={id} role="status" severity="warning" icon={false}
    sx={{ px:1.5, py:0, overflowWrap:'anywhere' }}>{warning}</Alert> : null;
}

export function PublicationStatus({ item, compact, id }: { item: Publication; compact?: boolean; id?: string }) {
  const label = labels[usePublicationState(item)];
  if (compact && (label === '公開設定' || label === '削除済み')) {
    return id ? <span hidden id={id}>{label}</span> : null;
  }
  return <span id={id} className="sl-state">{label}</span>;
}
