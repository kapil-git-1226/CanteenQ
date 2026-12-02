import { MapPin } from 'lucide-react';
import { AddToCart } from '../../features/cart/AddToCart';
import { useOutlets, useMenu } from '../../features/catalog/hooks';
import { MenuFilterBar, Pagination, useMenuFilterState } from '../../features/catalog/MenuFilters';
import { MenuGrid } from '../../features/catalog/MenuGrid';
import { Button } from '../../components/ui/Button';

export function MenuPage() {
  const outlets = useOutlets();
  const outlet = outlets.outlets.find((o) => o.active) ?? null;
  const filterState = useMenuFilterState();
  const menu = useMenu(outlet?.id ?? null, filterState.filters);

  return (
    <section aria-labelledby="menu-heading" className="space-y-6">
      <div className="space-y-2">
        <h1 id="menu-heading" className="text-4xl">
          Menu
        </h1>
        <div className="double-rule max-w-xs" aria-hidden />
        {outlet && (
          <p className="flex items-center gap-2 text-sm text-ink-soft">
            <MapPin aria-hidden size={16} />
            {outlet.name}, {outlet.location} · {outlet.openTime}–{outlet.closeTime}
          </p>
        )}
      </div>

      {outlets.status === 'loading' && (
        <div role="status" aria-label="Loading canteen" className="skeleton h-24 w-full" />
      )}

      {outlets.status === 'error' && (
        <div role="alert" className="card space-y-3 p-6">
          <p className="text-terracotta">{outlets.error ?? 'Could not load the canteen.'}</p>
          <Button variant="secondary" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </div>
      )}

      {outlets.status === 'ready' && !outlet && (
        <div className="card p-6">
          <p className="text-ink-soft">
            No canteen is open for orders right now. Please check back later.
          </p>
        </div>
      )}

      {outlet && (
        <>
          <MenuFilterBar state={filterState} />
          <MenuGrid
            status={menu.status}
            items={menu.items}
            error={menu.error}
            onRetry={menu.reload}
            renderActions={(item) => (
              <div className="pt-2">
                <AddToCart item={item} />
              </div>
            )}
            emptyMessage={
              filterState.hasActiveFilters
                ? 'Nothing matches those filters. Try clearing the search or category.'
                : 'The menu is empty today.'
            }
          />
          <Pagination
            page={filterState.page}
            total={menu.total}
            limit={filterState.filters.limit ?? 12}
            onPage={filterState.setPage}
          />
        </>
      )}
    </section>
  );
}
