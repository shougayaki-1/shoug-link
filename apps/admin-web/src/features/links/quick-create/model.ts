// This is a UI adapter contract, not an HTTP wire schema. Production must
// supply a verified same-origin Admin adapter after SL-006 is implemented.
export type CreateInput = Readonly<{ destinationUrl: string; idempotencyKey: string; oneUse?: true; title?: string; slug?: string }>;

// A rejected response describes this call. It cannot settle an earlier
// ambiguous attempt unless the adapter returns its confirmed created result.
export type CreateOutcome =
  | { kind: 'created'; shortUrl: string }
  | { kind: 'rejected'; reason: 'auth' | 'forbidden' | 'invalid' | 'conflict' | 'slug' | 'rate' }
  | { kind: 'unknown' };

// Only the ephemeral call receives a password. Retried CreateInput never stores one.
export type CreateLink = (input: CreateInput & Readonly<{ password?: string }>) => Promise<CreateOutcome>;

// Core retains creation receipts for 24 hours. Keep the last hour as a
// safety margin for request delays and clock differences. Never extend on retry.
export function canRetryCreate(firstAttemptAt: number, now: number): boolean {
  const age = now - firstAttemptAt;
  return age >= 0 && age < 23 * 60 * 60 * 1000;
}

export function parseDestination(input: string): string | null {
  const value = input.trim();
  if (value.length > 4096 || /[\u0000-\u0020\u007f\\]/.test(value)) return null;
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || authority.includes('@')) return null;
  try {
    const url = new URL(value);
    return !url.username && !url.password && url.href.length <= 4096 ? value : null;
  } catch {
    return null;
  }
}

export function parseShortUrl(value: string): string | null {
  // Display the provider's canonical HTTPS URL as text, never as a navigation
  // target. A malformed success is ambiguous: it does not warrant a new key.
  if (typeof value !== 'string' || !/^https:\/\/[^/?#]+\/[a-z0-9][a-z0-9_-]{0,63}$/.test(value)) return null;
  if (/[\u0000-\u0020\u007f\\@]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.href !== value || url.port || url.hostname.endsWith('.')) return null;
    return value;
  } catch {
    return null;
  }
}

export function requestIntent(
  destinationUrl: string,
  prior: CreateInput | null,
  nextKey: () => string,
  oneUse = false,
  title = '',
  slug = '',
): CreateInput {
  if (prior?.destinationUrl === destinationUrl && !!prior.oneUse === oneUse &&
      (prior.title ?? '') === title && (prior.slug ?? '') === slug) return prior;
  return { destinationUrl, idempotencyKey: nextKey(), ...(oneUse && { oneUse: true }),
    ...(title && { title }), ...(slug && { slug }) };
}

export const createErrors = {
  auth: 'ログインが必要です。ログインを確認してからもう一度お試しください。',
  forbidden: '短縮リンクを作成する権限がありません。',
  invalid: 'リンク先URLを受け付けられませんでした。入力を確認してください。',
  slug: 'この短縮名は使用済みです。作成オプションで別の短縮名を指定してください。',
  conflict: '作成内容が以前の操作と競合しました。入力を確認してください。',
  rate: '作成が集中しています。少し待ってからもう一度お試しください。',
  unknown: '作成の結果を確認できませんでした。同じ操作として再試行できます。',
} as const;
