// Core retains mutation receipts for 24 hours. Keep the last hour as a
// safety margin for request delays and clock differences. Never extend on retry.
export function canRetryMutation(firstAttemptAt: number, now: number): boolean {
  const age = now - firstAttemptAt;
  return age >= 0 && age < 23 * 60 * 60 * 1000;
}

export function retryTime() {
  return { epoch:Date.now(), elapsed:performance.now() };
}

export type RetryTime = ReturnType<typeof retryTime>;

// A wall clock adjustment can hide elapsed time. A monotonic clock may
// pause while the device sleeps. Neither can extend the other's window.
export function withinRetryWindow(first: RetryTime, now = retryTime()) {
  return canRetryMutation(first.epoch, now.epoch) && canRetryMutation(first.elapsed, now.elapsed);
}

// Escape and backdrop clicks are easy to trigger accidentally. Explicit
// refresh buttons already describe that they will reload the list.
export function confirmDiscardRetry() {
  return window.confirm('変更結果が未確認です。同じ操作の再試行情報を破棄し、一覧を再取得しますか？');
}
