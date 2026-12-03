import { QrCode } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { Input } from '../../components/ui/Input';
import { formatPrice } from '../../features/catalog/types';
import { STATUS_LABEL } from '../../features/orders/types';
import {
  markPickedUp,
  recordCounterPayment,
  verifyPickup,
  type PickupPreview,
} from '../../features/staff/api';
import { QrScanner } from '../../features/staff/QrScanner';
import { toApiError } from '../../lib/api';
import { useAuthStore } from '../../store/auth';

type Identity = { token: number } | { code: string };

const BLOCKER_TEXT: Record<string, string> = {
  NOT_READY: 'This order is not ready yet.',
  PAYMENT_DUE: 'Payment has not been recorded. Take the payment, then hand over.',
  ALREADY_PICKED_UP: 'This order was already picked up.',
  NOT_COLLECTABLE: 'This order can no longer be collected (cancelled, failed or missed).',
};

/**
 * Verify and hand over (planning.md section 10.4). The lookup only previews; nothing changes until
 * staff press a button. The server re-checks status, payment and version when they do.
 */
export function PickupPage() {
  const user = useAuthStore((s) => s.user);
  const [adminOutlet, setAdminOutlet] = useState('');
  const outletId = user?.outletId ?? adminOutlet;
  const [token, setToken] = useState('');
  const [scanning, setScanning] = useState(false);
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [preview, setPreview] = useState<PickupPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  async function lookup(id: Identity) {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setIdentity(id);
      setPreview(await verifyPickup(outletId, id));
    } catch (err) {
      setPreview(null);
      const e = toApiError(err);
      setError(e.status === 404 ? 'No matching order for this outlet today.' : e.message);
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const n = Number(token);
    if (!Number.isInteger(n) || n < 1) {
      setError('Enter the token number shown to the customer.');
      return;
    }
    void lookup({ token: n });
  }

  async function act(fn: () => Promise<unknown>, message: string) {
    if (!identity) return;
    setBusy(true);
    setError(null);
    try {
      await fn();
      setDone(message);
      setPreview(await verifyPickup(outletId, identity));
    } catch (err) {
      const e = toApiError(err);
      setError(
        e.status === 409 ? 'This order just changed. The details below are up to date.' : e.message,
      );
      try {
        setPreview(await verifyPickup(outletId, identity));
      } catch {
        /* keep the previous preview */
      }
    } finally {
      setBusy(false);
    }
  }

  const o = preview?.order;
  return (
    <section aria-labelledby="pickup-heading" className="space-y-6">
      <div className="space-y-2">
        <h1 id="pickup-heading" className="text-4xl">
          Pickup
        </h1>
        <div className="double-rule max-w-xs" aria-hidden />
      </div>

      {!user?.outletId && (
        <Input
          label="Outlet id"
          value={adminOutlet}
          onChange={(e) => setAdminOutlet(e.target.value)}
        />
      )}

      <form onSubmit={submit} className="card flex flex-wrap items-end gap-3 p-4">
        <Input
          label="Token number"
          inputMode="numeric"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <Button type="submit" loading={busy} disabled={!outletId}>
          Find order
        </Button>
        <Button variant="secondary" onClick={() => setScanning((s) => !s)} disabled={!outletId}>
          <QrCode aria-hidden size={16} />
          {scanning ? 'Stop scanning' : 'Scan QR'}
        </Button>
      </form>

      {scanning && (
        <QrScanner
          onCode={(code) => {
            setScanning(false);
            void lookup({ code });
          }}
        />
      )}

      {error && (
        <p role="alert" className="rounded-control border border-saffron px-3 py-2 text-sm">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="rounded-control border border-olive px-3 py-2 text-sm">
          {done}
        </p>
      )}

      {o && preview && (
        <div className="card space-y-4 p-6" aria-label="Order to hand over">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-4xl font-semibold text-maroon" data-testid="token">
              {o.tokenNumber}
            </p>
            <div className="flex flex-wrap gap-2">
              <Badge>{STATUS_LABEL[o.status]}</Badge>
              <Badge tone={o.paymentRecorded ? 'success' : 'warning'}>
                {o.paymentRecorded ? 'Paid' : 'Payment due'}
              </Badge>
            </div>
          </div>
          <ul aria-label="Items" className="divide-y divide-line">
            {o.items.map((i) => (
              <li key={i.menuItemId} className="flex justify-between py-2">
                <span>
                  {i.qty} × {i.name ?? i.menuItemId}
                </span>
                {i.pricePaise !== null && <span>{formatPrice(i.pricePaise * i.qty)}</span>}
              </li>
            ))}
          </ul>
          {o.totalPaise !== null && (
            <p className="flex justify-between font-semibold">
              <span>Total</span>
              <span>{formatPrice(o.totalPaise)}</span>
            </p>
          )}
          {preview.blocker && (
            <p role="note" className="text-sm text-ink-soft">
              {BLOCKER_TEXT[preview.blocker]}
            </p>
          )}
          <div className="flex flex-wrap gap-3">
            {preview.blocker === 'PAYMENT_DUE' && (
              <Button
                variant="secondary"
                loading={busy}
                onClick={() =>
                  void act(() => recordCounterPayment(o.id, o.version), 'Payment recorded.')
                }
              >
                Record payment received
              </Button>
            )}
            <Button
              loading={busy}
              disabled={!preview.canPickUp || !identity}
              onClick={() =>
                identity &&
                void act(() => markPickedUp(o.id, o.version, identity), 'Marked as picked up.')
              }
            >
              Mark picked up
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
