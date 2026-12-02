import { motion, useReducedMotion } from 'framer-motion';
import { useState } from 'react';
import { Badge, type BadgeTone } from '../../components/ui/Badge';
import { Button } from '../../components/ui/Button';
import { fadeUp, reducedFade, staggerContainer } from '../../lib/motion';
import { useSlots } from './hooks';
import {
  CROWD_LABEL,
  UNAVAILABLE_LABEL,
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
}

/**
 * Pickup window chooser. Unavailable windows (full, closed, inside the cutoff) are shown but cannot
 * be chosen. A choice is re-checked against the server first, so a window that filled up while the
 * student was looking is refused instead of silently selected.
 */
export function SlotPicker({ outletId, value, onChange }: SlotPickerProps) {
  const reduce = useReducedMotion();
  const [date, setDate] = useState<string | undefined>(undefined);
  const [today, setToday] = useState<string | null>(null);
  const slots = useSlots(outletId, date, 30_000);
  const [checking, setChecking] = useState<string | null>(null);
  const [shaking, setShaking] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The first response tells us what "today" is in the outlet's timezone.
  if (today === null && date === undefined && slots.serviceDate) setToday(slots.serviceDate);
  const tomorrow = today ? addDays(today, 1) : null;
  const viewingTomorrow = date !== undefined && date === tomorrow;

  function pickDay(next: 'today' | 'tomorrow') {
    setNotice(null);
    onChange(null);
    setDate(next === 'today' ? undefined : (tomorrow ?? undefined));
  }

  async function choose(slot: Slot) {
    if (!slot.bookable) {
      setShaking(slot.id);
      return;
    }
    setChecking(slot.id);
    setNotice(null);
    try {
      const fresh = (await slots.reload()).find((s) => s.id === slot.id);
      if (fresh?.bookable) {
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
          onClick={() => pickDay('today')}
          className={dayButton(!viewingTomorrow)}
        >
          Today
        </button>
        <button
          type="button"
          aria-pressed={viewingTomorrow}
          disabled={!tomorrow}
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

      {slots.status === 'error' && slots.slots.length === 0 && (
        <div role="alert" className="card space-y-3 p-6">
          <p className="text-terracotta">{slots.error ?? 'Could not load pickup windows.'}</p>
          <Button variant="secondary" onClick={() => void slots.reload().catch(() => undefined)}>
            Retry
          </Button>
        </div>
      )}

      {slots.status === 'loading' && slots.slots.length === 0 && (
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

      {slots.status === 'ready' && slots.slots.length === 0 && (
        <div className="card p-6">
          <p className="text-ink-soft">
            No pickup windows are available for this day yet. Please check back later.
          </p>
        </div>
      )}

      {slots.slots.length > 0 && (
        <motion.div
          role="radiogroup"
          aria-label="Pickup window"
          variants={reduce ? undefined : staggerContainer}
          initial={reduce ? false : 'hidden'}
          animate="show"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
        >
          {slots.slots.map((slot) => {
            const selected = value?.id === slot.id;
            const pct = occupancyPercent(slot);
            return (
              <motion.button
                key={slot.id}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-disabled={!slot.bookable || undefined}
                aria-label={`${formatWindow(slot)}, ${
                  slot.bookable
                    ? CROWD_LABEL[slot.crowd]
                    : UNAVAILABLE_LABEL[slot.unavailableReason ?? 'FULL']
                }`}
                variants={reduce ? reducedFade : fadeUp}
                animate={shaking === slot.id && !reduce ? { x: [0, -6, 6, -4, 4, 0] } : undefined}
                transition={{ duration: 0.3 }}
                onAnimationComplete={() => shaking === slot.id && setShaking(null)}
                whileTap={reduce || !slot.bookable ? undefined : { scale: 0.98 }}
                onClick={() => void choose(slot)}
                data-unavailable={slot.bookable ? undefined : 'true'}
                className={`relative min-h-[44px] rounded-card border bg-paper p-3 text-left transition-colors ${
                  slot.bookable
                    ? 'border-line hover:border-maroon'
                    : 'cursor-not-allowed border-line opacity-60'
                }`}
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
                  <Badge tone={slot.bookable ? CROWD_TONE[slot.crowd] : 'neutral'}>
                    {slot.bookable
                      ? CROWD_LABEL[slot.crowd]
                      : UNAVAILABLE_LABEL[slot.unavailableReason ?? 'FULL']}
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
