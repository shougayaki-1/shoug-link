import { useRef, useState } from 'react';
import { link, type UpdateLink } from '@shoug-link/admin-contract/links';
import type { ListItem } from './list/model.ts';
import { fitsMutationBody, MutationNotSentError, rulesRestricted, webMutation } from './quick-create/internal.ts';
import { readLinkReceipt, InconsistentLinkReceipt, confirmLinkEdit } from './link-receipt.ts';
import type { RestoreCommand } from './history/restore.ts';
import { parseShortUrl } from './quick-create/model.ts';
import { retryTime, withinRetryWindow, type RetryTime } from './retry-window.ts';

export type Command = { kind: 'delete' | 'restore' } | { kind: 'duplicate' } | RestoreCommand;
type Change = Command | { kind: 'edit'; patch: UpdateLink };
type Receipt = { updated: ListItem; confirmedByRead?: boolean } | { duplicate: string };
type Failure = { message: string; stale?: boolean; conflict?: boolean; uncertain?: boolean };

const unknown = { message: '変更結果を確認できません。同じ内容で再試行するか、一覧を再取得してください。', uncertain: true };
const sizeError = '変更内容が16 KiBを超えています。名前、説明、リンク先URLなどを短くするか、変更を分けて保存してください。';

export function useLinkMutation() {
  const [failure, setFailure] = useState<Failure>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ key: string; intent: string; startedAt: RetryTime } | null>(null);
  const sending = useRef(false);

  async function save(item: ListItem, change: Change): Promise<Receipt | undefined> {
    if (sending.current || failure?.stale) return;
    const intent = JSON.stringify([item.id, item.etag, change]);
    if (pending.current && pending.current.intent !== intent) {
      setFailure({ message: '直前の変更結果が不明です。一覧を再取得して確認してください。', stale: true });
      return;
    }
    if (pending.current && !withinRetryWindow(pending.current.startedAt)) {
      setFailure({ message: '再試行できる時間を過ぎました。一覧を再取得して変更結果を確認してください。', stale: true });
      return;
    }
    // A rejection describes this attempt only. Never unlock or replace the
    // idempotency key while an earlier request might already have committed.
    const previouslyUncertain = pending.current !== null;
    const reject = (message: string) => {
      if (previouslyUncertain) setFailure(unknown);
      else {
        pending.current = null;
        setFailure({ message });
      }
    };
    const notSent = () => reject('通信を確認できず、変更を送信していません。入力内容を残したまま再試行できます。');
    if (change.kind === 'edit' && !fitsMutationBody(change.patch)) {
      reject(sizeError);
      return;
    }
    sending.current = true;
    let mutationInvoked = false;
    setBusy(true);
    setFailure(undefined);
    try {
      pending.current ??= { key: crypto.randomUUID(), intent, startedAt: retryTime() };
      const op = change.kind;
      const suffix = op === 'version' ? '/versions/' + change.version + '/restore'
        : op === 'duplicate' || op === 'restore' ? '/' + op : '';
      const patch = op === 'edit' ? change.patch : undefined;
      mutationInvoked = true;
      const { sent, response } = await webMutation('/internal/api/links/' + item.id + suffix,
        op === 'edit' ? 'PATCH' : op === 'delete' ? 'DELETE' : 'POST', pending.current.key, patch, item.etag);
      if (response.status === 401 || response.status === 403) {
        setFailure({ message: 'ログイン状態と操作権限を確認し、一覧を再取得してください。', stale: true });
        return;
      }
      if (!sent) {
        notSent();
        return;
      }
      if (op === 'edit' && response.status === 413 &&
          response.headers.get('content-type')?.split(';')[0]?.trim() === 'application/problem+json' &&
          (await response.json().catch(() => null))?.code === 'body_too_large') {
        reject(sizeError);
        return;
      }
      if (op === 'version' && await rulesRestricted(response)) {
        reject('利用上限またはパスワード保護があるため、転送条件を含む履歴は復元できません。現在の設定は変わっていません。');
        return;
      }
      if (op === 'duplicate' && response.status === 409) {
        const { code } = await response.json();
        if (code === 'usage_limit_restricted' || code === 'password_restricted') {
          reject(code === 'password_restricted'
            ? 'パスワード保護中のリンクは複製できません。新しいリンクを作成してください。'
            : '利用上限があるリンクは複製できません。新しいリンクを作成してください。');
          return;
        }
      }
      if ([404, 409, 412].includes(response.status)) {
        const conflict = response.status === 412 && op === 'edit';
        setFailure({ stale: true, conflict, message: conflict
          ? '別の変更があるため保存できません。入力内容と保存済みの値を確認してください。'
          : '別の変更があるため保存できません。一覧を再取得して最新の内容を確認してください。' });
        return;
      }
      if (response.status === 422) {
        reject('指定した設定を適用できません。転送先、ドメイン、分類を確認してください。');
        return;
      }
      if (change.kind === 'duplicate') {
        if (response.status !== 201 || response.headers.get('content-type')?.split(';')[0] !== 'application/json') throw Error();
        const result = link.parse(await response.json());
        if (result.id === item.id || result.revision !== 1 || result.status !== 'active' ||
            response.headers.get('etag') !== '"sl-' + result.id + '-v1"' ||
            result.usageLimit || result.passwordProtected || result.folderId != null || result.tagIds?.length ||
            !/^[a-z0-9]{6}$/.test(result.slug) ||
            !parseShortUrl(result.shortUrl) || result.shortUrl === item.shortUrl ||
            new URL(result.shortUrl).origin !== new URL(item.shortUrl).origin ||
            new URL(result.shortUrl).pathname !== '/' + result.slug ||
            result.destinationUrl !== item.destinationUrl) throw Error();
        pending.current = null;
        return { duplicate: result.shortUrl };
      }
      const updated = await readLinkReceipt(item, response, change);
      pending.current = null;
      return { updated };
    } catch (error) {
      if (error instanceof MutationNotSentError) notSent();
      else {
        // A user may have received a successful write but lost the receipt
        // on the mobile network/CDN. Never resend the mutation to resolve
        // this uncertainty. The exact persisted revision and settings must
        // independently confirm the requested outcome.
        if (mutationInvoked && change.kind === 'edit' && !(error instanceof InconsistentLinkReceipt)) {
          try {
            const updated = await confirmLinkEdit(item, change.patch);
            pending.current = null;
            return { updated, confirmedByRead: true };
          } catch { /* Preserve the original intent/key and unknown state. */ }
        }
        setFailure(unknown);
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  function reset() {
    if (sending.current) return;
    pending.current = null;
    setFailure(undefined);
  }
  return { failure, busy, save, reset };
}
