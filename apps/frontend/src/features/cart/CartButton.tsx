import { ShoppingBag } from 'lucide-react';
import { cartCount, useCartStore } from '../../store/cart';

/** Navbar cart icon with an item-count badge. Opens the cart drawer. */
export function CartButton() {
  const count = useCartStore((s) => cartCount(s.lines));
  const setDrawer = useCartStore((s) => s.setDrawer);
  return (
    <button
      type="button"
      onClick={() => setDrawer(true)}
      aria-label={count > 0 ? `Open cart, ${count} items` : 'Open cart, empty'}
      className="relative inline-flex h-11 w-11 items-center justify-center rounded-pill text-ink transition-colors hover:text-maroon"
    >
      <ShoppingBag aria-hidden size={20} />
      {count > 0 && (
        <span
          aria-hidden
          className="absolute right-0 top-0 inline-flex min-w-[18px] items-center justify-center rounded-pill bg-maroon px-1 text-[11px] font-semibold leading-[18px] text-white"
        >
          {count}
        </span>
      )}
    </button>
  );
}
