import type { ListQuery } from './model.ts';

/** Describe only the supplied empty list page, not a failed read or all stored links.
 * Sorting is a preference, not a search constraint. */
export function emptyListState(filters: ListQuery, hasEarlier: boolean, hasLater: boolean, canFocusCreate: boolean) {
  const query = !!filters.q;
  const classification = !!(filters.folderId || filters.tagIds);
  const filtered = query || classification || !!filters.favorite || !!filters.status || hasEarlier || hasLater;
  if (hasEarlier || hasLater) return {
    title: '条件に合うリンクがありません。',
    note: 'このページに表示できるリンクはありません。別のページを確認できます。',
    first: hasEarlier, clearSearch: false, clearAll: filtered && !hasLater, focusCreate: false,
  };
  const note = query ? '検索語だけを解除して、現在の絞り込みと並び順で確認できます。'
    : classification ? '選択したフォルダやタグと、ほかの絞り込み条件を確認してください。'
    : filters.favorite ? 'お気に入りに登録したリンクが、この表示条件にありません。'
    : filters.status === 'deleted' ? 'ごみ箱に表示するリンクはありません。'
    : filters.status === 'paused' ? '停止中のリンクが、この表示条件にありません。'
    : filters.status === 'active' ? '公開設定のリンクが、この表示条件にありません。'
    : canFocusCreate ? 'URLを短縮すると、ここに登録したリンクが表示されます。' : '登録したリンクがここに表示されます。';
  return {
    title: filtered ? '条件に合うリンクがありません。' : 'まだリンクがありません。',
    note, first: false, clearSearch: query && (classification || !!filters.favorite || !!filters.status),
    clearAll: filtered, focusCreate: !filtered && canFocusCreate,
  };
}

export function clearEmptyFilters(filters: ListQuery, searchOnly = false): ListQuery {
  if (searchOnly) {
    const { q: _q, cursor: _cursor, ...rest } = filters;
    return rest;
  }
  return filters.sort ? { sort: filters.sort } : {};
}
