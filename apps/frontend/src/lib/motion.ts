import type { Transition, Variants } from 'framer-motion';

/** Reusable Framer Motion variants (planning.md section 10.2). Durations stay within 150-400ms. */
export const easeOut: Transition = { duration: 0.25, ease: 'easeOut' };

export const spring: Transition = { type: 'spring', stiffness: 380, damping: 30 };

/** Route changes: fade + 12px upward slide, 250ms ease-out. */
export const pageVariants: Variants = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0, transition: easeOut },
  exit: { opacity: 0, y: -12, transition: { duration: 0.2, ease: 'easeOut' } },
};

/** Reduced motion keeps the opacity change but removes transforms. */
export const reducedPageVariants: Variants = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.15 } },
  exit: { opacity: 0, transition: { duration: 0.1 } },
};

/** Staggered children (0.08s) for lists, grids and the landing hero. */
export const staggerContainer: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.08 } },
};

export const fadeUp: Variants = {
  hidden: { opacity: 0, y: 16 },
  show: { opacity: 1, y: 0, transition: easeOut },
};

export const reducedFade: Variants = {
  hidden: { opacity: 0 },
  show: { opacity: 1, transition: { duration: 0.15 } },
};

export const modalVariants: Variants = {
  hidden: { opacity: 0, scale: 0.96 },
  show: { opacity: 1, scale: 1, transition: easeOut },
  exit: { opacity: 0, scale: 0.96, transition: { duration: 0.15 } },
};

export const toastVariants: Variants = {
  hidden: { opacity: 0, x: 40 },
  show: { opacity: 1, x: 0, transition: spring },
  exit: { opacity: 0, x: 40, transition: { duration: 0.15 } },
};
