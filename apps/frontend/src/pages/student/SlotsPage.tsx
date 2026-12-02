import { MapPin } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { useOutlets } from '../../features/catalog/hooks';
import { SlotPicker } from '../../features/slots/SlotPicker';
import { CROWD_LABEL, formatWindow, type Slot } from '../../features/slots/types';

/** Browse pickup windows and their crowd levels. Holding a window happens at checkout (Phase 4). */
export function SlotsPage() {
  const outlets = useOutlets();
  const outlet = outlets.outlets.find((o) => o.active) ?? null;
  const [selected, setSelected] = useState<Slot | null>(null);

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
          <p className="text-ink-soft">
            Pick when you want to collect your food. Quieter windows are usually faster.
          </p>
          <SlotPicker outletId={outlet.id} value={selected} onChange={setSelected} />
          <div className="card p-4" aria-live="polite">
            {selected ? (
              <p>
                <span className="font-semibold">Selected: {formatWindow(selected)}</span>{' '}
                <span className="text-ink-soft">
                  ({CROWD_LABEL[selected.crowd]}, {selected.remaining} places left). Your place is
                  held when you check out, which arrives in the next phase.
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
