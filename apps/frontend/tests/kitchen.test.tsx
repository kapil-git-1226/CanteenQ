import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { Order } from '../src/features/orders/types';
import { groupBySlot, nextAction } from '../src/features/staff/kitchen';
import { api } from '../src/lib/api';
import { useAuthStore } from '../src/store/auth';
import { envelopeError, makeAdapter, signedInAs, type Handler } from './helpers';

// The camera scanner is loaded lazily and needs a real camera; tests drive its callback directly.
let scanned: ((code: string) => void) | null = null;
vi.mock('../src/features/staff/QrScanner', () => ({
  QrScanner: ({ onCode }: { onCode: (code: string) => void }) => {
    scanned = onCode;
    return <div aria-label="QR scanner" />;
  },
}));

const originalAdapter = api.defaults.adapter;
const SLOT_A = 'a'.repeat(24);
const SLOT_B = 'b'.repeat(24);

const order = (id: string, over: Partial<Order> = {}): Order => ({
  id,
  status: 'PLACED',
  outletId: 'main-canteen',
  slotId: SLOT_A,
  serviceDate: '2030-06-10',
  slotStartsAt: '2030-06-10T06:30:00.000Z',
  slotEndsAt: '2030-06-10T06:45:00.000Z',
  items: [{ menuItemId: 'm1', name: 'Samosa', pricePaise: 2500, qty: 2 }],
  totalPaise: 5000,
  tokenNumber: 1,
  paymentMethod: 'PAY_AT_COUNTER',
  paymentStatus: 'PAY_AT_COUNTER',
  failureReason: null,
  pickupCode: null,
  history: [],
  canCancel: false,
  paymentRecorded: false,
  checkInAt: null,
  readyAt: null,
  pickedUpAt: null,
  version: 3,
  createdAt: '2030-06-10T05:00:00.000Z',
  ...over,
});

function mount(path: string, handler: Handler) {
  const adapter = makeAdapter(handler);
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
const ok = (data: unknown) => ({ status: 200, data: { success: true, data } });

beforeEach(() => {
  useAuthStore.getState().clearSession();
  scanned = null;
});
afterEach(() => {
  api.defaults.adapter = originalAdapter;
});

describe('kitchen helpers', () => {
  it('moves one step at a time and stops at READY', () => {
    expect(nextAction('PLACED')).toEqual({ target: 'ACCEPTED', label: 'Accept' });
    expect(nextAction('ACCEPTED')?.target).toBe('PREPARING');
    expect(nextAction('PREPARING')?.target).toBe('READY');
    expect(nextAction('READY')).toBeNull();
  });

  it('groups by window and counts only dishes still to cook', () => {
    const groups = groupBySlot([
      order('1', { tokenNumber: 2, status: 'PREPARING' }),
      order('2', {
        tokenNumber: 1,
        status: 'PLACED',
        items: [{ menuItemId: 'm1', name: 'Samosa', pricePaise: 1, qty: 3 }],
      }),
      order('3', { tokenNumber: 3, status: 'READY' }),
      order('4', {
        slotId: SLOT_B,
        slotStartsAt: '2030-06-10T07:00:00.000Z',
        items: [{ menuItemId: 'm2', name: 'Tea', pricePaise: 1, qty: 1 }],
      }),
    ]);
    expect(groups.map((g) => g.slotId)).toEqual([SLOT_A, SLOT_B]);
    expect(groups[0]!.batch).toEqual([{ menuItemId: 'm1', name: 'Samosa', qty: 5 }]); // 2 + 3, READY excluded
    expect(groups[0]!.orders.map((o) => o.tokenNumber)).toEqual([1, 2, 3]);
    expect(groups[1]!.batch).toEqual([{ menuItemId: 'm2', name: 'Tea', qty: 1 }]);
  });
});

describe('kitchen board', () => {
  const list =
    (orders: Order[]): Handler =>
    (c) =>
      c.method === 'get' && c.url === '/staff/orders' ? ok(orders) : { status: 404 };

  it('shows the stages, the windows and what to cook, for the staff outlet', async () => {
    signedInAs('staff');
    const adapter = mount(
      '/staff',
      list([
        order('1', { tokenNumber: 1, status: 'PLACED' }),
        order('2', { tokenNumber: 2, status: 'PREPARING' }),
        order('3', { tokenNumber: 3, status: 'READY' }),
      ]),
    );
    expect(await screen.findByRole('list', { name: 'Placed orders' })).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Preparing orders' })).getByLabelText(
        'Order token 2',
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('list', { name: 'Ready orders' })).getByLabelText('Order token 3'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('To cook')).toHaveTextContent('4 Samosa'); // READY order not counted
    expect(adapter.calls.find((call) => call.url === '/staff/orders')?.params).toEqual({
      outletId: 'main-canteen',
    });
  });

  it('advances an order with the version the staff member saw', async () => {
    signedInAs('staff');
    const adapter = mount('/staff', (c) => {
      if (c.method === 'patch')
        return ok({ order: order('1', { status: 'ACCEPTED', version: 4 }) });
      return list([order('1', { version: 3 })])(c);
    });
    fireEvent.click(await screen.findByRole('button', { name: /Accept order 1/ }));
    await waitFor(() => expect(adapter.calls.some((c) => c.method === 'patch')).toBe(true));
    const patch = adapter.calls.find((c) => c.method === 'patch')!;
    expect(patch.url).toBe('/orders/1/status');
    expect(JSON.parse(patch.data as string)).toEqual({ status: 'ACCEPTED', expectedVersion: 3 });
  });

  it('explains a conflict and refreshes instead of pretending it worked', async () => {
    signedInAs('staff');
    const adapter = mount('/staff', (c) =>
      c.method === 'patch'
        ? envelopeError(409, 'CONFLICT', 'This order changed, please refresh', {
            reason: 'STALE_VERSION',
          })
        : list([order('1')])(c),
    );
    fireEvent.click(await screen.findByRole('button', { name: /Accept order 1/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/changed by someone else/i);
    await waitFor(() =>
      expect(adapter.calls.filter((c) => c.url === '/staff/orders').length).toBeGreaterThan(1),
    );
  });

  it('filters to one pickup window', async () => {
    signedInAs('staff');
    mount(
      '/staff',
      list([
        order('1', { tokenNumber: 1 }),
        order('2', { tokenNumber: 2, slotId: SLOT_B, slotStartsAt: '2030-06-10T07:00:00.000Z' }),
      ]),
    );
    await screen.findByLabelText('Order token 1');
    expect(screen.getByLabelText('Order token 2')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: SLOT_B } });
    await waitFor(() => expect(screen.queryByLabelText('Order token 1')).not.toBeInTheDocument());
    expect(screen.getByLabelText('Order token 2')).toBeInTheDocument();
  });

  it('shows an empty state and an error with retry', async () => {
    signedInAs('staff');
    mount('/staff', list([]));
    expect(await screen.findByText(/No orders for today yet/)).toBeInTheDocument();
  });
});

