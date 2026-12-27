// A tab-scoped reminder only. Never persist the intent, receipt, key or identity.
const markers = { single: 'shoug-link-review-create', import: 'shoug-link-review-import' };

export function needsCreateReview(): boolean {
  try {
    return Object.values(markers).some(marker => sessionStorage.getItem(marker) === '1');
  } catch {
    // A browser that blocks storage cannot tell us how the last request ended.
    return (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload';
  }
}

export function markCreateReview(pending: boolean, source: keyof typeof markers = 'single') {
  const marker = markers[source];
  try {
    if (pending) sessionStorage.setItem(marker, '1');
    else sessionStorage.removeItem(marker);
  } catch {
    // Storage is optional. A failure here must never change the request outcome.
  }
}
