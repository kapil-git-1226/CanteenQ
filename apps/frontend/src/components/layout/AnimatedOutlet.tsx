import { Suspense } from 'react';
import { useLocation, useOutlet } from 'react-router-dom';
import { PageTransition } from './PageTransition';

/** Route content with the shared page transition. Shells stay mounted while pages animate. */
export function AnimatedOutlet() {
  const location = useLocation();
  const outlet = useOutlet();
  return (
    <PageTransition key={location.pathname}>
      <Suspense
        fallback={<div role="status" aria-label="Loading page" className="skeleton h-32" />}
      >
        {outlet}
      </Suspense>
    </PageTransition>
  );
}
