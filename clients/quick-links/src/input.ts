import type { Action } from './index.js';

export function isDestination(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 4096 || !/^https?:\/\/[^/?#]/i.test(value) ||
      /[\u0000-\u0020\u007f\\]/.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return !url.username && !url.password && url.href.length <= 4096;
}

export const notConfigured = '接続設定がありません。承認済みの検証版が必要です。';
export const failed = '処理を完了できませんでした。接続と認証を確認してください。';

type Intent = Extract<Action, {kind:'create'}>;

/** Keep uncertain writes in memory for the lifetime of this form, even when editing another URL. */
export function createRequest() {
  const pending = new Map<string,Intent>();
  return {
    begin(url: string, slug: string): Intent {
      const destinationUrl = url.trim();
      const name = slug.trim() || undefined;
      const id = JSON.stringify([destinationUrl,name]);
      const previous = pending.get(id);
      if (previous) return previous;
      const intent = {kind:'create' as const, destinationUrl, slug:name, key:crypto.randomUUID()};
      pending.set(id,intent);
      return intent;
    },
    complete(intent: Intent) {
      const id = JSON.stringify([intent.destinationUrl,intent.slug]);
      if (pending.get(id)?.key === intent.key) pending.delete(id);
    },
  };
}
