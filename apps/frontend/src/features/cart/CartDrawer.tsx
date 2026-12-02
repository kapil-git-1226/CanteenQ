import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { Drawer } from '../../components/ui/Drawer';
import { MAX_QTY_PER_ITEM, cartTotal, useCartStore } from '../../store/cart';
import { formatPrice } from '../catalog/types';
import { QtyStepper } from './QtyStepper';

/**
 * The cart drawer (planning.md section 10.2): slides in from the right on desktop and as a bottom
 * sheet on mobile. Items use `layout` and `AnimatePresence`, so a removed item collapses smoothly.
 */
export function CartDrawer() {
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const open = useCartStore((s) => s.drawerOpen);
  const lines = useCartStore((s) => s.lines);
  const setDrawer = useCartStore((s) => s.setDrawer);
  const setQty = useCartStore((s) => s.setQty);
  const clear = useCartStore((s) => s.clear);

  return (
    <Drawer open={open} title="Your cart" onClose={() => setDrawer(false)}>
      {lines.length === 0 ? (
        <div className="space-y-4">
          <p className="text-ink-soft">Your cart is empty. Add something tasty from the menu.</p>
          <Button
            onClick={() => {
              setDrawer(false);
              navigate('/app/menu');
            }}
          >
            Browse the menu
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <ul aria-label="Cart items" className="divide-y divide-line">
            <AnimatePresence initial={false}>
              {lines.map((l) => (
                <motion.li
                  key={l.menuItemId}
                  layout={!reduce}
                  initial={reduce ? false : { opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
                  transition={{ duration: 0.2, ease: 'easeOut' }}
                  className="flex items-center justify-between gap-3 overflow-hidden py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate font-semibold">{l.name}</p>
                    <p className="text-sm text-ink-soft">
                      {formatPrice(l.pricePaise)} each · {formatPrice(l.pricePaise * l.qty)}
                    </p>
                  </div>
                  <QtyStepper
                    label={l.name}
                    qty={l.qty}
                    max={MAX_QTY_PER_ITEM}
                    onChange={(q) => setQty(l.menuItemId, q)}
                  />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
          <p className="flex justify-between text-lg font-semibold">
            <span>Total</span>
            <span>{formatPrice(cartTotal(lines))}</span>
          </p>
          <div className="flex flex-wrap gap-3">
            <Button
              onClick={() => {
                setDrawer(false);
                navigate('/app/checkout');
              }}
            >
              Checkout
            </Button>
            <Button variant="ghost" onClick={clear}>
              Clear cart
            </Button>
          </div>
        </div>
      )}
    </Drawer>
  );
}
