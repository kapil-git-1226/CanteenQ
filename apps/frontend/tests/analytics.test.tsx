import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import type {
  NoShows,
  Overview,
  PeakHours,
  ProjectionStatus,
  TopItems,
  WaitTimes,
} from '../src/features/analytics/types';
import { api } from '../src/lib/api';
import { envelopeError, makeAdapter, signedInAs, type Handler } from './helpers';

const originalAdapter = api.defaults.adapter;

beforeAll(() => {
  // Recharts measures its container; jsdom has no layout engine and no ResizeObserver.
  class RO {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= RO;
  // Framer Motion's whileInView uses it; the stub never reports "in view", so charts stay at
  // their start state, which is fine: these tests read the page text, not its opacity.
  class IO {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver ??= IO;
});
afterEach(() => {
  api.defaults.adapter = originalAdapter;
});

const meta = (over: Record<string, unknown> = {}) => ({
  outletId: null,
  from: '2030-05-14',
  to: '2030-06-12',
  timezone: 'Asia/Kolkata',
  data: 'all' as const,
  containsDemoData: false,
  generatedAt: '2030-06-12T06:00:00.000Z',
  ...over,
});
const overview = (over: Partial<Overview> = {}): Overview => ({
  meta: meta(),
  totals: { orders: 120, active: 3, pickedUp: 100, noShow: 10, cancelled: 4, failed: 2 },
  revenue: {
    onlineCapturedPaise: 500000,
    onlineRefundedPaise: 50000,
    counterRecordedPaise: 300000,
    netPaise: 750000,
    basis: 'Online payments captured minus refunds, plus counter payments recorded at pickup.',
  },
  noShowRate: 0.091,
  utilization: { bookedSlots: 80, capacity: 200, ratio: 0.4, slots: 20, note: '' },
  timing: {
    collected: 100,
    lead: { avgMinutes: 55, samples: 100 },
    prep: { avgMinutes: 9, samples: 100 },
    wait: { avgMinutes: 4.5, samples: 40 },
  },
  daily: [{ date: '2030-06-11', orders: 12, revenuePaise: 50000 }],
  ...over,
});
const peak: PeakHours = {
  meta: meta(),
  cells: [{ weekday: 1, hour: 13, orders: 20, avgPerDay: 5 }],
  weekdayDays: { '1': 4 },
  busiest: [{ weekday: 1, hour: 13, orders: 20, avgPerDay: 5 }],
  basis: 'Orders per local weekday and hour.',
};
const items: TopItems = {
  meta: meta(),
  items: [{ menuItemId: 'm1', name: 'Samosa', units: 40, revenuePaise: 80000 }],
};
const wait = (over: Partial<WaitTimes['wait']> = {}): WaitTimes => ({
  meta: meta(),
  collected: 100,
  lead: { avgMinutes: 55, samples: 100 },
  prep: { avgMinutes: 9, samples: 100 },
  wait: {
    avgMinutes: 4.5,
    samples: 40,
    coverage: 0.4,
    note: 'Measured only for orders whose student recorded an arrival.',
    ...over,
  },
  daily: [
    {
      date: '2030-06-11',
      collected: 10,
      wait: { avgMinutes: 4, samples: 4 },
      lead: { avgMinutes: 50, samples: 10 },
      prep: { avgMinutes: 9, samples: 10 },
    },
  ],
});
const noShows: NoShows = {
  meta: meta(),
  totals: { noShow: 10, pickedUp: 100, rate: 0.091, wasteUnits: 14, wasteValuePaise: 70000 },
  daily: [{ date: '2030-06-11', noShow: 1, pickedUp: 9, rate: 0.1 }],
  wasteNote:
    'Units and value of prepared orders that were never collected. A proxy, not measured waste.',
};
const status = (over: Partial<ProjectionStatus> = {}): ProjectionStatus => ({
  lastUpdatedAt: new Date(Date.now() - 20_000).toISOString(),
  lastEventAt: new Date(Date.now() - 21_000).toISOString(),
  lastProcessingDelayMs: 1200,
  eventsApplied: 500,
  staleIgnored: 3,
  orders: { real: 40, demo: 0 },
  containsDemoData: false,
  ...over,
});

interface Served {
  overview?: Overview;
  wait?: WaitTimes;
  status?: ProjectionStatus;
  fail?: boolean;
}
function server(s: Served = {}): Handler {
  return (c) => {
    const url = c.url ?? '';
    if (url === '/outlets') {
      return {
        status: 200,
        data: {
          success: true,
          data: [
            {
              id: 'main-canteen',
              name: 'Main Canteen',
              location: 'A',
              timezone: 'Asia/Kolkata',
              openTime: '08:00',
              closeTime: '20:00',
              active: true,
              configVersion: 1,
            },
          ],
          meta: { page: 1, limit: 100, total: 1 },
        },
      };
    }
    if (!url.startsWith('/admin/analytics/')) return { status: 404 };
    if (s.fail) return envelopeError(503, 'UNAVAILABLE', 'Analytics is unavailable');
    const data: Record<string, unknown> = {
      overview: s.overview ?? overview(),
      'peak-hours': peak,
      'top-items': items,
      'wait-times': s.wait ?? wait(),
      'no-shows': noShows,
      status: s.status ?? status(),
    };
    return { status: 200, data: { success: true, data: data[url.split('/').pop()!] } };
  };
}

function mount(handler: Handler) {
  const adapter = makeAdapter(handler);
  api.defaults.adapter = adapter;
  signedInAs('admin');
  render(
    <MemoryRouter
      initialEntries={['/admin/analytics']}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <App />
    </MemoryRouter>,
  );
  return adapter;
}
const stat = async (label: string) =>
  (await screen.findByTestId(`stat-${label}`, {}, { timeout: 10_000 })).textContent;

describe('analytics dashboard', () => {
  it('shows the headline numbers from the server, formatted', async () => {
    mount(server());
    expect(await stat('Orders')).toBe('120');
    expect(await stat('Collected')).toBe('100');
    expect(await stat('Net revenue')).toMatch(/₹7500$/);
    expect(await stat('No-show rate')).toBe('9.1%');
    expect(await stat('Slot utilization')).toBe('40%');
    expect(await stat('Physical wait')).toBe('4.5 min');
  }, 15_000);

  it('is reachable from the admin navigation', async () => {
    mount(server());
    await screen.findByRole('heading', { name: 'Analytics' });
    const nav = screen.getAllByRole('link', { name: 'Analytics' });
    expect(nav.length).toBeGreaterThan(0);
  });

  it('says when it includes demo data, and asks the server for real data only on request', async () => {
    const adapter = mount(
      server({
        overview: overview({ meta: meta({ containsDemoData: true }) }),
        status: status({ orders: { real: 5, demo: 900 }, containsDemoData: true }),
      }),
    );
    expect(await screen.findByRole('note')).toHaveTextContent(/includes demo data/i);
    expect(screen.getByTestId('freshness')).toHaveTextContent('5 real and 900 demo orders');
    fireEvent.change(screen.getByLabelText('Data'), { target: { value: 'real' } });
    await waitFor(() =>
      expect(
        adapter.calls.some(
          (c) =>
            c.url === '/admin/analytics/overview' &&
            (c.params as { data?: string }).data === 'real',
        ),
      ).toBe(true),
    );
  });

  it('shows no banner for real data', async () => {
    mount(server());
    await screen.findByTestId('freshness');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('shows how fresh the projection is', async () => {
    mount(server());
    const fresh = await screen.findByTestId('freshness');
    expect(fresh).toHaveTextContent(/last event applied \d+s ago/i);
    expect(fresh).toHaveTextContent('1.2s after it happened');
  });

  it('reports no wait, not zero, when nobody recorded an arrival', async () => {
    mount(
      server({
        overview: overview({
          timing: {
            collected: 100,
            lead: { avgMinutes: 55, samples: 100 },
            prep: { avgMinutes: 9, samples: 100 },
            wait: { avgMinutes: null, samples: 0 },
          },
        }),
        wait: wait({ avgMinutes: null, samples: 0, coverage: 0 }),
      }),
    );
    const card = (await screen.findByText('Physical wait')).closest('div')!;
    expect(within(card).getByText('No data')).toBeInTheDocument();
    expect(within(card).getByText(/no student recorded an arrival/i)).toBeInTheDocument();
    expect(
      screen.getByText(/no collected order in this period had a recorded arrival/i),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('stat-Physical wait')).not.toBeInTheDocument();
  });

  it('explains an empty period instead of drawing empty charts', async () => {
    mount(
      server({
        overview: overview({
          totals: { orders: 0, active: 0, pickedUp: 0, noShow: 0, cancelled: 0, failed: 0 },
          noShowRate: null,
          daily: [],
        }),
      }),
    );
    expect((await screen.findAllByText('No orders in this period.')).length).toBeGreaterThan(0);
    expect(await stat('Orders')).toBe('0');
  });

  it('states what revenue means, and what the waste figure is', async () => {
    mount(server());
    expect(await screen.findByText(/counter payments recorded at pickup/i)).toBeInTheDocument();
    expect(screen.getByText(/a proxy, not measured waste/i)).toBeInTheDocument();
  });

  it('shows an error with a retry when the service is down', async () => {
    mount(server({ fail: true }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/unavailable/i);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
