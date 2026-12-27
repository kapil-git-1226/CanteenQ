import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { Order } from '../src/features/orders/types';
import { api } from '../src/lib/api';
import { useAuthStore } from '../src/store/auth';
import { makeAdapter, signedInAs, type Handler } from './helpers';

/** A socket whose server side the test plays. */
class FakeSocket {
  connected = false;
  handlers = new Map<string, Set<(p?: unknown) => void>>();
  emitted: { event: string; payload: unknown }[] = [];
  closed = false;
  constructor(
    public url: string,
    public opts: { auth?: { token?: string } },
  ) {}
  on(event: string, fn: (p?: unknown) => void) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(fn);
    return this;
  }
  emit(event: string, payload: unknown) {
    this.emitted.push({ event, payload });
    return this;
  }
  close() {
    this.closed = true;
  }
  /** Server -> client. */
  receive(event: string, payload?: unknown) {
    this.handlers.get(event)?.forEach((fn) => fn(payload));
  }
  connect() {
    this.connected = true;
    this.receive('connect');
  }
  drop() {
    this.connected = false;
    this.receive('disconnect');
  }
}

const sockets: FakeSocket[] = [];
vi.mock('socket.io-client', () => ({
  io: (url: string, opts: { auth?: { token?: string } }) => {
    const s = new FakeSocket(url, opts);
    sockets.push(s);
    return s;
  },
}));

