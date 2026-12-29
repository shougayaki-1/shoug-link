import type { ListItem, ListLinks } from '../list/model.ts';
import type { CreatedLink } from './model.ts';

export type OpenCreated = (receipt: CreatedLink, target: HTMLElement, signal: AbortSignal) => Promise<string | undefined>;

const PAGE_SIZE = 50;
const MAX_PAGES = 4;

// The single-link GET lacks editor fields. Search the list separately, without
// the user's filters or cursor. A slug can match other domains and free text.
export async function findCreatedLink(receipt: CreatedLink, listLinks: ListLinks, signal: AbortSignal): Promise<ListItem | string> {
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    signal.throwIfAborted();
    const { items, nextCursor } = await listLinks({ q: receipt.slug, limit: PAGE_SIZE, ...(cursor && { cursor }) }, signal);
    signal.throwIfAborted();
    if (items.length > PAGE_SIZE) throw new Error('Oversized lookup page');
    const matches = items.filter(item => item.id === receipt.id || item.shortUrl === receipt.shortUrl);
    const item = matches[0];
    if (item) {
      // A newer list revision is valid. Pass its complete snapshot and ETag
      // together, never the ETag from creation paired with new field values.
      if (matches.length !== 1 || item.id !== receipt.id || item.shortUrl !== receipt.shortUrl ||
          item.status === 'deleted' || !Number.isSafeInteger(item.revision) || item.revision < receipt.revision ||
          item.etag !== (item.revision === receipt.revision ? receipt.etag : '"sl-' + item.id + '-v' + item.revision + '"')) {
        throw new Error('Conflicting created link');
      }
      return item;
    }
    if (nextCursor === null) return '作成したリンクが見つかりません。リンク一覧やごみ箱を確認してください。';
    if (!nextCursor || cursors.has(nextCursor)) throw new Error('Invalid lookup cursor');
    cursors.add(nextCursor);
    cursor = nextCursor;
  }
  return '候補が多いため、詳細を特定できませんでした。一覧の条件を解除して短縮名で検索してください。';
}
