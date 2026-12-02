import { useMenu } from '../../features/catalog/hooks';
import { MenuFilterBar, Pagination, useMenuFilterState } from '../../features/catalog/MenuFilters';
import { MenuGrid } from '../../features/catalog/MenuGrid';
import { StockControls } from '../../features/catalog/StockControls';
import { useAuthStore } from '../../store/auth';

/** Staff manage availability and today's stock for their own outlet only (server enforces it). */
export function StockPage() {
  const outletId = useAuthStore((s) => s.user?.outletId ?? null);
  const filterState = useMenuFilterState();
  const menu = useMenu(outletId, filterState.filters);

  return (
    <section aria-labelledby="stock-heading" className="space-y-6">
      <div className="space-y-2">
        <h1 id="stock-heading" className="text-4xl">
          Stock
        </h1>
        <div className="double-rule max-w-xs" aria-hidden />
        <p className="text-ink-soft">
          Switch dishes on or off and set today&apos;s limit for outlet{' '}
          <strong className="text-ink">{outletId ?? 'unassigned'}</strong>.
        </p>
      </div>

      {!outletId ? (
        <div role="alert" className="card p-6">
          <p className="text-terracotta">
            Your account is not assigned to an outlet yet. Ask an administrator to assign one.
          </p>
        </div>
      ) : (
        <>
          <MenuFilterBar state={filterState} />
          <MenuGrid
            status={menu.status}
            items={menu.items}
            error={menu.error}
            onRetry={menu.reload}
            emptyMessage={
              filterState.hasActiveFilters
                ? 'Nothing matches those filters.'
                : 'This outlet has no menu items yet.'
            }
            renderActions={(item) => <StockControls item={item} onChanged={menu.reload} />}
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
