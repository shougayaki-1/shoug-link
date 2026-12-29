import { useEffect, useState } from 'react';
import { fromLocation, listError, type ListLinks, type ListPage, type ListQuery } from './model.ts';

type Request = { filters: ListQuery; cursors: string[]; generation: number };
type Snapshot = { request: Request; listLinks: ListLinks; pageRefresh: number; page?: ListPage; failure?: string };

export function useLinkPage(listLinks: ListLinks, generation: number, pageRefresh: number) {
  const [request, setRequest] = useState<Request>(() => ({ filters: fromLocation(), cursors: [], generation }));
  const [snapshot, setSnapshot] = useState<Snapshot>();
  if (request.generation !== generation) setRequest({ ...request, cursors: [], generation });

  useEffect(() => {
    const controller = new AbortController();
    const cursor = request.cursors.at(-1);
    listLinks({ ...request.filters, ...(cursor && { cursor }) }, controller.signal).then(
      page => { if (!controller.signal.aborted) setSnapshot({ request, listLinks, pageRefresh, page }); },
      error => { if (!controller.signal.aborted) setSnapshot({ request, listLinks, pageRefresh, failure: listError(error) }); },
    );
    return () => controller.abort();
  }, [request, listLinks, pageRefresh]);

  // Never offer the previous result for display, export or mutation while
  // a different query, cursor, revision or provider is being loaded.
  const result = snapshot?.request === request && snapshot.listLinks === listLinks &&
    snapshot.pageRefresh === pageRefresh ? snapshot : null;
  return {
    ...request, page: result?.page, failure: result?.failure, loading: !result,
    reset: (filters: ListQuery) => setRequest({ filters, cursors: [], generation }),
    changePage: (cursors: string[]) => setRequest({ ...request, cursors }),
    reload: () => setRequest(previous => ({ ...previous })),
  };
}
