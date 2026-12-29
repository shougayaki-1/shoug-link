// Core retains mutation receipts for 24 hours. Keep the last hour as a
// safety margin for request delays and clock differences. Never extend on retry.
export function canRetryMutation(firstAttemptAt: number, now: number): boolean {
  const age = now - firstAttemptAt;
  return age >= 0 && age < 23 * 60 * 60 * 1000;
}

// Escape and backdrop clicks are easy to trigger accidentally. Explicit
// refresh buttons already describe that they will reload the list.
export function confirmDiscardRetry() {
  return window.confirm('変更結果が未確認です。同じ操作の再試行情報を破棄し、一覧を再取得しますか？');
}
