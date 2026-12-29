// Core retains mutation receipts for 24 hours. Keep the last hour as a
// safety margin for request delays and clock differences. Never extend on retry.
export function canRetryMutation(firstAttemptAt: number, now: number): boolean {
  const age = now - firstAttemptAt;
  return age >= 0 && age < 23 * 60 * 60 * 1000;
}
