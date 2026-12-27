import { motion, useReducedMotion } from 'framer-motion';
import { useEffect, useState } from 'react';
import { Badge, type BadgeTone } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { fadeUp, reducedFade, staggerContainer } from '../../lib/motion';
import { recommendPickup, type CheckoutBody } from '../orders/api';
import { useSlots } from './hooks';
import {
  CROWD_LABEL,
  addDays,
  formatWindow,
  occupancyPercent,
  type CrowdLevel,
  type Slot,
} from './types';

const CROWD_TONE: Record<CrowdLevel, BadgeTone> = {
  quiet: 'success',
  busy: 'warning',
  crowded: 'danger',
  full: 'neutral',
};

const BAR_COLOR: Record<CrowdLevel, string> = {
  quiet: 'bg-olive',
  busy: 'bg-saffron',
  crowded: 'bg-terracotta',
  full: 'bg-ink-soft',
};

export interface SlotPickerProps {
  outletId: string;
  value: Slot | null;
  onChange: (slot: Slot | null) => void;
  cartItems?: Readonly<CheckoutBody['items']> | undefined;
}

function isBookable(slot: Slot, now: number): boolean {
  return (
    slot.bookable &&
    Date.parse(slot.startsAt) > now &&
    (!slot.bookingClosesAt || Date.parse(slot.bookingClosesAt) > now)
  );
}

/**
 * Show only bookable windows. The local clock removes expired choices between server refreshes.
 * Re-check with the server before selecting a window.
 */
