import { MapPin } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { useOutlets } from '../../features/catalog/hooks';
import { listStudentOutlets } from '../../features/catalog/api';
import { SlotPicker } from '../../features/slots/SlotPicker';
import { CROWD_LABEL, formatWindow, type Slot } from '../../features/slots/types';
import { useCartStore } from '../../store/cart';
import { OutletSelect } from '../../features/catalog/OutletSelect';

/** Browse pickup windows and their crowd levels. A window is held at checkout. */
export function SlotsPage() {
  const outlets = useOutlets(listStudentOutlets);
  const [params, setParams] = useSearchParams();
  const cartOutletId = useCartStore((s) => s.outletId);
  const cartSlot = useCartStore((s) => s.slot);
  const setCartSlot = useCartStore((s) => s.setSlot);
  const outlet =
    outlets.outlets.find((o) => o.id === (params.get('canteen') ?? cartOutletId)) ??
    outlets.outlets[0];
  const hasCart = !!outlet && outlet.id === cartOutletId;
  const [preview, setPreview] = useState<Slot | null>(null);
  const selected = hasCart ? cartSlot : preview?.outletId === outlet?.id ? preview : null;

  return (
    <section aria-labelledby="slots-heading" className="space-y-6">
      <div className="space-y-2">
        <h1 id="slots-heading" className="text-4xl">
          Pickup times
        </h1>
        <div className="double-rule max-w-xs" aria-hidden />
        {outlet && (
          <p className="flex items-center gap-2 text-sm text-ink-soft">
            <MapPin aria-hidden size={16} />
            {outlet.name}, {outlet.location}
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
          <div className="card flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="max-w-xl text-sm text-ink-soft">
              {hasCart
                ? 'Choose a window for the food in your cart. We’ll save your choice for checkout.'
                : 'Check availability before you order. Add food to your cart to save a pickup time.'}
            </p>
            <Link
              to={hasCart ? '/app/checkout' : `/app/menu?canteen=${encodeURIComponent(outlet.id)}`}
              className="inline-flex min-h-[44px] items-center rounded-control bg-maroon px-4 text-sm font-medium text-white"
            >
              {hasCart ? 'Go to checkout' : 'Browse menu'}
            </Link>
          </div>
          <SlotPicker
            key={outlet.id}
            outletId={outlet.id}
            value={selected}
            onChange={hasCart ? setCartSlot : setPreview}
          />
          <div className="card p-4" aria-live="polite">
            {selected ? (
              <p>
                <span className="font-semibold">Selected: {formatWindow(selected)}</span>{' '}
                <span className="text-ink-soft">
                  ({CROWD_LABEL[selected.crowd]}, {selected.remaining} places left). Your place is
                  held when you check out.
                </span>
              </p>
            ) : (
              <p className="text-ink-soft">No window selected yet.</p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
