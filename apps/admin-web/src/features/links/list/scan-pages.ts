import { parseDestination, parseShortUrl } from '../quick-create/model.ts';
import { listError, type ListItem, type ListLinks, type ListQuery } from './model.ts';

const pageSize = 200;
const maxPages = 50;
export const scanLimit = pageSize * maxPages;
export class ScanError extends Error {}

export function scanError(error: unknown) {
  return error instanceof ScanError ? error.message : listError(error);
}

// Both callers start at the first page, regardless of which page is visible.
// The callback only accumulates local data. Never publish a partial result.
export async function scanPages(
  list: ListLinks, filters: ListQuery, signal: AbortSignal,
  visit: (page: readonly ListItem[], count: number) => void,
) {
  const ids = new Set<string>();
  const urls = new Set<string>();
  const cursors = new Set<string>();
  const { cursor: _cursor, limit: _limit, ...query } = filters;
  const tags = query.tagIds?.split(',');
  let cursor: string | undefined;
  const invalid = () => new ScanError('一覧の内容に重複や不一致があります。再取得してください。');
  for (let index = 0; index < maxPages; index++) {
    signal.throwIfAborted();
    const { items, nextCursor } = await list({ ...query, limit: pageSize, ...(cursor && { cursor }) }, signal);
    signal.throwIfAborted();
    if (items.length > pageSize ||
        (nextCursor !== null && (!nextCursor || nextCursor.length > 140 || !items.length || cursors.has(nextCursor)))) {
      throw invalid();
    }
    for (const item of items) {
      if (ids.has(item.id) || urls.has(item.shortUrl) ||
          item.etag !== '"sl-' + item.id + '-v' + item.revision + '"' ||
          !parseShortUrl(item.shortUrl) || !parseDestination(item.destinationUrl) ||
          (query.status ? item.status !== query.status : item.status === 'deleted') ||
          (query.favorite && !item.isFavorite) || (query.folderId && item.folderId !== query.folderId) ||
          tags?.some(tag => !item.tagIds?.includes(tag))) throw invalid();
      ids.add(item.id);
      urls.add(item.shortUrl);
    }
    visit(items, ids.size);
    signal.throwIfAborted();
    if (nextCursor === null) return;
    cursor = nextCursor;
    cursors.add(cursor);
  }
  throw new ScanError('一度に確認できるのは最大' + scanLimit.toLocaleString('ja-JP') + '件（' + maxPages + 'ページ）です。');
}
