import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { MenuItem } from '../features/catalog/types';
import type { Slot } from '../features/slots/types';

export const CART_STORAGE_KEY = 'canteenq-cart';
export const MAX_QTY_PER_ITEM = 10;
export const MAX_DISTINCT_ITEMS = 20;

export interface CartLine {
  menuItemId: string;
  name: string;
  pricePaise: number;
  /** Unknown for lines restored from an earlier order. */
  isVeg?: boolean;
  qty: number;
}

interface CartState {
  outletId: string | null;
  lines: CartLine[];
  slot: Slot | null;
  /** Identifies the current checkout attempt; kept across retries, reset when the cart changes. */
  checkoutKey: string | null;
  /** The order being confirmed, so a page refresh resumes polling instead of re-submitting. */
  pendingOrderId: string | null;
  drawerOpen: boolean;
  add: (item: MenuItem) => void;
  setQty: (menuItemId: string, qty: number) => void;
  clear: () => void;
  /** Replace the cart with the items of an earlier order (prices are re-checked at checkout). */
  reorder: (
    outletId: string,
    items: { menuItemId: string; name: string; pricePaise: number; qty: number }[],
  ) => void;
  setSlot: (slot: Slot | null) => void;
  /** The key for the next submit: created once, then reused until the attempt changes. */
  ensureKey: () => string;
  setPending: (orderId: string | null) => void;
  /** The order was placed: empty the cart but keep showing that order until the user moves on. */
  completeCheckout: () => void;
  /** Start a fresh attempt (new key) after a failure, keeping the cart. */
  newAttempt: () => void;
  setDrawer: (open: boolean) => void;
}

const newKey = () => crypto.randomUUID();

export const useCartStore = create<CartState>()(
  persist(
    (set, get) => ({
      outletId: null,
      lines: [],
      slot: null,
      checkoutKey: null,
      pendingOrderId: null,
      drawerOpen: false,
      add: (item) => {
        const s = get();
        // A cart belongs to one outlet; adding from another starts a new cart.
        const lines = s.outletId === item.outletId ? s.lines : [];
        const existing = lines.find((l) => l.menuItemId === item.id);
        if (!existing && lines.length >= MAX_DISTINCT_ITEMS) return;
        const next = existing
          ? lines.map((l) =>
              l.menuItemId === item.id ? { ...l, qty: Math.min(MAX_QTY_PER_ITEM, l.qty + 1) } : l,
            )
          : [
              ...lines,
              {
                menuItemId: item.id,
                name: item.name,
                pricePaise: item.pricePaise,
                isVeg: item.isVeg,
                qty: 1,
              },
            ];
        set({
          outletId: item.outletId,
          lines: next,
          slot: s.outletId === item.outletId ? s.slot : null,
          checkoutKey: null,
        });
      },
      setQty: (menuItemId, qty) => {
        const lines = get()
          .lines.map((l) =>
            l.menuItemId === menuItemId ? { ...l, qty: Math.min(MAX_QTY_PER_ITEM, qty) } : l,
          )
          .filter((l) => l.qty > 0);
        set({
          lines,
          checkoutKey: null,
          ...(lines.length === 0 ? { outletId: null, slot: null } : {}),
        });
      },
      clear: () =>
        set({ outletId: null, lines: [], slot: null, checkoutKey: null, pendingOrderId: null }),
      reorder: (outletId, items) =>
        set({
          outletId,
          lines: items.slice(0, MAX_DISTINCT_ITEMS).map((i) => ({
            menuItemId: i.menuItemId,
            name: i.name,
            pricePaise: i.pricePaise,
            qty: Math.min(MAX_QTY_PER_ITEM, i.qty),
          })),
          slot: null,
          checkoutKey: null,
          pendingOrderId: null,
        }),
      setSlot: (slot) => {
        if (get().slot?.id === slot?.id) return;
        set({ slot, checkoutKey: null });
      },
      ensureKey: () => {
        const existing = get().checkoutKey;
        if (existing) return existing;
        const key = newKey();
        set({ checkoutKey: key });
        return key;
      },
      setPending: (pendingOrderId) => set({ pendingOrderId }),
      completeCheckout: () => set({ outletId: null, lines: [], slot: null, checkoutKey: null }),
      newAttempt: () => set({ checkoutKey: null, pendingOrderId: null }),
      setDrawer: (drawerOpen) => set({ drawerOpen }),
    }),
    {
      name: CART_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(() => localStorage),
      partialize: (s) => ({
        outletId: s.outletId,
        lines: s.lines,
        slot: s.slot,
        checkoutKey: s.checkoutKey,
        pendingOrderId: s.pendingOrderId,
      }),
    },
  ),
);

export const cartCount = (lines: CartLine[]): number => lines.reduce((n, l) => n + l.qty, 0);
export const cartTotal = (lines: CartLine[]): number =>
  lines.reduce((n, l) => n + l.qty * l.pricePaise, 0);
