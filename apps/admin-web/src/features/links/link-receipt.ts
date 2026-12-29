import { detailedLink, type DetailedLinkBody, type UpdateLink } from '@shoug-link/admin-contract/links';
import type { ListItem } from './list/model.ts';
import { parseDestination } from './quick-create/model.ts';
import type { RestoreCommand } from './history/restore.ts';

// A partial edit keeps its original target, other settings and base revision.
// Do not accept, display or reuse a receipt from another operation.
function confirmsSettings(before: ListItem, result: DetailedLinkBody, patch: UpdateLink) {
  const destination = patch.destinationUrl ? new URL(patch.destinationUrl).href : before.destinationUrl;
  if (result.destinationUrl !== destination) return false;
  for (const key of ['title', 'description', 'startsAt', 'expiresAt', 'isFavorite', 'folderId'] as const) {
    const expected = patch[key] !== undefined ? patch[key] : before[key];
    if (expected !== undefined && result[key] !== expected) return false;
  }
  const tags = patch.tagIds ?? before.tagIds;
  return !tags || (result.tagIds?.length === tags.length && tags.every(id => result.tagIds?.includes(id)));
}

export async function readLinkReceipt(item: ListItem, response: Response, change:
  { kind: 'edit'; patch: UpdateLink } | { kind: 'delete' | 'restore' } | RestoreCommand): Promise<ListItem> {
  if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0] !== 'application/json') throw Error();
  const result = detailedLink.parse(await response.json());
  const etag = response.headers.get('etag');
  const expected = change.kind === 'version' ? change.settings : change.kind === 'edit' ? change.patch : {};
  const status = change.kind === 'version' ? change.settings.status :
    change.kind === 'edit' ? change.patch.status ?? item.status : undefined;
  if (result.id !== item.id || result.revision !== item.revision + 1 || etag !== '"sl-' + item.id + '-v' + result.revision + '"' ||
      result.shortUrl !== item.shortUrl || !parseDestination(result.destinationUrl) ||
      new URL(result.shortUrl).pathname !== '/' + result.slug ||
      (change.kind === 'delete') !== (result.status === 'deleted') ||
      (status && result.status !== status) || !confirmsSettings(item, result, expected)) throw Error();
  return { ...result, etag };
}
