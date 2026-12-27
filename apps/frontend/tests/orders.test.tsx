import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { MenuItem, Outlet } from '../src/features/catalog/types';
import type { Order } from '../src/features/orders/types';
import type { Slot } from '../src/features/slots/types';
import { api } from '../src/lib/api';
import { useAuthStore } from '../src/store/auth';
import { cartCount, useCartStore } from '../src/store/cart';
import { envelopeError, makeAdapter, signedInAs, type Handler } from './helpers';

const originalAdapter = api.defaults.adapter;
const OUTLET: Outlet = {
  id: 'tower-mess',
  name: 'Tower Mess',
  location: 'Block A',
  timezone: 'Asia/Kolkata',
  openTime: '08:00',
  closeTime: '20:00',
  active: true,
  configVersion: 1,
};
const item = (id: string, over: Partial<MenuItem> = {}): MenuItem => ({
  id,
  outletId: 'tower-mess',
  name: `Dish ${id}`,
  description: '',
  category: 'Snacks',
  imageUrl: null,
  pricePaise: 5000,
  isVeg: true,
  isAvailable: true,
  dailyStockLimit: null,
  prepTimeMins: 5,
  version: 1,
  todayAvailable: null,
  ...over,
});
const SLOT: Slot = {
  id: 'a'.repeat(24),
  outletId: 'tower-mess',
  serviceDate: '2030-06-10',
  startTime: '12:00',
  endTime: '12:15',
  startsAt: '2030-06-10T06:30:00.000Z',
  endsAt: '2030-06-10T06:45:00.000Z',
  capacity: 10,
  held: 0,
  booked: 0,
  remaining: 10,
  status: 'open',
  crowd: 'quiet',
  bookable: true,
  unavailableReason: null,
  version: 1,
};
const ORDER_ID = 'b'.repeat(24);
const order = (over: Partial<Order> = {}): Order => ({
  id: ORDER_ID,
  status: 'PENDING_CHECKOUT',
  outletId: 'tower-mess',
  slotId: SLOT.id,
  serviceDate: '2030-06-10',
  slotStartsAt: SLOT.startsAt,
  slotEndsAt: SLOT.endsAt,
  items: [{ menuItemId: 'm1', name: 'Dish m1', pricePaise: 5000, qty: 2 }],
  totalPaise: 10000,
  tokenNumber: null,
  paymentMethod: 'PAY_AT_COUNTER',
  paymentStatus: 'PAY_AT_COUNTER',
  failureReason: null,
  pickupCode: null,
  history: [{ status: 'PENDING_CHECKOUT', at: '2030-06-10T05:00:00.000Z', note: null }],
  canCancel: false,
  paymentRecorded: false,
  checkInAt: null,
  readyAt: null,
  pickedUpAt: null,
  version: 1,
  createdAt: '2030-06-10T05:00:00.000Z',
  ...over,
});
const PLACED = order({
  status: 'PLACED',
  tokenNumber: 7,
  pickupCode: 'ABCD1234EFGH5678JKMN9PQR',
  canCancel: true,
});

function baseApi(extra: Handler): Handler {
  return (c) => {
    if (c.method === 'get' && c.url === '/outlets') {
      return {
        status: 200,
        data: { success: true, data: [OUTLET], meta: { page: 1, limit: 100, total: 1 } },
      };
    }
    if (c.method === 'get' && c.url === `/outlets/${OUTLET.id}`) {
      return { status: 200, data: { success: true, data: { outlet: OUTLET } } };
    }
    if (c.method === 'get' && c.url?.endsWith('/slots')) {
      return {
        status: 200,
        data: { success: true, data: [SLOT], meta: { serviceDate: '2030-06-10', total: 1 } },
      };
    }
    return extra(c) ?? { status: 404 };
  };
}

function mount(path: string, handler: Handler) {
  const adapter = makeAdapter(baseApi(handler));
  api.defaults.adapter = adapter;
  render(
    <MemoryRouter
      initialEntries={[path]}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <App />
    </MemoryRouter>,
  );
  return adapter;
}

const seedCart = () => {
  const s = useCartStore.getState();
  s.add(item('m1'));
  s.add(item('m1'));
};
const posts = (a: ReturnType<typeof makeAdapter>) =>
  a.calls.filter((c) => c.method === 'post' && c.url === '/orders');

