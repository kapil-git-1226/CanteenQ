import { motion, useAnimationControls, useReducedMotion } from 'framer-motion';
import { ShoppingBag } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { spring } from '../../lib/motion';
import { cartCount, useCartStore } from '../../store/cart';

/**
 * Navbar cart icon with an item-count badge (planning.md section 10.2): the icon bounces when an
 * item is added and the badge pops with a spring.
 */
export function CartButton() {
  const count = useCartStore((s) => cartCount(s.lines));
  const setDrawer = useCartStore((s) => s.setDrawer);
  const reduce = useReducedMotion();
  const controls = useAnimationControls();
  const previous = useRef(count);

  useEffect(() => {
    if (count > previous.current && !reduce) {
      void controls.start({ y: [0, -8, 0, -3, 0], transition: { duration: 0.4 } });
    }
    previous.current = count;
  }, [count, reduce, controls]);

  return (
    <button
      type="button"
      onClick={() => setDrawer(true)}
      aria-label={count > 0 ? `Open cart, ${count} items` : 'Open cart, empty'}
      className="relative inline-flex h-11 w-11 items-center justify-center rounded-pill text-ink transition-colors hover:text-maroon"
    >
      <motion.span animate={controls} className="inline-flex">
        <ShoppingBag aria-hidden size={20} />
      </motion.span>
      {count > 0 && (
        <motion.span
          key={count}
          aria-hidden
          initial={reduce ? false : { scale: 0.4 }}
          animate={{ scale: 1 }}
          transition={spring}
          className="absolute right-0 top-0 inline-flex min-w-[18px] items-center justify-center rounded-pill bg-maroon px-1 text-[11px] font-semibold leading-[18px] text-white"
        >
          {count}
        </motion.span>
      )}
    </button>
  );
}
