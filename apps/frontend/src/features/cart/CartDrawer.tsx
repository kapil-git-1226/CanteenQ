import { useNavigate } from 'react-router-dom';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { MAX_QTY_PER_ITEM, cartTotal, useCartStore } from '../../store/cart';
import { formatPrice } from '../catalog/types';
import { QtyStepper } from './QtyStepper';

/** The cart as a sheet: a bottom sheet on phones, a centred panel on larger screens. */
export function CartDrawer() {
  const navigate = useNavigate();
  const open = useCartStore((s) => s.drawerOpen);
  const lines = useCartStore((s) => s.lines);
  const setDrawer = useCartStore((s) => s.setDrawer);
  const setQty = useCartStore((s) => s.setQty);
  const clear = useCartStore((s) => s.clear);

  return (
    <Modal open={open} title="Your cart" onClose={() => setDrawer(false)}>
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
            {lines.map((l) => (
              <li key={l.menuItemId} className="flex items-center justify-between gap-3 py-3">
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
              </li>
            ))}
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
    </Modal>
  );
}