beforeEach(() => {
  useAuthStore.getState().clearSession();
  useCartStore.getState().clear();
  useCartStore.getState().setDrawer(false);
  signedInAs('student');
});
afterEach(() => {
  api.defaults.adapter = originalAdapter;
});

describe('cart store', () => {
  it('caps quantities, keeps one outlet, and resets the checkout key when the cart changes', () => {
    const s = useCartStore.getState();
    for (let i = 0; i < 15; i++) s.add(item('m1'));
    expect(useCartStore.getState().lines[0]!.qty).toBe(10);
    const key = useCartStore.getState().ensureKey();
    expect(useCartStore.getState().ensureKey()).toBe(key);
    s.add(item('m2'));
    expect(useCartStore.getState().checkoutKey).toBeNull();
    s.add({ ...item('x1'), outletId: 'other' });
    expect(useCartStore.getState().lines.map((l) => l.menuItemId)).toEqual(['x1']);
    s.setQty('x1', 0);
    expect(cartCount(useCartStore.getState().lines)).toBe(0);
    expect(useCartStore.getState().outletId).toBeNull();
  });
});

describe('adding to the cart', () => {
  it('adds from a menu card, shows the badge, and disables unavailable dishes', async () => {
    mount('/app/menu', (c) =>
      c.url?.endsWith('/menu')
        ? {
            status: 200,
            data: {
              success: true,
              data: [item('m1'), item('m2', { todayAvailable: 0 })],
              meta: { page: 1, limit: 12, total: 2 },
            },
          }
        : { status: 404 },
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Add Dish m1 to cart' }));
    expect(await screen.findByRole('button', { name: 'Increase Dish m1' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Increase Dish m1' }));
    expect(screen.getByRole('button', { name: 'Open cart, 2 items' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dish m2 is not available' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Open cart, 2 items' }));
    const dialog = await screen.findByRole('dialog', { name: 'Your cart' });
    expect(within(dialog).getByText('₹100')).toBeInTheDocument();
  });
});

describe('checkout', () => {
  it('offers the recommended window and verifies it before selecting', async () => {
    seedCart();
    const adapter = mount('/app/checkout', (c) =>
      c.url === '/orders/pickup-recommendation'
        ? { status: 200, data: { success: true, data: { recommendedSlotId: SLOT.id } } }
        : { status: 404 },
    );
    expect(await screen.findByText('Earliest recommended pickup')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use recommended time' }));
    await waitFor(() => expect(useCartStore.getState().slot?.id).toBe(SLOT.id));
    expect(adapter.calls.filter((c) => c.url?.endsWith('/slots'))).toHaveLength(2);
  });

  it('keeps fixed-capacity slots selectable when the recommendation fails', async () => {
    seedCart();
    mount('/app/checkout', () => ({ status: 503 }));
    expect(await screen.findByText('Choose any available window below.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Quiet/ }));
    await waitFor(() => expect(useCartStore.getState().slot?.id).toBe(SLOT.id));
  });
  it('disables submitting while offline and does not queue the request', async () => {
    seedCart();
    useCartStore.getState().setSlot(SLOT);
    const connection = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      const adapter = mount('/app/checkout', () => ({ status: 404 }));
      const submit = screen.getByRole('button', { name: 'Place order' });
      expect(submit).toBeDisabled();
      fireEvent.click(submit);
      expect(posts(adapter)).toHaveLength(0);
      connection.mockReturnValue(true);
      fireEvent(window, new Event('online'));
      await waitFor(() => expect(submit).toBeEnabled());
      expect(posts(adapter)).toHaveLength(0);
    } finally {
      connection.mockRestore();
    }
  });
  it('places an order with an idempotency key and shows success only once the server says PLACED', async () => {
    seedCart();
    let polls = 0;
    const adapter = mount('/app/checkout', (c) => {
      if (c.method === 'post' && c.url === '/orders') {
        return {
          status: 202,
          data: {
            success: true,
            data: { orderId: ORDER_ID, status: 'PENDING_CHECKOUT', statusUrl: '' },
          },
        };
      }
      if (c.method === 'get' && c.url === `/orders/${ORDER_ID}`) {
        polls += 1;
        return {
          status: 200,
          data: { success: true, data: { order: polls < 2 ? order() : PLACED } },
        };
      }
      if (c.method === 'get' && c.url === '/orders/mine') {
        return { status: 200, data: { success: true, data: [PLACED], meta: { total: 1 } } };
      }
      return { status: 404 };
    });
    const r = await screen.findByRole('radio', { name: /12:00 PM – 12:15 PM, Quiet/ });
    expect(screen.getByRole('button', { name: 'Place order' })).toBeDisabled();
    fireEvent.click(r);
    await waitFor(() => expect(r).toHaveAttribute('aria-checked', 'true'));
    fireEvent.click(screen.getByRole('button', { name: 'Place order' }));

    expect(await screen.findByText('Confirming your order…')).toBeInTheDocument();
    expect(screen.queryByTestId('token')).not.toBeInTheDocument();
    expect(await screen.findByTestId('token', {}, { timeout: 5000 })).toHaveTextContent('7');

    const [call] = posts(adapter);
    expect(call!.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(call!.data as string)).toEqual({
      outletId: 'tower-mess',
      slotId: SLOT.id,
      items: [{ menuItemId: 'm1', qty: 2 }],
      paymentMethod: 'PAY_AT_COUNTER',
    });
    expect(useCartStore.getState().lines).toHaveLength(0);
    fireEvent.click(screen.getByRole('link', { name: 'View order' }));
    expect(await screen.findByTestId('pickup-code')).toHaveTextContent(PLACED.pickupCode!);
    fireEvent.click(screen.getByRole('link', { name: 'Back to profile' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: /^Profile$/ })).toBeVisible());
  }, 15_000);

  it('sends the chosen payment method, and shows the payment step for an online order', async () => {
    seedCart();
    const online = order({ paymentMethod: 'ONLINE', paymentStatus: 'PENDING' });
    const adapter = mount('/app/checkout', (c) => {
      if (c.method === 'post' && c.url === '/orders') {
        return {
          status: 202,
          data: {
            success: true,
            data: { orderId: ORDER_ID, status: 'PENDING_CHECKOUT', statusUrl: '' },
          },
        };
      }
      if (c.method === 'get' && c.url === `/orders/${ORDER_ID}`) {
        return { status: 200, data: { success: true, data: { order: online } } };
      }
      if (c.method === 'get' && c.url === `/payments/orders/${ORDER_ID}`) {
        return {
          status: 200,
          data: {
            success: true,
            data: {
              orderId: ORDER_ID,
              attemptNo: 1,
              state: 'CREATED',
              provider: 'razorpay',
              keyId: 'rzp_test_abc',
              providerOrderId: 'order_X',
              amountPaise: 10000,
              currency: 'INR',
              failureReason: null,
              canRetry: false,
              refundState: 'NONE',
            },
          },
        };
      }
      return { status: 404 };
    });
    const r = await screen.findByRole('radio', { name: /12:00 PM – 12:15 PM, Quiet/ });
    fireEvent.click(r);
    await waitFor(() => expect(r).toHaveAttribute('aria-checked', 'true'));
    fireEvent.click(screen.getByRole('radio', { name: /pay online now/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Place order' }));

    expect(
      await screen.findByRole('button', { name: /pay ₹100/i }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(JSON.parse(posts(adapter)[0]!.data as string)).toMatchObject({
      paymentMethod: 'ONLINE',
    });
    // Held, not placed: no token and no success screen.
    expect(screen.queryByTestId('token')).not.toBeInTheDocument();
  }, 15_000);

  it('retries a failed submit with the same idempotency key', async () => {
    seedCart();
    let n = 0;
    const adapter = mount('/app/checkout', (c) => {
      if (c.method === 'post' && c.url === '/orders') {
        n += 1;
        return n === 1
          ? envelopeError(
              503,
              'SERVICE_UNAVAILABLE',
              'Cannot check the pickup window right now, try again',
            )
          : {
              status: 202,
              data: {
                success: true,
                data: { orderId: ORDER_ID, status: 'PENDING_CHECKOUT', statusUrl: '' },
              },
            };
      }
      if (c.method === 'get' && c.url === `/orders/${ORDER_ID}`) {
        return { status: 200, data: { success: true, data: { order: order() } } };
      }
      return { status: 404 };
    });
    fireEvent.click(await screen.findByRole('radio', { name: /12:00 PM/ }));
    const place = await screen.findByRole('button', { name: 'Place order' });
    await waitFor(() => expect(place).toBeEnabled());
    fireEvent.click(place);
    expect(await screen.findByRole('alert')).toHaveTextContent(/try again/i);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await screen.findByText('Confirming your order…');
    const [first, second] = posts(adapter);
    expect(second!.headers.get('Idempotency-Key')).toBe(first!.headers.get('Idempotency-Key'));
  });

  it('explains a failed order, keeps the cart, and starts a new attempt', async () => {
    seedCart();
    useCartStore.getState().setPending(ORDER_ID);
    mount('/app/checkout', (c) =>
      c.url === `/orders/${ORDER_ID}`
        ? {
            status: 200,
            data: {
              success: true,
              data: { order: order({ status: 'FAILED', failureReason: 'SLOT_FULL' }) },
            },
          }
        : { status: 404 },
    );
    expect(await screen.findByText(/filled up/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back to my cart' }));
    expect(
      await screen.findByRole('heading', { name: '1. Review your order' }),
    ).toBeInTheDocument();
    expect(useCartStore.getState().lines).toHaveLength(1);
    expect(useCartStore.getState().pendingOrderId).toBeNull();
  });

  it('shows an empty state with a link to the menu when the cart is empty', async () => {
    mount('/app/checkout', () => ({ status: 404 }));
    expect(await screen.findByText('Your cart is empty.')).toBeInTheDocument();
  });

  it('opens the cancelled order when resuming checkout after cancellation', async () => {
    useCartStore.getState().setPending(ORDER_ID);
    mount('/app/checkout', (c) =>
      c.url === `/orders/${ORDER_ID}`
        ? {
            status: 200,
            data: {
              success: true,
              data: { order: order({ status: 'CANCELLED', tokenNumber: 7 }) },
            },
          }
        : { status: 404 },
    );
    expect(await screen.findByRole('heading', { name: 'Cancelled' })).toBeInTheDocument();
    expect(screen.queryByText('Order placed')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'View order' }));
    expect(await screen.findByText('This order was cancelled.')).toBeInTheDocument();
    expect(screen.queryByTestId('payment-summary')).not.toBeInTheDocument();
  });
});

describe('orders', () => {
  it('lets a student resume tracking a recent active order from the homepage', async () => {
    mount('/app', (c) => {
      if (c.url === '/orders/mine') {
        return { status: 200, data: { success: true, data: [PLACED], meta: { total: 1 } } };
      }
      if (c.url === `/orders/${ORDER_ID}`) {
        return {
          status: 200,
          data: { success: true, data: { order: { ...PLACED, status: 'READY' } } },
        };
      }
      return { status: 404 };
    });
    expect(
      await screen.findByRole('heading', { name: 'Your order · Token 7' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Your order is ready for pickup.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'View order' }));
    expect(await screen.findByTestId('pickup-code')).toBeInTheDocument();
  });

  it('shows collected items and payment details beneath the profile', async () => {
    const completed = {
      ...PLACED,
      status: 'PICKED_UP',
      paymentStatus: 'PAID_AT_COUNTER',
      pickedUpAt: SLOT.startsAt,
    };
    const adapter = mount('/app/profile', (c) =>
      c.url === '/orders/mine'
        ? {
            status: 200,
            data: { success: true, data: [completed], meta: { total: 1 } },
          }
        : { status: 404 },
    );
    expect(await screen.findByText('2 × Dish m1')).toBeInTheDocument();
    expect(screen.getByText('Paid at the counter')).toBeInTheDocument();
    expect(screen.getByText(/Collected .*₹100/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View details/ })).toHaveAttribute(
      'href',
      `/app/orders/${ORDER_ID}`,
    );
    expect(adapter.calls.find((c) => c.url === '/orders/mine')?.params).toMatchObject({
      status: 'PICKED_UP',
    });
  });

  it('reorders a priced order into the cart and opens checkout', async () => {
    mount('/app/profile', (c) =>
      c.url === '/orders/mine'
        ? {
            status: 200,
            data: {
              success: true,
              data: [{ ...PLACED, status: 'PICKED_UP' }],
              meta: { page: 1, limit: 10, total: 1 },
            },
          }
        : { status: 404 },
    );
    fireEvent.click(await screen.findByRole('button', { name: /Reorder token 7/ }));
    expect(
      await screen.findByRole('heading', { name: '1. Review your order' }),
    ).toBeInTheDocument();
    expect(useCartStore.getState().lines).toMatchObject([
      { menuItemId: 'm1', name: 'Dish m1', pricePaise: 5000, qty: 2 },
    ]);
  });

  it('does not offer reorder for an order that was never priced', async () => {
    const unpriced = order({
      status: 'PICKED_UP',
      items: [{ menuItemId: 'm1', name: null, pricePaise: null, qty: 1 }],
    });
    mount('/app/profile', (c) =>
      c.url === '/orders/mine'
        ? {
            status: 200,
            data: { success: true, data: [unpriced], meta: { page: 1, limit: 10, total: 1 } },
          }
        : { status: 404 },
    );
    await screen.findByRole('list', { name: 'Orders' });
    expect(screen.queryByRole('button', { name: /Reorder/ })).not.toBeInTheDocument();
  });

  it('tracks a pending order with the stepper and an estimated ready time', async () => {
    mount(`/app/orders/${ORDER_ID}`, (c) =>
      c.url === `/orders/${ORDER_ID}`
        ? { status: 200, data: { success: true, data: { order: order() } } }
        : { status: 404 },
    );
    const steps = await screen.findByRole('list', { name: 'Order progress' });
    const current = within(steps).getByText('Confirming').closest('li');
    expect(current).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('Holding your pickup window and your food…')).toBeInTheDocument();
    expect(screen.getByTestId('ready-estimate')).toHaveTextContent(/Estimated ready by/);
  });

  it('shows the stepper on the kitchen state of a placed order', async () => {
    const status = 'PREPARING';
    mount(`/app/orders/${ORDER_ID}`, (c) =>
      c.url === `/orders/${ORDER_ID}`
        ? {
            status: 200,
            data: { success: true, data: { order: { ...PLACED, status, canCancel: false } } },
          }
        : { status: 404 },
    );
    const steps = await screen.findByRole('list', { name: 'Order progress' });
    expect(within(steps).getByText('Preparing').closest('li')).toHaveAttribute(
      'aria-current',
      'step',
    );
  });

  it('shows no stepper for a cancelled order, only its status text', async () => {
    mount(`/app/orders/${ORDER_ID}`, (c) =>
      c.url === `/orders/${ORDER_ID}`
        ? {
            status: 200,
            data: { success: true, data: { order: order({ status: 'CANCELLED' }) } },
          }
        : { status: 404 },
    );
    expect(await screen.findByText('This order was cancelled.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Order progress' })).not.toBeInTheDocument();
  });

  it('shows the pickup code and cancels after confirmation', async () => {
    let cancelled = false;
    const adapter = mount(`/app/orders/${ORDER_ID}`, (c) => {
      if (c.method === 'post' && c.url === `/orders/${ORDER_ID}/cancel`) {
        cancelled = true;
        return {
          status: 202,
          data: {
            success: true,
            data: { order: order({ status: 'CANCEL_PENDING', tokenNumber: 7 }) },
          },
        };
      }
      if (c.url === `/orders/${ORDER_ID}`) {
        const o = cancelled ? order({ status: 'CANCELLED', tokenNumber: 7 }) : PLACED;
        return { status: 200, data: { success: true, data: { order: o } } };
      }
      return { status: 404 };
    });
    expect(await screen.findByTestId('pickup-code')).toHaveTextContent('ABCD1234EFGH5678JKMN9PQR');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel order' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, cancel order' }));
    await waitFor(() => expect(adapter.calls.some((c) => c.url?.endsWith('/cancel'))).toBe(true));
    // The page resumes polling after the cancel request and settles on the final status.
    expect(await screen.findByText('Cancelled', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.queryByTestId('pickup-code')).not.toBeInTheDocument();
  }, 15_000);

  it('shows counter payment instructions and lets a student retry a failed check-in', async () => {
    let attempts = 0;
    mount(`/app/orders/${ORDER_ID}`, (c) => {
      if (c.method === 'post' && c.url === `/orders/${ORDER_ID}/check-in`) {
        attempts += 1;
        return attempts === 1
          ? envelopeError(503, 'UNAVAILABLE', 'Please try again.')
          : {
              status: 200,
              data: {
                success: true,
                data: { order: { ...PLACED, checkInAt: SLOT.startsAt } },
              },
            };
      }
      return c.url === `/orders/${ORDER_ID}`
        ? { status: 200, data: { success: true, data: { order: PLACED } } }
        : { status: 404 };
    });
    expect(await screen.findByTestId('payment-summary')).toHaveTextContent(
      'Pay at the counter when you collect',
    );
    fireEvent.click(screen.getByRole('button', { name: 'I am here' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Please try again.');
    fireEvent.click(screen.getByRole('button', { name: 'I am here' }));
    expect(await screen.findByText(/You told the kitchen you are here/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
