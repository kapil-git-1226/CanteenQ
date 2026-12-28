import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Bell, BellOff, Wifi, WifiOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { spring } from '../../lib/motion';
import { toApiError } from '../../lib/api';
import '../../styles/kitchen.css';
import { formatWindow } from '../slots/types';
import type { Order } from '../orders/types';
import { useRealtime } from '../realtime/RealtimeProvider';
import { setOrderStatus } from './api';
import { useKitchenBoard } from './hooks';
import { COLUMNS, groupBySlot, isUrgent, nextAction } from './kitchen';

const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** Play a short alert on the audio context unlocked by the sound toggle. */
function beep(ctx: AudioContext) {
  if (ctx.state !== 'running') return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.frequency.value = 880;
  gain.gain.value = 0.08;
  osc.start();
  osc.stop(ctx.currentTime + 0.18);
  osc.onended = () => {
    osc.disconnect();
    gain.disconnect();
  };
}

function OrderCard({
  order,
  urgent,
  flash,
  busy,
  onAdvance,
}: {
  order: Order;
  urgent: boolean;
  flash: boolean;
  busy: boolean;
  onAdvance: (o: Order) => void;
}) {
  const reduce = useReducedMotion();
  const action = nextAction(order.status);
  return (
    <motion.li
      layout={!reduce}
      layoutId={reduce ? undefined : `order-${order.id}`}
      initial={reduce ? false : { opacity: 0, scale: 0.95 }}
      animate={{
        opacity: 1,
        scale: 1,
        ...(flash && !reduce ? { backgroundColor: ['#fff3c4', '#ffffff'] } : {}),
      }}
      exit={{ opacity: 0 }}
      transition={reduce ? { duration: 0.1 } : spring}
      data-urgent={urgent ? 'true' : undefined}
      className={`rounded-card border bg-paper p-3 ${
        urgent ? 'animate-pulse-border border-saffron' : 'border-line'
      }`}
      aria-label={`Order token ${order.tokenNumber ?? 'unassigned'}`}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-3xl font-semibold text-maroon" data-testid="token">
          {order.tokenNumber ?? '–'}
        </p>
        <div className="flex flex-wrap justify-end gap-1">
          <Badge tone={order.paymentRecorded ? 'success' : 'warning'}>
            {order.paymentRecorded ? 'Paid' : 'Pay at counter'}
          </Badge>
          {order.checkInAt && <Badge tone="success">Arrived {clock(order.checkInAt)}</Badge>}
        </div>
      </div>
      <ul className="mt-2 space-y-0.5 text-sm">
        {order.items.map((i) => (
          <li key={i.menuItemId}>
            {i.qty} × {i.name ?? i.menuItemId}
          </li>
        ))}
      </ul>
      {action && (
        <Button
          className="mt-3 w-full"
          loading={busy}
          onClick={() => onAdvance(order)}
          aria-label={`${action.label} order ${order.tokenNumber ?? ''}`}
        >
          {action.label}
        </Button>
      )}
      {order.status === 'READY' && (
        <p className="mt-3 text-sm text-ink-soft">Waiting for pickup. Use Pickup to hand over.</p>
      )}
    </motion.li>
  );
}

/**
 * The live kitchen board (planning.md section 10.4): columns for each stage, grouped by pickup
 * window with the batch quantities still to cook, large touch targets, a visual and optional sound
 * alert for a new order, and a gentle pulse on windows that start soon.
 */