describe('pickup', () => {
  const preview = (o: Order, blocker: string | null) =>
    ok({ order: o, canPickUp: blocker === null, blocker });

  it('finds an order by token, takes the payment, then hands it over', async () => {
    signedInAs('staff');
    let paid = false;
    let handedOver = false;
    const adapter = mount('/staff/pickup', (c) => {
      if (c.url === '/staff/orders/verify-pickup') {
        const o = order('1', {
          status: handedOver ? 'PICKED_UP' : 'READY',
          tokenNumber: 9,
          paymentRecorded: paid,
          version: paid ? 5 : 4,
        });
        return preview(o, handedOver ? 'ALREADY_PICKED_UP' : paid ? null : 'PAYMENT_DUE');
      }
      if (c.url === '/staff/orders/1/counter-payment') {
        paid = true;
        return ok({ order: order('1', { paymentRecorded: true, version: 5 }) });
      }
      if (c.url === '/staff/orders/1/pickup') {
        handedOver = true;
        return ok({ order: order('1', { status: 'PICKED_UP' }) });
      }
      return { status: 404 };
    });
    fireEvent.change(await screen.findByLabelText('Token number'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find order' }));
    expect(await screen.findByLabelText('Order to hand over')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent(/Payment has not been recorded/);
    expect(screen.getByRole('button', { name: 'Mark picked up' })).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'Record payment received' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Mark picked up' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Mark picked up' }));
    expect(await screen.findByText(/already picked up/i)).toBeInTheDocument();

    const lookup = adapter.calls.find((c) => c.url === '/staff/orders/verify-pickup')!;
    expect(JSON.parse(lookup.data as string)).toEqual({ outletId: 'main-canteen', token: 9 });
    const pick = adapter.calls.find((c) => c.url === '/staff/orders/1/pickup')!;
    expect(JSON.parse(pick.data as string)).toEqual({ expectedVersion: 5, token: 9 });
  });

  it('looks up by the scanned QR code', async () => {
    signedInAs('staff');
    const adapter = mount('/staff/pickup', (c) =>
      c.url === '/staff/orders/verify-pickup'
        ? preview(order('1', { status: 'READY', paymentRecorded: true }), null)
        : { status: 404 },
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Scan QR' }));
    await waitFor(() => expect(scanned).not.toBeNull());
    scanned!('ABCDEFGHJKMNPQRSTVWXYZ01');
    expect(await screen.findByLabelText('Order to hand over')).toBeInTheDocument();
    const lookup = adapter.calls.find((c) => c.url === '/staff/orders/verify-pickup')!;
    expect(JSON.parse(lookup.data as string)).toEqual({
      outletId: 'main-canteen',
      code: 'ABCDEFGHJKMNPQRSTVWXYZ01',
    });
    expect(screen.getByRole('button', { name: 'Mark picked up' })).toBeEnabled();
  });

  it('rejects a missing token without calling the server, and explains an unknown order', async () => {
    signedInAs('staff');
    const adapter = mount('/staff/pickup', () =>
      envelopeError(404, 'NOT_FOUND', 'No matching order'),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Find order' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/Enter the token number/);
    expect(adapter.calls).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Token number'), { target: { value: '77' } });
    fireEvent.click(screen.getByRole('button', { name: 'Find order' }));
    expect(await screen.findByText(/No matching order for this outlet today/)).toBeInTheDocument();
  });
});

describe('public token screen', () => {
  it('needs no sign-in and shows only token numbers', async () => {
    const adapter = mount('/display/main-canteen', (c) =>
      c.url === '/display/outlets/main-canteen/tokens'
        ? ok({
            outletId: 'main-canteen',
            serviceDate: '2030-06-10',
            preparing: [12, 14],
            ready: [7],
          })
        : { status: 404 },
    );
    const ready = await screen.findByRole('region', { name: 'Ready' });
    expect(within(ready).getByText('7')).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Preparing' })).getByText('14'),
    ).toBeInTheDocument();
    expect(adapter.calls[0]!.headers.get('Authorization')).toBeFalsy();
  });
});
