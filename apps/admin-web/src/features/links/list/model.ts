import { linkSort, listInput, type ListQuery as ApiListQuery } from '@shoug-link/admin-contract/links';
import { primarySearch } from './primary-search.ts';

export type Status = 'active' | 'paused' | 'deleted';
export type ListQuery = { folderId?:string; tagIds?:string; favorite?: 'true'; q?: string; cursor?: string;
  limit?: number; status?: Status; sort?: ApiListQuery['sort'] };
export type ListItem = {
  folderId?: string|null;
  tagIds?: string[];
  id: string;
  startsAt?: string|null;
  expiresAt?: string|null;
  isFavorite?: boolean;
  title: string;
  description: string | null;
  shortUrl: string;
  destinationUrl: string;
  revision: number;
  etag: string;
  status: Status;
};
export type ListPage = { items: ListItem[]; nextCursor: string | null };
export type ListLinks = (query: ListQuery, signal?: AbortSignal) => Promise<ListPage>;

// Most quick-created links have no title. Keep them distinguishable without
// exposing query parameters or fragments in the list or command summaries.
export function linkName(item: ListItem) {
  return item.title.trim() || item.destinationUrl.split(/[?#]/, 1)[0] || '無題';
}

export function isStatus(value: string | null): value is Status {
  return value === 'active' || value === 'paused' || value === 'deleted';
}

export function validSearch(value: string) {
  return value.length <= 326 && !/[\u0000-\u001f\u007f]/.test(value) &&
    (value.length <= 256 || !!primarySearch(value.trim()));
}

export function sortFilter(value: string | null) {
  const sort = linkSort.safeParse(value);
  return sort.success && sort.data !== 'newest' ? sort.data : undefined;
}

export function fromLocation(): ListQuery {
  const params = new URLSearchParams(location.search);
  const q = params.get('q')?.trim();
  const status = params.get('status');
  const sort = sortFilter(params.get('sort'));
  const classification = listInput.pick({folderId:true,tagIds:true}).safeParse({
    folderId:params.get('folderId')??undefined,tagIds:params.get('tagIds')??undefined,
  });
  return {
    ...(classification.success && classification.data),
    ...(params.get('favorite') === 'true' && { favorite: 'true' as const }),
    ...(q && validSearch(q) && { q }),
    ...(isStatus(status) && { status }),
    ...(sort && {sort}),
  };
}

export function saveFilters({ q, status, favorite, folderId, tagIds, sort }: ListQuery, replace = false, folderView?: boolean) {
  const url = new URL(location.href);
  if (folderView === true) url.searchParams.set('view','folders');
  else if (folderView === false) url.searchParams.delete('view');
  // Keep pasted URLs and query strings out of navigation history.
  if (q && !/[:/?#@=&%]/.test(q)) url.searchParams.set('q', q);
  else url.searchParams.delete('q');
  if (folderId) url.searchParams.set('folderId',folderId);
  else url.searchParams.delete('folderId');
  if (tagIds) url.searchParams.set('tagIds',tagIds);
  else url.searchParams.delete('tagIds');
  if (favorite) url.searchParams.set('favorite', favorite);
  else url.searchParams.delete('favorite');
  if (status) url.searchParams.set('status', status);
  else url.searchParams.delete('status');
  if (sort && sort !== 'newest') url.searchParams.set('sort', sort);
  else url.searchParams.delete('sort');
  if (replace) history.replaceState(null, '', url);
  else if (url.href !== location.href) history.pushState(null, '', url);
}

export function listError(error: unknown, fallback = '一覧を取得できませんでした。接続を確認して再試行してください。') {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : null;
  if (status === 401) return 'ログインの有効期限が切れました。再ログインしてください。';
  if (status === 403) return 'リンクを閲覧する権限がありません。';
  if (status === 429) return 'しばらく待ってから再試行してください。';
  return fallback;
}
