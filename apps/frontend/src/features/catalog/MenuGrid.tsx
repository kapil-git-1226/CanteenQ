import { motion, useReducedMotion } from 'framer-motion';
import type { ReactNode } from 'react';
import { Button } from '../../components/ui/Button';
import { staggerContainer } from '../../lib/motion';
import type { LoadStatus } from './hooks';
import { MenuCard } from './MenuCard';
import type { MenuItem } from './types';

export interface MenuGridProps {
  status: LoadStatus;
  items: MenuItem[];
  error: string | null;
  onRetry: () => void;
  emptyMessage: string;
  /** Role-specific controls for each card. */
  renderActions?: (item: MenuItem) => ReactNode;
}

function SkeletonGrid() {
  return (
    <ul
      role="status"
      aria-label="Loading menu"
      className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3"
    >
      {Array.from({ length: 6 }, (_, i) => (
        <li key={i} className="card overflow-hidden" aria-hidden>
          <div className="skeleton aspect-[4/3] w-full rounded-none" />
          <div className="space-y-3 p-4">
            <div className="skeleton h-5 w-2/3" />
            <div className="skeleton h-4 w-full" />
            <div className="skeleton h-4 w-1/2" />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Loading skeleton, error with retry, empty state, or the animated grid of cards. */
export function MenuGrid({
  status,
  items,
  error,
  onRetry,
  emptyMessage,
  renderActions,
}: MenuGridProps) {
  const reduce = useReducedMotion();

  if (status === 'error' && items.length === 0) {
    return (
      <div role="alert" className="card space-y-3 p-6">
        <p className="text-terracotta">{error ?? 'Could not load the menu.'}</p>
        <Button variant="secondary" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  }
  if (status === 'loading' && items.length === 0) return <SkeletonGrid />;
  if (status === 'ready' && items.length === 0) {
    return (
      <div className="card p-6">
        <p className="text-ink-soft">{emptyMessage}</p>
      </div>
    );
  }

  return (
    <>
      {status === 'error' && (
        <p role="alert" className="mb-3 text-sm text-terracotta">
          {error ?? 'Could not refresh the menu.'}{' '}
          <button type="button" onClick={onRetry} className="font-medium underline">
            Retry
          </button>
        </p>
      )}
      <motion.ul
        variants={reduce ? undefined : staggerContainer}
        initial={reduce ? false : 'hidden'}
        animate="show"
        aria-label="Menu items"
        aria-busy={status === 'loading' || undefined}
        className={`grid gap-5 transition-opacity sm:grid-cols-2 lg:grid-cols-3 ${
          status === 'loading' ? 'opacity-60' : ''
        }`}
      >
        {items.map((item) => (
          <MenuCard key={item.id} item={item}>
            {renderActions?.(item)}
          </MenuCard>
        ))}
      </motion.ul>
    </>
  );
}
