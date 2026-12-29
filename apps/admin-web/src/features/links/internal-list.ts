import { linkPage, listInput, type LinkPage, type ListQuery } from '@shoug-link/admin-contract/links';
import { parseShortUrl, parseDestination } from './quick-create/model.ts';

type Filters = Omit<ListQuery,'limit'> & {limit?:number};

export async function internalList(filters: Filters, signal?: AbortSignal): Promise<LinkPage> {
  const values = listInput.parse({...filters,limit:filters.limit?.toString()});
  const params = new URLSearchParams();
  for (const [key,value] of Object.entries(values)) {
    if (value !== undefined) params.set(key,value);
  }
  const timeout = AbortSignal.timeout(15000);
  const response = await fetch('/internal/api/links?'+params.toString(),{
    headers:{'X-Shoug-Web':'1'},credentials:'same-origin',mode:'same-origin',redirect:'error',
    referrerPolicy:'no-referrer',cache:'no-store',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    throw Object.assign(new Error('List unavailable'),{status:response.status});
  }
  const result = linkPage.safeParse(await response.json());
  if (!result.success) throw new Error('Invalid link page');
  const {items,nextCursor}=result.data;
  const requiredTags=values.tagIds?.split(',');
  // Selection is keyed by ID. A stale display paired with a newer If-Match
  // would authorize changes to a revision the user has never seen.
  if (new Set(items.map(item=>item.id)).size!==items.length ||
      new Set(items.map(item=>item.shortUrl)).size!==items.length ||
      items.length > Number(values.limit ?? 50) ||
      (nextCursor!==null && (!items.length || !nextCursor || nextCursor.length>140 || nextCursor===values.cursor)) ||
      items.some(item =>
        item.etag !== '"sl-'+item.id+'-v'+item.revision+'"' ||
        (values.status ? item.status!==values.status : item.status==='deleted') ||
        (values.favorite!==undefined && item.isFavorite!==(values.favorite==='true')) ||
        (values.folderId!==undefined && item.folderId!==values.folderId) ||
        requiredTags?.some(tag=>!item.tagIds?.includes(tag)) ||
        !parseShortUrl(item.shortUrl) || !parseDestination(item.destinationUrl) ||
        new URL(item.shortUrl).pathname !== '/'+item.slug)) throw new Error('Invalid link page');
  return result.data;
}
