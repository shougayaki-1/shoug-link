import type { ListItem, ListQuery } from './model.ts';
import { primarySearch } from './primary-search.ts';

export type RecentChange = Pick<ListItem,'id'|'revision'|'shortUrl'|'status'>;

export function changeTarget(item:ListItem):RecentChange | undefined {
  if (primarySearch(item.shortUrl)?.shortUrl!==item.shortUrl) return;
  const {id,revision,shortUrl,status}=item;
  return {id,revision,shortUrl,status};
}

export function visibleChange(target:RecentChange, items:ListItem[]) {
  return items.some(item=>item.id===target.id && item.shortUrl===target.shortUrl &&
    item.revision>=target.revision);
}

export function changeQuery(target:RecentChange):ListQuery {
  return {q:target.shortUrl,...(target.status==='deleted' && {status:'deleted' as const})};
}
