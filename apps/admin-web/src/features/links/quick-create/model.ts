import { isPublicShortUrl, linkId } from '@shoug-link/admin-contract/links';

export type CreateInput = Readonly<{ destinationUrl: string; idempotencyKey: string; oneUse?: true; title?: string; slug?: string }>;

// Keep only the identity needed to find the new link. The destination,
// password and other submitted fields have no place in a success receipt.
export type CreatedLink = Readonly<{ id: string; revision: number; etag: string; shortUrl: string; slug: string }>;

export function createdReceipt({ id, revision, etag, shortUrl, slug }: CreatedLink, requestedSlug?: string): CreatedLink | null {
  if (!linkId.safeParse(id).success || revision !== 1 || etag !== '"sl-' + id + '-v1"' ||
      typeof slug !== 'string' || typeof shortUrl !== 'string' || !isPublicShortUrl({ shortUrl, slug }) ||
      (requestedSlug ? slug !== requestedSlug : !/^[a-z0-9]{6}$/.test(slug))) return null;
  return { id, revision, etag, shortUrl, slug };
}

// A rejected response describes this call. It cannot settle an earlier
// ambiguous attempt unless the adapter returns its confirmed created result.
export type CreateOutcome =
  | ({ kind: 'created' } & CreatedLink)
  | { kind: 'rejected'; reason: 'auth' | 'forbidden' | 'invalid' | 'conflict' | 'slug' | 'rate' }
  | { kind: 'unknown' };

// Only the ephemeral call receives a password. Retried CreateInput never stores one.
export type CreateLink = (input: CreateInput & Readonly<{ password?: string }>) => Promise<CreateOutcome>;

export { canRetryMutation as canRetryCreate } from '../retry-window.ts';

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
