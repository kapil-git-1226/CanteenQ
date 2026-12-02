import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, type BadgeTone } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { formatPrice } from '../../features/catalog/types';
import { useMyOrders } from '../../features/orders/hooks';
import { STATUS_LABEL, type OrderStatus } from '../../features/orders/types';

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

export function OrdersPage() {
  const [page, setPage] = useState(1);
  const { status, orders, total, error, reload } = useMyOrders(page, PAGE_SIZE);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <section aria-labelledby="orders-heading" className="space-y-6">
      <div className="space-y-2">
        <h1 id="orders-heading" className="text-4xl">
          My orders
        </h1>
        <div className="double-rule max-w-xs" aria-hidden />
      </div>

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
          <p className="text-ink-soft">You have not placed any orders yet.</p>
          <Link to="/app/menu" className="font-medium text-maroon underline">
            Browse the menu
          </Link>
        </div>
      )}

      {orders.length > 0 && (
        <ul aria-label="Orders" className="space-y-3">
          {orders.map((o) => (
            <li key={o.id} className="card">
              <Link
                to={`/app/orders/${o.id}`}
                className="flex flex-wrap items-center justify-between gap-3 p-4"
              >
                <div>
                  <p className="font-semibold">
                    {o.tokenNumber !== null ? `Token ${o.tokenNumber}` : 'No token yet'} ·{' '}
                    {o.items.reduce((n, i) => n + i.qty, 0)} items
                  </p>
                  <p className="text-sm text-ink-soft">
                    {new Date(o.createdAt).toLocaleString()}
                    {o.totalPaise !== null ? ` · ${formatPrice(o.totalPaise)}` : ''}
                  </p>
                </div>
                <Badge tone={STATUS_TONE[o.status] ?? 'neutral'}>{STATUS_LABEL[o.status]}</Badge>
              </Link>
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
