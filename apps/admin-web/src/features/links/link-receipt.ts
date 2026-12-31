import { detailedLink, type DetailedLinkBody, type UpdateLink } from '@shoug-link/admin-contract/links';
import type { ListItem } from './list/model.ts';
import { findPrimary } from './list/primary-search.ts';
import { internalList } from './internal-list.ts';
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

type Change = { kind: 'edit'; patch: UpdateLink } | { kind: 'delete' | 'restore' } | RestoreCommand;

// An explicit contradictory receipt must not be hidden by a later read.
// A missing response, truncated body or a transport-altered matching ETag
// can instead be settled by verifying the current persisted configuration.
export class InconsistentLinkReceipt extends Error {}

function confirmsReceipt(item: ListItem, result: DetailedLinkBody, change: Change) {
  const expected = change.kind === 'version' ? change.settings : change.kind === 'edit' ? change.patch : {};
  const status = change.kind === 'version' ? change.settings.status :
    change.kind === 'edit' ? change.patch.status ?? item.status : undefined;
  return result.id === item.id && result.revision === item.revision + 1 &&
      result.shortUrl === item.shortUrl && !!parseDestination(result.destinationUrl) &&
      new URL(result.shortUrl).pathname === '/' + result.slug &&
      (change.kind === 'delete') === (result.status === 'deleted') &&
      (!status || result.status === status) && confirmsSettings(item, result, expected);
}

export async function readLinkReceipt(item: ListItem, response: Response, change: Change): Promise<ListItem> {
  if (response.status !== 200 || response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw Error();
  const parsed = detailedLink.safeParse(await response.json());
  if (!parsed.success || !confirmsReceipt(item, parsed.data, change)) throw new InconsistentLinkReceipt();
  const result = parsed.data;
  const etag = response.headers.get('etag');
  const expectedTag = '"sl-' + item.id + '-v' + result.revision + '"';
  if (etag !== expectedTag) {
    // A CDN may weaken or remove a strong ETag while transforming the
    // HTTP representation. Never use that transport ETag for If-Match.
    if (etag !== null && etag !== 'W/' + expectedTag) throw new InconsistentLinkReceipt();
    throw Error();
  }
  return { ...result, etag };
}

// Re-read only after an ambiguous PATCH, never repeat the write. A different
// revision, identity, missing setting or search failure is still unconfirmed.
// The existing authenticated, no-store list supplies the actual CAS ETag.
export async function confirmLinkEdit(item: ListItem, patch: UpdateLink): Promise<ListItem> {
  for (const key of ['title', 'description', 'startsAt', 'expiresAt', 'isFavorite', 'folderId', 'tagIds'] as const) {
    if (patch[key] === undefined && item[key] === undefined) throw Error();
  }
  const signal = AbortSignal.timeout(8000);
  const page = await findPrimary(internalList, { q: item.shortUrl }, signal);
  if (page.items.length !== 1 || !page.items[0]) throw Error();
  const [updated] = page.items;
  const { etag, ...body } = updated;
  const parsed = detailedLink.safeParse(body);
  if (!parsed.success || etag !== '"sl-' + item.id + '-v' + (item.revision + 1) + '"' ||
      !confirmsReceipt(item, parsed.data, { kind: 'edit', patch })) throw Error();
  return updated;
}
