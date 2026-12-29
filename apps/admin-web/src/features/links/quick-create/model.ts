import { isPublicShortUrl, linkId, type PublicDomain } from '@shoug-link/admin-contract/links';

export type DomainChoice = Readonly<Pick<PublicDomain, 'id' | 'hostname'>>;
type Settings = Readonly<{
  oneUse?: boolean; title?: string; slug?: string; description?: string; folderId?: string; tagIds?: string[]; domain?: DomainChoice;
}>;
export type CreateInput = Readonly<{ destinationUrl: string; idempotencyKey: string }> & Settings;

// Keep only the identity needed to find the new link. The destination,
// password and other submitted fields have no place in a success receipt.
export type CreatedLink = Readonly<{ id: string; revision: number; etag: string; shortUrl: string; slug: string }>;

export function createdReceipt({ id, revision, etag, shortUrl, slug }: CreatedLink, requestedSlug?: string, domain?: DomainChoice): CreatedLink | null {
  if (!linkId.safeParse(id).success || revision !== 1 || etag !== '"sl-' + id + '-v1"' ||
      typeof slug !== 'string' || typeof shortUrl !== 'string' || !isPublicShortUrl({ shortUrl, slug }) ||
      (requestedSlug ? slug !== requestedSlug : !/^[a-z0-9]{6}$/.test(slug)) ||
      (domain && new URL(shortUrl).hostname !== domain.hostname)) return null;
  return { id, revision, etag, shortUrl, slug };
}

// A rejected response describes this call. It cannot settle an earlier
// ambiguous attempt unless the adapter returns its confirmed created result.
export type CreateOutcome =
  | ({ kind: 'created' } & CreatedLink)
  | { kind: 'rejected'; reason: 'auth' | 'forbidden' | 'invalid' | 'size' | 'classification' | 'domain' | 'conflict' | 'slug' | 'rate' }
  | { kind: 'unknown'; settings?: true };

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

// Use one explicit set of fields for the retry key and the submitted intent.
// Never spread UI state (in particular the password controls) into a request.
function submittedSettings({ oneUse, title, slug, description, folderId, tagIds, domain }: Settings): Settings {
  return { ...(oneUse && { oneUse: true }), ...(title && { title }), ...(slug && { slug }),
    ...(description?.trim() && { description }), ...(folderId && { folderId }),
    ...(tagIds?.length && { tagIds: [...tagIds].sort() }),
    ...(domain && { domain: { id: domain.id, hostname: domain.hostname } }) };
}

export function createIntentKey(destinationUrl: string | null, options: Settings, protect = false) {
  const { domain, ...fields } = submittedSettings(options);
  // Only the domain ID is sent. A later display-name or hostname change must
  // not allocate a second key for the same POST.
  return JSON.stringify([destinationUrl, protect, fields, domain?.id]);
}

export function requestIntent(
  destinationUrl: string,
  prior: CreateInput | null,
  nextKey: () => string,
  options: Settings = {},
): CreateInput {
  if (prior && createIntentKey(prior.destinationUrl, prior) === createIntentKey(destinationUrl, options)) {
    // A reselected hostname changes only the local receipt check, never the
    // submitted domain ID or the key of a possibly committed creation.
    if (options.domain && options.domain.hostname !== prior.domain?.hostname) {
      return { ...prior, domain: { id: options.domain.id, hostname: options.domain.hostname } };
    }
    return prior;
  }
  return { destinationUrl, idempotencyKey: nextKey(), ...submittedSettings(options) };
}

export const createErrors = {
  auth: 'ログインが必要です。ログインを確認してからもう一度お試しください。',
  forbidden: '短縮リンクを作成する権限がありません。',
  invalid: 'リンク先URLを受け付けられませんでした。入力を確認してください。',
  size: '入力内容の合計が送信上限を超えています。説明や名前を短くしてください。',
  unavailable: '選択した短縮ドメインまたは分類が変わりました。作成オプションで確認して適用してください。',
  classification: '選んだフォルダやタグを使用できません。作成オプションで選び直してください。',
  domain: '短縮ドメインを使用できません。作成オプションで利用可能なドメインを選んでください。',
  slug: 'この短縮名は使用済みです。作成オプションで別の短縮名を指定してください。',
  conflict: '作成内容が以前の操作と競合しました。入力を確認してください。',
  rate: '作成が集中しています。少し待ってからもう一度お試しください。',
  unknown: '作成の結果を確認できませんでした。同じ操作として再試行できます。',
  settings: '作成時の設定を確認できませんでした。リンク一覧で登録状況を確認するか、同じ操作を再試行してください。',
  read: 'この設定を使うにはリンク一覧の読み込みが必要です。一覧を再取得してください。',
} as const;
