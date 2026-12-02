import { ShoppingBag } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { MAX_QTY_PER_ITEM, useCartStore } from '../../store/cart';
import { isOrderable, type MenuItem } from '../catalog/types';
import { QtyStepper } from './QtyStepper';

/** Add button that becomes a quantity stepper once the dish is in the cart. */
export function AddToCart({ item }: { item: MenuItem }) {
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

  if (qty === 0) {
    return (
      <Button onClick={() => add(item)} aria-label={`Add ${item.name} to cart`}>
        <ShoppingBag aria-hidden size={16} />
        Add
      </Button>
    );
  }
  return (
    <QtyStepper label={item.name} qty={qty} max={max} onChange={(next) => setQty(item.id, next)} />
  );
}
