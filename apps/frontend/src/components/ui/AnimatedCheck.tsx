import { animate, motion, useMotionValue, useReducedMotion } from 'framer-motion';
import { useEffect } from 'react';

/**
 * SVG checkmark whose circle and tick are drawn with `pathLength` (planning.md section 10.2).
 * The lengths are motion values driven by `animate`, which keeps the SVG types simple.
 */
export function AnimatedCheck({
  size = 72,
  drawCircle = true,
}: {
  size?: number;
  drawCircle?: boolean;
}) {
  const reduce = useReducedMotion();
  const circleLen = useMotionValue(reduce || !drawCircle ? 1 : 0);
  const tickLen = useMotionValue(reduce ? 1 : 0);

  useEffect(() => {
    if (reduce) return;
    const controls = [
      ...(drawCircle ? [animate(circleLen, 1, { duration: 0.45, ease: 'easeOut' })] : []),
      animate(tickLen, 1, { duration: 0.35, delay: drawCircle ? 0.4 : 0, ease: 'easeOut' }),
    ];
    return () => controls.forEach((c) => c.stop());
  }, [reduce, drawCircle, circleLen, tickLen]);

  return (
    <svg viewBox="0 0 52 52" width={size} height={size} aria-hidden className="text-olive">
      {drawCircle && (
        <motion.circle
          cx="26"
          cy="26"
          r="24"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          style={{ pathLength: circleLen }}
        />
      )}
      <motion.path
        d="M15 27l8 8 14-16"
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ pathLength: tickLen }}
      />
    </svg>
  );
}