export function SlotPicker({ outletId, value, onChange, cartItems }: SlotPickerProps) {
  const reduce = useReducedMotion();
  const [date, setDate] = useState<string | undefined>(undefined);
  const [today, setToday] = useState<string | null>(null);
  const slots = useSlots(outletId, date, 30_000);
  const [checking, setChecking] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const updateClock = () => setNow(Date.now());
    const timer = window.setInterval(updateClock, 1_000);
    window.addEventListener('focus', updateClock);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', updateClock);
    };
  }, []);

  // A response for the default date follows the outlet's calendar, including after midnight.
  if (date === undefined && slots.requestedDate === undefined && slots.serviceDate !== today) {
    setToday(slots.serviceDate);
  }
  const tomorrow = today ? addDays(today, 1) : null;
  const viewingTomorrow = date !== undefined && date === tomorrow;
  const waitingForDay = slots.requestedDate !== date;
  const available = waitingForDay ? [] : slots.slots.filter((slot) => isBookable(slot, now));
  const serviceDate = waitingForDay ? null : slots.serviceDate;
  const [recommendation, setRecommendation] = useState<{
    outletId: string;
    serviceDate: string;
    items: typeof cartItems;
    slotId: string | null;
  } | null>(null);

  useEffect(() => {
    if (
      !serviceDate ||
      !cartItems?.length ||
      !slots.slots.some((slot) => isBookable(slot, Date.now()))
    )
      return;
    const controller = new AbortController();
    const items = cartItems.map(({ menuItemId, qty }) => ({ menuItemId, qty }));
    void recommendPickup(outletId, serviceDate, items, controller.signal)
      .catch(() => null)
      .then((slotId) => {
        if (!controller.signal.aborted)
          setRecommendation({ outletId, serviceDate, items: cartItems, slotId });
      });
    return () => controller.abort();
  }, [cartItems, outletId, serviceDate, slots.slots]);

  const currentRecommendation =
    recommendation?.items === cartItems &&
    recommendation?.outletId === outletId &&
    recommendation.serviceDate === serviceDate
      ? recommendation
      : null;
  const recommended = available.find((slot) => slot.id === currentRecommendation?.slotId);

  useEffect(() => {
    if (!value) return;
    const current =
      slots.status === 'ready' && slots.serviceDate === value.serviceDate
        ? slots.slots.find((slot) => slot.id === value.id)
        : undefined;
    if (isBookable(current ?? value, now)) return;
    onChange(null);
    setNotice(`${formatWindow(value)} is no longer available. Please pick another window.`);
  }, [now, onChange, slots.serviceDate, slots.slots, slots.status, value]);

  function pickDay(next: 'today' | 'tomorrow') {
    setNotice(null);
    onChange(null);
    setDate(next === 'today' ? undefined : (tomorrow ?? undefined));
  }

  async function choose(slot: Slot) {
    if (checking || !isBookable(slot, Date.now())) return;
    setChecking(slot.id);
    setNotice(null);
    try {
      const fresh = (await slots.reload()).find((s) => s.id === slot.id);
      if (fresh && isBookable(fresh, Date.now())) {
        onChange(fresh);
      } else {
        onChange(null);
        setNotice(`${formatWindow(slot)} is no longer available. Please pick another window.`);
      }
    } catch {
      setNotice('Could not check availability. Please try again.');
    } finally {
      setChecking(null);
    }
  }

  const dayButton = (active: boolean) =>
    `inline-flex min-h-[44px] items-center rounded-pill border px-4 text-sm font-medium transition-colors ${
      active
        ? 'border-maroon bg-maroon text-white'
        : 'border-line bg-paper text-ink hover:border-maroon'
    }`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Day">
        <button
          type="button"
          aria-pressed={!viewingTomorrow}
          disabled={checking !== null}
          onClick={() => pickDay('today')}
          className={dayButton(!viewingTomorrow)}
        >
          Today
        </button>
        <button
          type="button"
          aria-pressed={viewingTomorrow}
          disabled={!tomorrow || checking !== null}
          onClick={() => pickDay('tomorrow')}
          className={`${dayButton(viewingTomorrow)} disabled:opacity-50`}
        >
          Tomorrow
        </button>
      </div>

      {notice && (
        <p
          role="alert"
          className="rounded-control border border-saffron px-3 py-2 text-sm text-ink"
        >
          {notice}
        </p>
      )}

      {available.length > 0 && recommended && (
        <div className="card flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <p className="font-semibold">Earliest recommended pickup</p>
            <p className="text-sm text-ink-soft">
              {formatWindow(recommended)} · Based on kitchen workload
            </p>
          </div>
          <Button
            variant="secondary"
            disabled={checking !== null || value?.id === recommended.id}
            onClick={() => void choose(recommended)}
          >
            {value?.id === recommended.id ? 'Selected' : 'Use recommended time'}
          </Button>
        </div>
      )}
      {available.length > 0 && currentRecommendation && !recommended && (
        <p className="text-sm text-ink-soft">Choose any available window below.</p>
      )}

      {slots.status === 'error' && available.length === 0 && (
        <div role="alert" className="card space-y-3 p-6">
          <p className="text-terracotta">{slots.error ?? 'Could not load pickup windows.'}</p>
          <Button variant="secondary" onClick={() => void slots.reload().catch(() => undefined)}>
            Retry
          </Button>
        </div>
      )}

      {(slots.status === 'loading' || waitingForDay) &&
        slots.status !== 'error' &&
        available.length === 0 && (
          <ul
            role="status"
            aria-label="Loading pickup windows"
            className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
          >
            {Array.from({ length: 8 }, (_, i) => (
              <li key={i} className="skeleton h-24" aria-hidden />
            ))}
          </ul>
        )}

      {slots.status === 'ready' && !waitingForDay && available.length === 0 && (
        <div className="card p-6">
          <p className="text-ink-soft">
            {viewingTomorrow
              ? 'No bookable pickup windows tomorrow.'
              : 'No bookable pickup windows left today. Check tomorrow for more times.'}
          </p>
        </div>
      )}

      {available.length > 0 && (
        <motion.div
          role="radiogroup"
          aria-label="Pickup window"
          variants={reduce ? undefined : staggerContainer}
          initial={reduce ? false : 'hidden'}
          animate="show"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
        >
          {available.map((slot) => {
            const selected = value?.id === slot.id;
            const pct = occupancyPercent(slot);
            return (
              <motion.button
                key={slot.id}
                type="button"
                role="radio"
                aria-checked={selected}
                disabled={checking !== null}
                aria-label={`${formatWindow(slot)}, ${CROWD_LABEL[slot.crowd]}`}
                variants={reduce ? reducedFade : fadeUp}
                transition={{ duration: 0.3 }}
                whileTap={reduce ? undefined : { scale: 0.98 }}
                onClick={() => void choose(slot)}
                className="relative min-h-[44px] rounded-card border border-line bg-paper p-3 text-left transition-colors hover:border-maroon"
              >
                {selected && (
                  <motion.span
                    layoutId="slot-ring"
                    aria-hidden
                    className="pointer-events-none absolute inset-0 rounded-card border-2 border-maroon"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                  />
                )}
                <span className="block text-sm font-semibold">{formatWindow(slot)}</span>
                <span className="mt-2 flex items-center justify-between gap-2">
                  <Badge tone={slot.id === recommended?.id ? 'success' : CROWD_TONE[slot.crowd]}>
                    {slot.id === recommended?.id ? 'Recommended' : CROWD_LABEL[slot.crowd]}
                  </Badge>
                  <span className="text-xs text-ink-soft">
                    {checking === slot.id ? 'Checking…' : `${slot.remaining} left`}
                  </span>
                </span>
                <span className="mt-2 block h-1.5 overflow-hidden rounded-pill bg-line" aria-hidden>
                  <motion.span
                    className={`block h-full rounded-pill ${BAR_COLOR[slot.crowd]}`}
                    initial={reduce ? false : { width: 0 }}
                    animate={{ width: `${pct}%` }}
                    transition={{ duration: 0.4, ease: 'easeOut' }}
                  />
                </span>
              </motion.button>
            );
          })}
        </motion.div>
      )}
    </div>
  );
}
