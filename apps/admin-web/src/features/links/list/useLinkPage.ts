import { useEffect, useState } from 'react';
import { fromLocation, listError, type ListLinks, type ListQuery } from './model.ts';
import { findPrimary, primarySearch, type SearchPage, type SearchProgress } from './primary-search.ts';

type Request = { filters: ListQuery; cursors: string[]; generation: number; pageRefresh: number; exact?: boolean; after?: SearchProgress };
type Snapshot = { request: Request; listLinks: ListLinks; page?: SearchPage; failure?: string; authenticationRequired?: boolean };

export function useLinkPage(listLinks: ListLinks, generation: number, pageRefresh: number) {
  const [request, setRequest] = useState<Request>(() => ({ filters: fromLocation(), cursors: [], generation, pageRefresh }));
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const target = primarySearch(request.filters.q);
  const exact = !!target && (!!request.exact || !target.textAllowed);
  if (request.generation !== generation) {
    setRequest({ ...request, cursors: [], generation, pageRefresh, after:undefined });
  } else if (request.pageRefresh !== pageRefresh) {
    // A new reservation may now precede all the candidates we checked.
    // Preserve a located primary and normal pagination, but restart a miss.
    const found = snapshot?.request === request && snapshot.listLinks === listLinks && snapshot.page?.items.length;
    setRequest({ ...request, pageRefresh, after:found ? request.after : undefined });
  }

  useEffect(() => {
    const controller = new AbortController();
    const cursor = request.cursors.at(-1);
    const read = exact ? findPrimary(listLinks, request.filters, controller.signal, request.after)
      : listLinks({ ...request.filters, ...(cursor && { cursor }) }, controller.signal);
    read.then(
      page => { if (!controller.signal.aborted) setSnapshot({ request, listLinks, page }); },
      error => { if (!controller.signal.aborted) setSnapshot({ request, listLinks, failure: listError(error), authenticationRequired: error && typeof error === 'object' && 'status' in error && error.status === 401 }); },
    );
    return () => controller.abort();
  }, [request, listLinks, exact]);

  // Never offer the previous result for display, export or mutation while
  // a different query, cursor, revision or provider is being loaded.
  const result = snapshot?.request === request && snapshot.listLinks === listLinks ? snapshot : null;
  return {
    ...request, target, exact, page: result?.page, failure: result?.failure, authenticationRequired: result?.authenticationRequired, loading: !result,
    reset: (filters: ListQuery, keepExact = exact && filters.q === request.filters.q) =>
      setRequest({ filters, cursors: [], generation, pageRefresh, exact:keepExact }),
    moreMatches: () => setRequest({ ...request, after:result?.page?.searchAfter }),
    changePage: (cursors: string[]) => setRequest({ ...request, cursors }),
    // A star does not move a matching link in creation order. Don't discard
    // the continuation the user followed to find it when changing that flag.
    reloadAfterFavorite: () => setRequest(previous => ({ ...previous,
      after:previous.filters.sort==='updated' || previous.filters.favorite ? undefined : previous.after,
    })),
    reload: () => setRequest(previous => ({ ...previous, after:result?.failure ? previous.after : undefined })),
  };
}
