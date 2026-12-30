export type Query = { query:string; trail:string[]; primary:boolean };

/** The Favorites command is a distinct view; clearing search conditions never changes that scope. */
export function recentQuery(): Query {
  return {query:'',trail:[],primary:false};
}

export function resetSearchTitle(search: Query, favorites: boolean): string | null {
  if (search.query === '' && search.trail.length === 0 && !search.primary) return null;
  return favorites ? '検索条件を解除してお気に入り一覧へ' : '検索条件を解除して最近のリンクへ';
}
