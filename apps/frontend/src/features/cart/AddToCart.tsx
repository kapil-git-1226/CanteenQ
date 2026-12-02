import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ShoppingBag } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { spring } from '../../lib/motion';
import { MAX_QTY_PER_ITEM, useCartStore } from '../../store/cart';
import { isOrderable, type MenuItem } from '../catalog/types';
import { QtyStepper } from './QtyStepper';

/**
 * Add button that morphs into a quantity stepper with a spring once the dish is in the cart
 * (planning.md section 10.2).
 */
export function AddToCart({ item }: { item: MenuItem }) {
  const reduce = useReducedMotion();
  const qty = useCartStore((s) => s.lines.find((l) => l.menuItemId === item.id)?.qty ?? 0);
  const add = useCartStore((s) => s.add);
  const setQty = useCartStore((s) => s.setQty);

  if (!isOrderable(item)) {
    return (
      <Button variant="secondary" disabled aria-label={`${item.name} is not available`}>
        Not available
      </Button>
    );
  }
  // Never let someone add more than the day's remaining stock.
  const max = Math.min(MAX_QTY_PER_ITEM, item.todayAvailable ?? MAX_QTY_PER_ITEM);
  const inCart = qty > 0;
  const enter = reduce ? false : { opacity: 0, scale: 0.7 };

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={inCart ? 'stepper' : 'add'}
        initial={enter}
        animate={{ opacity: 1, scale: 1 }}
        exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.7 }}
        transition={reduce ? { duration: 0.1 } : spring}
        className="inline-flex origin-left"
      >
        {inCart ? (
          <QtyStepper
            label={item.name}
            qty={qty}
            max={max}
            onChange={(next) => setQty(item.id, next)}
          />
        ) : (
          <Button onClick={() => add(item)} aria-label={`Add ${item.name} to cart`}>
            <ShoppingBag aria-hidden size={16} />
            Add
          </Button>
        )}
      </motion.div>
    </AnimatePresence>
  );
}