export function KitchenBoard({ outletId }: { outletId: string }) {
  const board = useKitchenBoard(outletId);
  const realtime = useRealtime();
  const reduce = useReducedMotion();
  const [slotFilter, setSlotFilter] = useState<string>('all');
  const [sound, setSound] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  useEffect(
    () => () => {
      void audio.current?.close().catch(() => undefined);
      audio.current = null;
    },
    [],
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [flashId, setFlashId] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const lastAlert = useRef(0);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const n = board.newest;
    if (!n || n.at === lastAlert.current) return;
    lastAlert.current = n.at;
    const order = board.orders.find((o) => o.id === n.orderId);
    setFlashId(n.orderId);
    setAnnounce(`New order, token ${order?.tokenNumber ?? ''}`);
    if (sound && audio.current) beep(audio.current);
    const t = setTimeout(() => setFlashId(null), 2_500);
    return () => clearTimeout(t);
  }, [board.newest, board.orders, sound]);

  const groups = useMemo(() => {
    const all = groupBySlot(board.orders);
    return slotFilter === 'all' ? all : all.filter((g) => g.slotId === slotFilter);
  }, [board.orders, slotFilter]);
  const allSlots = useMemo(() => groupBySlot(board.orders), [board.orders]);

  async function advance(order: Order) {
    const action = nextAction(order.status);
    if (!action) return;
    setBusyId(order.id);
    setMessage(null);
    try {
      await setOrderStatus(order.id, action.target, order.version);
    } catch (err) {
      const e = toApiError(err);
      setMessage(
        e.status === 409
          ? 'That order was just changed by someone else. The board has been refreshed.'
          : e.message,
      );
    } finally {
      setBusyId(null);
      board.reload();
    }
  }

  const live = realtime?.status === 'connected';
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className="inline-flex items-center gap-1 text-sm text-ink-soft"
          role="status"
          aria-label={live ? 'Live updates on' : 'Live updates off, refreshing every few seconds'}
        >
          {live ? <Wifi aria-hidden size={16} /> : <WifiOff aria-hidden size={16} />}
          {live ? 'Live' : 'Refreshing'}
        </span>
        <label className="text-sm">
          <span className="sr-only">Pickup window</span>
          <select
            value={slotFilter}
            onChange={(e) => setSlotFilter(e.target.value)}
            className="min-h-[44px] rounded-control border border-line bg-paper px-3"
          >
            <option value="all">All windows</option>
            {allSlots.map((g) => (
              <option key={g.slotId} value={g.slotId}>
                {clock(g.startsAt)}
              </option>
            ))}
          </select>
        </label>
        <Button
          variant="secondary"
          aria-pressed={sound}
          onClick={async () => {
            if (sound) {
              setSound(false);
              return;
            }
            try {
              const context = (audio.current ??= new AudioContext());
              await context.resume();
              if (audio.current !== context) return;
              beep(context);
              setSound(true);
            } catch {
              setMessage('Sound could not be enabled in this browser.');
            }
          }}
        >
          {sound ? <Bell aria-hidden size={16} /> : <BellOff aria-hidden size={16} />}
          Sound {sound ? 'on' : 'off'}
        </Button>
      </div>

      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
      {message && (
        <p role="alert" className="rounded-control border border-saffron px-3 py-2 text-sm">
          {message}
        </p>
      )}
      {board.status === 'error' && (
        <div role="alert" className="card space-y-3 p-6">
          <p className="text-terracotta">{board.error ?? 'Could not load the orders.'}</p>
          <Button variant="secondary" onClick={board.reload}>
            Retry
          </Button>
        </div>
      )}
      {board.status === 'loading' && (
        <div role="status" aria-label="Loading orders" className="skeleton h-40 w-full" />
      )}
      {board.status === 'ready' && groups.length === 0 && (
        <div className="card p-6">
          <p className="text-ink-soft">
            No orders for today yet. New orders appear here by themselves.
          </p>
        </div>
      )}

      {groups.map((g) => (
        <section
          key={g.slotId}
          aria-label={`Window ${formatWindow(toTimes(g.startsAt, g.endsAt))}`}
          className="space-y-3"
        >
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <h2 className="text-2xl">
              {clock(g.startsAt)} – {clock(g.endsAt)}
            </h2>
            {g.batch.length > 0 && (
              <p className="text-sm text-ink-soft" aria-label="To cook">
                To cook:{' '}
                {g.batch.map((b, i) => (
                  <span key={b.menuItemId}>
                    {i > 0 && ', '}
                    <strong className="text-ink">{b.qty}</strong> {b.name}
                  </span>
                ))}
              </p>
            )}
          </div>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            {COLUMNS.map((col) => {
              const cards = g.orders.filter((o) => o.status === col.status);
              return (
                <div key={col.status} className="rounded-card bg-line/30 p-3">
                  <h3 className="mb-2 flex items-center justify-between text-lg">
                    {col.label} <Badge>{cards.length}</Badge>
                  </h3>
                  <ul aria-label={`${col.label} orders`} className="space-y-3">
                    <AnimatePresence initial={false}>
                      {cards.map((o) => (
                        <OrderCard
                          key={o.id}
                          order={o}
                          urgent={!reduce && col.status !== 'READY' && isUrgent(g.startsAt, now)}
                          flash={flashId === o.id}
                          busy={busyId === o.id}
                          onAdvance={(x) => void advance(x)}
                        />
                      ))}
                    </AnimatePresence>
                  </ul>
                </div>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

/** `formatWindow` wants HH:MM strings; derive them from the ISO instants in local time. */
function toTimes(startsAt: string, endsAt: string) {
  const hhmm = (iso: string) =>
    new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return { startTime: hhmm(startsAt), endTime: hhmm(endsAt) };
}
