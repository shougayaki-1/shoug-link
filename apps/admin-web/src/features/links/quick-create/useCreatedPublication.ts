import { useLayoutEffect, useState } from 'react';
import type { ListItem } from '../list/model.ts';
import type { Publication } from '../list/publication-period.ts';
import type { CreatedLink } from './model.ts';

type Latest = CreatedLink & Publication;

// Being absent from a filtered page says nothing about a link's status.
// Only advance the one visible result using a verified, newer revision.
export function observedPublication(previous: Latest | undefined, items: readonly ListItem[]) {
  if (!previous) return;
  const next = items.find(item => item.id === previous.id);
  if (!next || next.shortUrl !== previous.shortUrl || !Number.isSafeInteger(next.revision) ||
      next.revision <= previous.revision || next.etag !== '"sl-' + next.id + '-v' + next.revision + '"') return previous;
  const { id, shortUrl, revision, etag, status, startsAt, expiresAt } = next;
  return { id, shortUrl, slug:previous.slug, revision, etag, status, startsAt, expiresAt };
}

export function useCreatedPublication(items: ListItem[] | undefined) {
  const [latest, setLatest] = useState<Latest>();
  useLayoutEffect(() => {
    if (items) setLatest(previous => observedPublication(previous, items));
  }, [items]);

  function track(receipt?: CreatedLink) {
    // The creation endpoint accepts no schedule. Do not cache the eventual
    // destination, name, description or other editor fields here.
    setLatest(receipt && { ...receipt, status:'active', startsAt:null, expiresAt:null });
  }
  function committed(item: ListItem) {
    setLatest(previous => observedPublication(previous, [item]));
  }
  return { latest, track, committed };
}

export type CreatedPublication = Pick<ReturnType<typeof useCreatedPublication>, 'latest' | 'track'>;
