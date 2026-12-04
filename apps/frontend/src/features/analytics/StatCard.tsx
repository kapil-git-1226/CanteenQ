import { animate, motion, useMotionValue, useReducedMotion, useTransform } from 'framer-motion';
import { useEffect } from 'react';
import { fadeUp, reducedFade } from '../../lib/motion';

interface Props {
  label: string;
  /** The real number, or null when there is nothing to report (shown as "No data", never as 0). */
  value: number | null;
  format?: (n: number) => string;
  hint?: string;
}

/**
 * A headline number with a short count-up. The final value is always in the page text for screen
 * readers and tests; the animated figure is decoration. With reduced motion it simply appears.
 */
export function StatCard({ label, value, format = (n) => String(n), hint }: Props) {
  const reduce = useReducedMotion();
  const mv = useMotionValue(0);
  const shown = useTransform(mv, (v) => format(Math.round(v)));

  useEffect(() => {
    if (value === null) return;
    if (reduce) {
      mv.set(value);
      return;
    }
    const controls = animate(mv, value, { duration: 0.8, ease: 'easeOut' });
    return () => controls.stop();
  }, [value, reduce, mv]);

  return (
    <motion.div
      className="card space-y-1 p-4"
      variants={reduce ? reducedFade : fadeUp}
      initial="hidden"
      animate="show"
    >
      <p className="text-sm text-ink-soft">{label}</p>
      {value === null ? (
        <p className="text-2xl font-semibold text-ink-soft">No data</p>
      ) : (
        <>
          <p className="text-3xl font-semibold text-maroon" aria-hidden>
            <motion.span>{shown}</motion.span>
          </p>
          <p className="sr-only" data-testid={`stat-${label}`}>
            {format(value)}
          </p>
        </>
      )}
      {hint && <p className="text-xs text-ink-soft">{hint}</p>}
    </motion.div>
  );
}
