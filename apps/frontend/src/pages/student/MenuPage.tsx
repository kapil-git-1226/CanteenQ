import { MapPin } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { AddToCart } from '../../features/cart/AddToCart';
import { useOutlets, useMenu } from '../../features/catalog/hooks';
import { MenuFilterBar, Pagination, useMenuFilterState } from '../../features/catalog/MenuFilters';
import { MenuGrid } from '../../features/catalog/MenuGrid';
import { Button } from '../../components/ui/Button';
import { listStudentOutlets } from '../../features/catalog/api';
import { OutletSelect } from '../../features/catalog/OutletSelect';
import { useCartStore } from '../../store/cart';

export function MenuPage() {
  const outlets = useOutlets(listStudentOutlets);
  const [params, setParams] = useSearchParams();
  const cartOutletId = useCartStore((s) => s.outletId);
  const requestedOutlet = params.get('canteen') ?? cartOutletId;
  const outlet =
    outlets.outlets.find((entry) => entry.id === requestedOutlet) ?? outlets.outlets[0];

  return (
    <section aria-labelledby="menu-heading" className="space-y-6">
      <div className="space-y-2 rounded-card border border-line bg-paper p-5 sm:p-7">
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
          <OutletSelect
            outlets={outlets.outlets}
            outletId={outlet.id}
            onChange={(id) => setParams({ canteen: id })}
          />
          {cartOutletId && cartOutletId !== outlet.id && (
            <p className="text-sm text-ink-soft">
              Your cart holds food from another canteen. Adding a dish here starts a new cart.
            </p>
          )}
          <OutletMenu key={outlet.id} outletId={outlet.id} />
        </>
      )}
    </section>
  );
}

function OutletMenu({ outletId }: { outletId: string }) {
  const filterState = useMenuFilterState();
  const menu = useMenu(outletId, filterState.filters);

  return (
    <>
      <MenuFilterBar state={filterState} showLegacyCategory={false} />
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
      <a href="/menu-photos/credits.txt" className="inline-block text-xs text-ink-soft underline">
        Food photo credits
      </a>
    </>
  );
}
