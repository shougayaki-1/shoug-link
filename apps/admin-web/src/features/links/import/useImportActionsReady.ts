import { useEffect, useState } from 'react';

// Review and Publish can occupy the same coordinates, as can Stop and
// Resume when a check or write finishes. Let a double tap finish first.
export function useImportActionsReady(scan: { phase:string }) {
  const [ready, setReady] = useState<typeof scan>();
  useEffect(() => {
    if (scan.phase === 'reading') return;
    const timer = window.setTimeout(() => setReady(scan),500);
    return () => window.clearTimeout(timer);
  }, [scan]);
  return ready === scan;
}