const originalAdapter = api.defaults.adapter;
const ORDER_ID = 'b'.repeat(24);
const order = (over: Partial<Order> = {}): Order => ({
  id: ORDER_ID,
  status: 'PLACED',
  outletId: 'main-canteen',
  slotId: 'a'.repeat(24),
  serviceDate: '2030-06-10',
  slotStartsAt: '2030-06-10T06:30:00.000Z',
  slotEndsAt: '2030-06-10T06:45:00.000Z',
  items: [{ menuItemId: 'm1', name: 'Samosa', pricePaise: 2500, qty: 2 }],
  totalPaise: 5000,
  tokenNumber: 7,
  paymentMethod: 'PAY_AT_COUNTER',
  paymentStatus: 'PAY_AT_COUNTER',
  failureReason: null,
  pickupCode: 'ABCDEFGHJKMNPQRSTVWXYZ01',
  history: [],
  canCancel: true,
  paymentRecorded: false,
  checkInAt: null,
  readyAt: null,
  pickedUpAt: null,
  version: 1,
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

beforeEach(() => {
  sockets.length = 0;
  useAuthStore.getState().clearSession();
});
afterEach(() => {
  api.defaults.adapter = originalAdapter;
});

describe('live order tracking', () => {
  it('connects with the access token in the handshake, never in the URL, and joins the order room', async () => {
    signedInAs('student', 'tok-live');
    mount(`/app/orders/${ORDER_ID}`, (c) =>
      c.url === `/orders/${ORDER_ID}`
        ? { status: 200, data: { success: true, data: { order: order() } } }
        : { status: 404 },
    );
    await waitFor(() => expect(sockets.length).toBe(1));
    expect(sockets[0]!.opts.auth).toEqual({ token: 'tok-live' });
    expect(sockets[0]!.url).not.toContain('tok-live');
    act(() => sockets[0]!.connect());
    await waitFor(() =>
      expect(sockets[0]!.emitted).toContainEqual({
        event: 'order:join',
        payload: { orderId: ORDER_ID },
      }),
    );
  });

  it('refetches when the server says the order changed, with no manual refresh', async () => {
    signedInAs('student');
    let status: Order['status'] = 'PLACED';
    const adapter = mount(`/app/orders/${ORDER_ID}`, (c) =>
      c.url === `/orders/${ORDER_ID}`
        ? {
            status: 200,
            data: {
              success: true,
              data: { order: order({ status, version: status === 'READY' ? 4 : 1 }) },
            },
          }
        : { status: 404 },
    );
    await screen.findByRole('list', { name: 'Order progress' });
    act(() => sockets[0]!.connect());
    status = 'READY';
    act(() =>
      sockets[0]!.receive('order:status', { orderId: ORDER_ID, status: 'READY', version: 4 }),
    );
    expect(await screen.findByText('Your order is ready for pickup.')).toBeInTheDocument();
    expect(
      adapter.calls.filter((c) => c.url === `/orders/${ORDER_ID}`).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('ignores a change to a different order', async () => {
    signedInAs('student');
    const adapter = mount(`/app/orders/${ORDER_ID}`, (c) =>
      c.url === `/orders/${ORDER_ID}`
        ? { status: 200, data: { success: true, data: { order: order() } } }
        : { status: 404 },
    );
    await screen.findByRole('list', { name: 'Order progress' });
    await act(async () => sockets[0]!.connect());
    const before = adapter.calls.length;
    act(() =>
      sockets[0]!.receive('order:status', { orderId: 'c'.repeat(24), status: 'READY', version: 2 }),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(adapter.calls.length).toBe(before);
  });

  it('refreshes the order after the socket drops, without waiting for a reconnect', async () => {
    signedInAs('student');
    let status: Order['status'] = 'PLACED';
    mount(`/app/orders/${ORDER_ID}`, (c) =>
      c.url === `/orders/${ORDER_ID}`
        ? { status: 200, data: { success: true, data: { order: order({ status }) } } }
        : { status: 404 },
    );
    await screen.findByRole('list', { name: 'Order progress' });
    await act(async () => sockets[0]!.connect());
    status = 'READY';
    act(() => sockets[0]!.drop());
    expect(await screen.findByText('Your order is ready for pickup.')).toBeInTheDocument();
  });

  it('rejoins the room and refetches after a reconnect, because a new connection has no rooms', async () => {
    signedInAs('student');
    const adapter = mount(`/app/orders/${ORDER_ID}`, (c) =>
      c.url === `/orders/${ORDER_ID}`
        ? { status: 200, data: { success: true, data: { order: order() } } }
        : { status: 404 },
    );
    await screen.findByRole('list', { name: 'Order progress' });
    act(() => sockets[0]!.connect());
    const joinsBefore = sockets[0]!.emitted.filter((e) => e.event === 'order:join').length;
    const fetchesBefore = adapter.calls.length;
    act(() => sockets[0]!.drop());
    act(() => sockets[0]!.connect());
    await waitFor(() =>
      expect(sockets[0]!.emitted.filter((e) => e.event === 'order:join').length).toBeGreaterThan(
        joinsBefore,
      ),
    );
    await waitFor(() => expect(adapter.calls.length).toBeGreaterThan(fetchesBefore));
  });

  it('shows the pickup QR and lets the student say they have arrived', async () => {
    signedInAs('student');
    let arrived = false;
    const adapter = mount(`/app/orders/${ORDER_ID}`, (c) => {
      if (c.method === 'post' && c.url === `/orders/${ORDER_ID}/check-in`) {
        arrived = true;
        return {
          status: 200,
          data: {
            success: true,
            data: { order: order({ checkInAt: '2030-06-10T06:20:00.000Z', version: 2 }) },
          },
        };
      }
      return c.url === `/orders/${ORDER_ID}`
        ? {
            status: 200,
            data: {
              success: true,
              data: { order: order({ checkInAt: arrived ? '2030-06-10T06:20:00.000Z' : null }) },
            },
          }
        : { status: 404 };
    });
    expect(await screen.findByTestId('pickup-qr')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'I am here' }));
    expect(await screen.findByText(/You told the kitchen you are here/)).toBeInTheDocument();
    expect(adapter.calls.some((c) => c.url?.endsWith('/check-in'))).toBe(true);
  });

  it('does not show a QR before the order is confirmed', async () => {
    signedInAs('student');
    mount(`/app/orders/${ORDER_ID}`, (c) =>
      c.url === `/orders/${ORDER_ID}`
        ? {
            status: 200,
            data: {
              success: true,
              data: {
                order: order({ status: 'PENDING_CHECKOUT', pickupCode: null, tokenNumber: null }),
              },
            },
          }
        : { status: 404 },
    );
    await screen.findByText('Holding your pickup window and your food…');
    expect(screen.queryByTestId('pickup-qr')).not.toBeInTheDocument();
  });

  it('rebuilds the connection with a refreshed token when the old one expires', async () => {
    signedInAs('student', 'tok-old');
    const adapter = mount(`/app/orders/${ORDER_ID}`, (c) => {
      if (c.url === '/auth/refresh') {
        return {
          status: 200,
          data: {
            success: true,
            data: { accessToken: 'tok-new', expiresIn: 900, user: useAuthStore.getState().user },
          },
        };
      }
      return c.url === `/orders/${ORDER_ID}`
        ? { status: 200, data: { success: true, data: { order: order() } } }
        : { status: 404 };
    });
    await screen.findByRole('list', { name: 'Order progress' });
    act(() => sockets[0]!.connect());
    act(() => sockets[0]!.receive('auth:expired'));
    await waitFor(() => expect(sockets.length).toBe(2));
    expect(sockets[0]!.closed).toBe(true);
    expect(sockets[1]!.opts.auth).toEqual({ token: 'tok-new' });
    expect(adapter.calls.some((c) => c.url === '/auth/refresh')).toBe(true);
  });
});
