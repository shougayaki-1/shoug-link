import { displayJapanTime } from './editModel.ts';

// For an already returned boundary, null means intentionally unbounded.
// Undefined means it was not returned; do not present it as unlimited.
export function periodBoundaryText(value: string | null | undefined, side: 'start' | 'end') {
  if (value === undefined) return '未確認';
  if (value === null) return side === 'start' ? '開始指定なし' : '期限なし';
  return Number.isFinite(Date.parse(value)) ? displayJapanTime(value) : '日時未確認';
}

export const periodFieldHint = {
  startsAt: 'この時刻から公開期間に入ります。空欄は開始指定なし。',
  expiresAt: 'この時刻から期間外です。空欄は期限なし。',
} as const;
