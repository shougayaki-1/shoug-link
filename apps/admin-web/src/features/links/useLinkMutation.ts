import { useRef, useState } from 'react';
import { detailedLink, link, type DetailedLinkBody, type UpdateLink } from '@shoug-link/admin-contract/links';
import type { ListItem } from './list/model.ts';
import { rulesRestricted, webMutation } from './quick-create/internal.ts';
import { parseDestination, parseShortUrl } from './quick-create/model.ts';

export type Command = { kind: 'delete' | 'restore' | 'duplicate' } | { kind: 'version'; version: number };
type Change = Command | { kind: 'edit'; patch: UpdateLink };
type Receipt = { updated: ListItem } | { duplicate: string };
type Failure = { message: string; stale?: boolean; conflict?: boolean; uncertain?: boolean };

// Never promote a revision to the next edit base until the receipt matches
// the submitted fields. In particular, an immediate star change may coexist
// with an unsaved form for the same link.
function confirmsPatch(before: ListItem, result: DetailedLinkBody, patch: UpdateLink) {
  if (result.status !== (patch.status ?? before.status)) return false;
  for (const key of ['title', 'description', 'startsAt', 'expiresAt', 'isFavorite', 'folderId'] as const) {
    if (patch[key] !== undefined && result[key] !== patch[key]) return false;
  }
  if (patch.destinationUrl && result.destinationUrl !== new URL(patch.destinationUrl).href) return false;
  return !patch.tagIds || (result.tagIds?.length === patch.tagIds.length &&
    patch.tagIds.every(id => result.tagIds?.includes(id)));
}

export function useLinkMutation() {
  const [failure, setFailure] = useState<Failure>();
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ key: string; intent: string } | null>(null);
  const sending = useRef(false);

  async function save(item: ListItem, change: Change): Promise<Receipt | undefined> {
    if (sending.current || failure?.stale) return;
    const intent = JSON.stringify([item.id, item.etag, change]);
    if (pending.current && pending.current.intent !== intent) {
      setFailure({ message: '直前の変更結果が不明です。一覧を再取得して確認してください。', stale: true });
      return;
    }
    sending.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      pending.current ??= { key: crypto.randomUUID(), intent };
      const op = change.kind;
      const suffix = op === 'version' ? '/versions/' + change.version + '/restore'
        : op === 'duplicate' || op === 'restore' ? '/' + op : '';
      const patch = op === 'edit' ? change.patch : undefined;
      const { sent, response } = await webMutation('/internal/api/links/' + item.id + suffix,
        op === 'edit' ? 'PATCH' : op === 'delete' ? 'DELETE' : 'POST', pending.current.key, patch, item.etag);
      if (!sent || response.status === 401 || response.status === 403) {
        setFailure({ message: 'ログイン状態と操作権限を確認し、一覧を再取得してください。', stale: true });
        return;
      }
      if (op === 'version' && await rulesRestricted(response)) {
        pending.current = null;
        setFailure({ message: '利用上限またはパスワード保護があるため、転送条件を含む履歴は復元できません。現在の設定は変わっていません。' });
        return;
      }
      if (op === 'duplicate' && response.status === 409) {
        const { code } = await response.json();
        if (code === 'usage_limit_restricted' || code === 'password_restricted') {
          pending.current = null;
          setFailure({ message: code === 'password_restricted'
            ? 'パスワード保護中のリンクは複製できません。新しいリンクを作成してください。'
            : '利用上限があるリンクは複製できません。新しいリンクを作成してください。' });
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
        pending.current = null;
        setFailure({ message: '指定した設定を適用できません。転送先、ドメイン、分類を確認してください。' });
        return;
      }
      if (response.headers.get('content-type')?.split(';')[0] !== 'application/json') throw Error();
      if (op === 'duplicate') {
        if (response.status !== 201) throw Error();
        const result = link.parse(await response.json());
        if (result.id === item.id || result.revision !== 1 || result.status !== 'active' ||
            !parseShortUrl(result.shortUrl) || result.shortUrl === item.shortUrl ||
            new URL(result.shortUrl).pathname !== '/' + result.slug ||
            result.destinationUrl !== item.destinationUrl) throw Error();
        pending.current = null;
        return { duplicate: result.shortUrl };
      }
      if (response.status !== 200) throw Error();
      const result = detailedLink.parse(await response.json());
      const etag = response.headers.get('etag');
      if (result.id !== item.id || result.revision !== item.revision + 1 || etag !== '"sl-' + item.id + '-v' + result.revision + '"' ||
          result.shortUrl !== item.shortUrl || !parseDestination(result.destinationUrl) ||
          new URL(result.shortUrl).pathname !== '/' + result.slug ||
          (op === 'delete') !== (result.status === 'deleted') ||
          (patch && !confirmsPatch(item, result, patch))) throw Error();
      pending.current = null;
      return { updated: { ...result, etag } };
    } catch {
      setFailure({ message: '変更結果を確認できません。同じ内容で再試行するか、一覧を再取得してください。', uncertain: true });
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
