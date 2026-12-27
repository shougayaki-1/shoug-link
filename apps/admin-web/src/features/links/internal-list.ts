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
  if (!result.success || result.data.items.some(item =>
    !parseShortUrl(item.shortUrl) || !parseDestination(item.destinationUrl) ||
    new URL(item.shortUrl).pathname !== '/'+item.slug)) throw new Error('Invalid link page');
  return result.data;
}
