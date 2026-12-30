// UI-only arithmetic on the last reported usage counter; never used to grant a visit.
type UsageLimit = Readonly<{ maxCount: number; requiresConfirmation: boolean }>;

export function remainingCount(used: number, limit: number) {
  return Math.max(0, limit - used);
}

export function currentCountPresentation(used: number, limit: UsageLimit | null) {
  return limit
    ? { remaining: remainingCount(used, limit.maxCount), confirmation: limit.requiresConfirmation ? 'あり' : 'なし' }
    : { remaining: null, confirmation: null };
}

export function proposedCountPresentation(used: number, maximum: number) {
  const remaining = remainingCount(used, maximum);
  return { remaining, text: '入力した上限での残り ' + remaining + ' 回（取得時点の使用回数から試算）' };
}
