import { isPublicShortUrl, listInput } from '@shoug-link/admin-contract/links';
import type { ListLinks, ListPage, ListQuery } from './model.ts';

export function primarySearch(q?: string) {
  if (!q || q.length > 326 || !q.startsWith('https://')) return;
  const slug = q.slice(q.lastIndexOf('/') + 1);
  if (isPublicShortUrl({ shortUrl:q, slug })) return { url:q, slug, textAllowed:q.length <= 256 };
}

// Never expose a candidate cursor to the list pager or to a multi-page export.
export type SearchProgress = { cursor: string; checked: number; visited: ReadonlySet<string> };
export type SearchPage = ListPage & { searchAfter?: SearchProgress };

export async function findPrimary(listLinks: ListLinks, filters: ListQuery, signal: AbortSignal,
  after?: SearchProgress): Promise<SearchPage> {
  const target = primarySearch(filters.q);
  if (!target) throw Error('Invalid primary URL');
  // Keep the prior chain intact on failure, so retry can read the same pages.
  const seen = new Set(after?.visited);
  let progress = after;
  // Short/common slugs also match destinations, titles, descriptions and tags.
  // Limit the work of one action and let the owner continue from the next page.
  for (let index=0; index<2; index++) {
    signal.throwIfAborted();
    const page = await listLinks({ ...filters, q:target.slug, limit:200,
      ...(progress && { cursor:progress.cursor }) }, signal);
    signal.throwIfAborted();
    const matches = page.items.filter(item => item.shortUrl === target.url);
    if (matches.length > 1 || matches.some(item =>
      filters.status ? item.status !== filters.status : item.status === 'deleted')) {
      throw Error('Inconsistent primary URL result');
    }
    if (matches.length || page.nextCursor === null) return { items:matches, nextCursor:null };
    if (!page.items.length || !page.nextCursor || seen.has(page.nextCursor) ||
        !listInput.shape.cursor.safeParse(page.nextCursor).success) throw Error('Invalid search cursor');
    seen.add(page.nextCursor);
    progress = { cursor:page.nextCursor, checked:(progress?.checked ?? 0) + page.items.length, visited:seen };
  }
  return { items:[], nextCursor:null, searchAfter:progress };
}
