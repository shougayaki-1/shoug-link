export type Status = 'active' | 'paused' | 'deleted';
export type ListQuery = { favorite?: 'true'; q?: string; cursor?: string; limit?: number; status?: Status };
export type ListItem = {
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
export type ListLinks = (query: ListQuery) => Promise<ListPage>;

export function isStatus(value: string | null): value is Status {
  return value === 'active' || value === 'paused' || value === 'deleted';
}

export function validSearch(value: string) {
  return value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
}

export function fromLocation(): ListQuery {
  const params = new URLSearchParams(location.search);
  const q = params.get('q')?.trim();
  const status = params.get('status');
  return {
    ...(params.get('favorite') === 'true' && { favorite: 'true' as const }),
    ...(q && validSearch(q) && { q }),
    ...(isStatus(status) && { status }),
  };
}

export function saveFilters({ q, status, favorite }: ListQuery) {
  const url = new URL(location.href);
  // Keep pasted URLs and query strings out of navigation history.
  if (q && !/[:/?#@=&%]/.test(q)) url.searchParams.set('q', q);
  else url.searchParams.delete('q');
  if (favorite) url.searchParams.set('favorite', favorite);
  else url.searchParams.delete('favorite');
  if (status) url.searchParams.set('status', status);
  else url.searchParams.delete('status');
  if (url.href !== location.href) history.pushState(null, '', url);
}

export function listError(error: unknown) {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : null;
  if (status === 401) return 'ログインの有効期限が切れました。再ログインしてください。';
  if (status === 403) return 'リンクを閲覧する権限がありません。';
  if (status === 429) return 'しばらく待ってから再試行してください。';
  return '一覧を取得できませんでした。接続を確認して再試行してください。';
}
