import { isPublicShortUrl, type LinkVersion } from '@shoug-link/admin-contract/links';
import { parseDestination } from '../quick-create/model.ts';

// Only the version number goes to the restore endpoint. Keep the visible
// settings locally for confirmation and verification of the returned revision.
export function restoreCommand(before: LinkVersion, after: LinkVersion, shortUrl: string) {
  const { status, slug, domainId, destinationUrl, startsAt, expiresAt, isFavorite,
    title, description, folderId, tagIds } = before.snapshot;
  if (before.linkId !== after.linkId || before.version >= after.version ||
      after.snapshot.status === 'deleted' || status === 'deleted' ||
      slug !== after.snapshot.slug || domainId !== after.snapshot.domainId ||
      !isPublicShortUrl({ slug, shortUrl }) || !parseDestination(destinationUrl) ||
      isFavorite === undefined || startsAt === undefined || expiresAt === undefined ||
      (startsAt && expiresAt && Date.parse(startsAt) >= Date.parse(expiresAt))) return;
  return {
    kind: 'version' as const, version: before.version,
    settings: { status, destinationUrl, startsAt, expiresAt, isFavorite, title, description, folderId, tagIds },
  };
}

export type RestoreCommand = NonNullable<ReturnType<typeof restoreCommand>>;
