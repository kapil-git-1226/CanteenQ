import { motion, useReducedMotion } from 'framer-motion';
import type { ReactNode } from 'react';
import { pageVariants, reducedPageVariants } from '../../lib/motion';

/** Fade + 12px upward slide on route change; opacity-only under prefers-reduced-motion. */
export function PageTransition({ children }: { children: ReactNode }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      data-testid="page-transition"
      variants={reduce ? reducedPageVariants : pageVariants}
      initial="initial"
      animate="animate"
      exit="exit"
    >
      {children}
    </motion.div>
  );
}
