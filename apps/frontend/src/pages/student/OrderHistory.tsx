import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useCartStore } from '../../store/cart';
import { Badge, type BadgeTone } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { formatPrice } from '../../features/catalog/types';
import { useMyOrders } from '../../features/orders/hooks';
import { STATUS_LABEL, type Order, type OrderStatus } from '../../features/orders/types';
import { paymentSummary } from '../../features/payments/types';

export const STATUS_TONE: Partial<Record<OrderStatus, BadgeTone>> = {
  PLACED: 'success',
  ACCEPTED: 'success',
  PREPARING: 'warning',
  READY: 'success',
  PICKED_UP: 'neutral',
  FAILED: 'danger',
  NO_SHOW: 'danger',
};

const PAGE_SIZE = 10;

/** Reorder needs the dish names and prices, which an order has once the catalog priced it. */
const canReorder = (o: Order): boolean =>
  o.items.length > 0 && o.items.every((i) => i.name !== null && i.pricePaise !== null);

export function OrderHistory() {
  const navigate = useNavigate();
  const reorder = useCartStore((s) => s.reorder);
  const [page, setPage] = useState(1);
  const { status, orders, total, error, reload } = useMyOrders(page, PAGE_SIZE, 'PICKED_UP');
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <section aria-labelledby="order-history" className="space-y-4">
      <h2 id="order-history" className="text-2xl">
        Order history
      </h2>

      {status === 'loading' && orders.length === 0 && (
        <div role="status" aria-label="Loading orders" className="skeleton h-24 w-full" />
      )}
      {status === 'error' && (
        <div role="alert" className="card space-y-3 p-6">
          <p className="text-terracotta">{error ?? 'Could not load your orders.'}</p>
          <Button variant="secondary" onClick={reload}>
            Retry
          </Button>
        </div>
      )}
      {status === 'ready' && orders.length === 0 && (
        <div className="card space-y-3 p-6">
          <p className="text-ink-soft">No completed orders yet.</p>
          <Link to="/app/menu" className="font-medium text-maroon underline">
            Browse the menu
          </Link>
        </div>
      )}

      {orders.length > 0 && (
        <ul aria-label="Orders" className="space-y-3">
          {orders.map((o) => (
            <li key={o.id} className="card flex flex-wrap items-center justify-between gap-3 pr-4">
              <Link
                to={`/app/orders/${o.id}`}
                className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3 p-4"
              >
                <div className="min-w-0">
                  <p className="font-semibold">
                    {o.tokenNumber !== null ? `Token ${o.tokenNumber}` : 'No token yet'} ·{' '}
                    {o.items.reduce((n, i) => n + i.qty, 0)} items
                  </p>
                  <p className="text-sm text-ink-soft">
                    {o.pickedUpAt
                      ? `Collected ${new Date(o.pickedUpAt).toLocaleString()}`
                      : new Date(o.createdAt).toLocaleString()}
                    {o.totalPaise !== null ? ` · ${formatPrice(o.totalPaise)}` : ''}
                  </p>
                  <ul aria-label="Items" className="mt-2 text-sm">
                    {o.items.map((item) => (
                      <li key={item.menuItemId}>
                        {item.qty} × {item.name ?? 'Menu item'}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-sm text-ink-soft">
                    {paymentSummary(o.paymentMethod, o.paymentStatus)}
                  </p>
                  <span className="mt-2 inline-block text-sm font-medium text-maroon underline">
                    View details
                  </span>
                </div>
                <Badge tone={STATUS_TONE[o.status] ?? 'neutral'}>{STATUS_LABEL[o.status]}</Badge>
              </Link>
              {canReorder(o) && (
                <Button
                  variant="secondary"
                  aria-label={`Reorder token ${o.tokenNumber ?? o.id}`}
                  onClick={() => {
                    reorder(
                      o.outletId,
                      o.items.map((i) => ({
                        menuItemId: i.menuItemId,
                        name: i.name ?? '',
                        pricePaise: i.pricePaise ?? 0,
                        qty: i.qty,
                      })),
                    );
                    navigate('/app/checkout');
                  }}
                >
                  Reorder
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {pages > 1 && (
        <div className="flex items-center justify-between">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <span className="text-sm text-ink-soft">
            Page {page} of {pages}
          </span>
          <Button variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next
          </Button>
        </div>
      )}
    </section>
  );
}
