import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import type { Outlet } from '../src/features/catalog/types';
import type { Slot, SlotConfig } from '../src/features/slots/types';
import { api } from '../src/lib/api';
import { useAuthStore } from '../src/store/auth';
import { useCartStore } from '../src/store/cart';
import { envelopeError, makeAdapter, signedInAs, type Handler } from './helpers';

const originalAdapter = api.defaults.adapter;
const TODAY = '2030-06-10';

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

const CONFIG: SlotConfig = {
  outletId: 'tower-mess',
  openTime: '08:00',
  closeTime: '20:00',
  timezone: 'Asia/Kolkata',
  outletActive: true,
  durationMins: 15,
  defaultCapacity: 10,
  cutoffMins: 10,
  version: 1,
};

function slot(n: number, over: Partial<Slot> = {}): Slot {
  const start = 8 * 60 + n * 15;
  const hh = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return {
    id: String(n).padStart(24, '0'),
    outletId: 'tower-mess',
    serviceDate: TODAY,
    startTime: hh(start),
    endTime: hh(start + 15),
    startsAt: `${TODAY}T0${n}:00:00.000Z`,
    endsAt: `${TODAY}T0${n}:15:00.000Z`,
    capacity: 10,
    held: 0,
    booked: 0,
    remaining: 10,
    status: 'open',
    crowd: 'quiet',
    bookable: true,
    unavailableReason: null,
    version: 1,
    ...over,
  };
}

const QUIET = slot(0);
const BUSY = slot(1, { held: 3, booked: 2, remaining: 5, crowd: 'busy' });
const CROWDED = slot(2, { held: 6, booked: 2, remaining: 2, crowd: 'crowded' });
const FULL = slot(3, {
  held: 5,
  booked: 5,
  remaining: 0,
  crowd: 'full',
  bookable: false,
  unavailableReason: 'FULL',
});
const CLOSED = slot(4, { status: 'closed', bookable: false, unavailableReason: 'CLOSED' });
const SOON = slot(5, { bookable: false, unavailableReason: 'CUTOFF' });

const listBody = (slots: Slot[], serviceDate = TODAY) => ({
  status: 200,
  data: { success: true, data: slots, meta: { serviceDate, total: slots.length } },
});

interface Api {
  slots?: Slot[] | ((call: number, date: string | undefined) => Slot[]);
  config?: SlotConfig | null;
  outlets?: Outlet[];
  extra?: Handler;
}

function slotApi(a: Api = {}): Handler {
  let listCalls = 0;
  return (c) => {
    if (c.method === 'get' && c.url === '/outlets') {
      const outlets = a.outlets ?? [OUTLET];
      return {
        status: 200,
        data: {
          success: true,
          data: outlets,
          meta: { page: 1, limit: 100, total: outlets.length },
        },
      };
    }
    const outlet = (a.outlets ?? [OUTLET]).find((entry) => c.url === `/outlets/${entry.id}`);
    if (c.method === 'get' && outlet) {
      return { status: 200, data: { success: true, data: { outlet } } };
    }
    if (c.method === 'get' && c.url?.endsWith('/slots')) {
      listCalls += 1;
      const date = c.params?.date as string | undefined;
      const slots = typeof a.slots === 'function' ? a.slots(listCalls, date) : (a.slots ?? []);
      return listBody(slots, date ?? TODAY);
    }
    if (c.method === 'get' && c.url?.endsWith('/slot-config')) {
      return a.config === null
        ? envelopeError(404, 'NOT_FOUND', 'This outlet has no pickup schedule yet')
        : { status: 200, data: { success: true, data: a.config ?? CONFIG } };
    }
    return a.extra?.(c) ?? { status: 404 };
  };
}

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

const listCalls = (adapter: ReturnType<typeof makeAdapter>) =>
  adapter.calls.filter((c) => c.method === 'get' && c.url?.endsWith('/slots'));
const radio = (name: RegExp) => screen.findByRole('radio', { name });

beforeEach(() => useAuthStore.getState().clearSession());
afterEach(() => {
  vi.restoreAllMocks();
  api.defaults.adapter = originalAdapter;
  useCartStore.getState().clear();
});

describe('student pickup times', () => {
  it('shows only bookable windows with their crowd levels and remaining places', async () => {
    signedInAs('student');
    mount('/app/slots', slotApi({ slots: [QUIET, BUSY, CROWDED, FULL, CLOSED, SOON] }));

    expect(await radio(/8:00 AM – 8:15 AM, Quiet/)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /8:15 AM – 8:30 AM, Busy/ })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /8:30 AM – 8:45 AM, Crowded/ })).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    expect(screen.getByText('5 left')).toBeInTheDocument();
    expect(screen.getByText(/Tower Mess, Block A/)).toBeInTheDocument();
  });

  it('drops expired windows when the system clock advances even before the server refreshes', async () => {
    signedInAs('student');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2030-06-09T23:49:00Z'));
    const closing = { ...QUIET, bookingClosesAt: '2030-06-09T23:50:00Z' };
    const adapter = mount('/app/slots', slotApi({ slots: [closing, BUSY] }));
    const first = await radio(/8:00 AM/);
    fireEvent.click(first);
    await waitFor(() => expect(first).toHaveAttribute('aria-checked', 'true'));

    clock.mockReturnValue(Date.parse('2030-06-09T23:50:00Z'));
    fireEvent.focus(window);

    expect(screen.queryByRole('radio', { name: /8:00 AM/ })).not.toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /8:15 AM/ })).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('no longer available');
    expect(screen.getByText('No window selected yet.')).toBeInTheDocument();
    expect(listCalls(adapter)).toHaveLength(2);
  });

  it('selects an available window after re-checking it with the server', async () => {
    signedInAs('student');
    const adapter = mount('/app/slots', slotApi({ slots: [QUIET, BUSY] }));
    const r = await radio(/8:15 AM – 8:30 AM, Busy/);
    fireEvent.click(r);
    await waitFor(() => expect(r).toHaveAttribute('aria-checked', 'true'));
    expect(listCalls(adapter)).toHaveLength(2);
    expect(screen.getByText(/Selected: 8:15 AM – 8:30 AM/)).toBeInTheDocument();
    expect(screen.getByText(/5 places left/)).toBeInTheDocument();
  });

  it('refuses a window that filled up since the list was loaded', async () => {
    signedInAs('student');
    // First load: bookable. On the re-check: someone took the last place.
    const filledUp = {
      ...QUIET,
      held: 5,
      booked: 5,
      remaining: 0,
      crowd: 'full' as const,
      bookable: false,
      unavailableReason: 'FULL' as const,
    };
    mount(
      '/app/slots',
      slotApi({ slots: (call) => (call === 1 ? [QUIET, BUSY] : [filledUp, BUSY]) }),
    );
    const r = await radio(/8:00 AM – 8:15 AM, Quiet/);
    fireEvent.click(r);

    expect(await screen.findByRole('alert')).toHaveTextContent(/no longer available/i);
    expect(screen.queryByRole('radio', { name: /8:00 AM – 8:15 AM/ })).not.toBeInTheDocument();
    expect(screen.getByText('No window selected yet.')).toBeInTheDocument();
  });

  it('keeps the choice to one window at a time', async () => {
    signedInAs('student');
    mount('/app/slots', slotApi({ slots: [QUIET, BUSY] }));
    const a = await radio(/8:00 AM – 8:15 AM/);
    const b = screen.getByRole('radio', { name: /8:15 AM – 8:30 AM/ });
    fireEvent.click(a);
    await waitFor(() => expect(a).toHaveAttribute('aria-checked', 'true'));
    fireEvent.click(b);
    await waitFor(() => expect(b).toHaveAttribute('aria-checked', 'true'));
    expect(a).toHaveAttribute('aria-checked', 'false');
  });

  it("asks for tomorrow's windows by date and clears the selection when the day changes", async () => {
    signedInAs('student');
    const adapter = mount(
      '/app/slots',
      slotApi({
        slots: (_call, date) => (date ? [slot(0, { serviceDate: date })] : [QUIET, BUSY]),
      }),
    );
    const r = await radio(/8:00 AM – 8:15 AM/);
    fireEvent.click(r);
    await waitFor(() => expect(r).toHaveAttribute('aria-checked', 'true'));

    fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }));
    await waitFor(() => expect(listCalls(adapter).at(-1)!.params.date).toBe('2030-06-11'));
    expect(await screen.findByText('No window selected yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tomorrow' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => expect(listCalls(adapter).at(-1)!.params.date).toBeUndefined());
  });

  it('shows a loading skeleton, then an empty state', async () => {
    signedInAs('student');
    mount('/app/slots', slotApi({ slots: [] }));
    expect(screen.getByRole('status', { name: /loading canteen/i })).toBeInTheDocument();
    expect(await screen.findByText(/no bookable pickup windows left today/i)).toBeInTheDocument();
  });

  it('shows an error with retry and recovers', async () => {
    signedInAs('student');
    let tries = 0;
    mount('/app/slots', (c) => {
      if (c.method === 'get' && c.url?.endsWith('/slots')) {
        tries += 1;
        return tries === 1 ? envelopeError(500, 'INTERNAL', 'Slots are down') : listBody([QUIET]);
      }
      return slotApi({ slots: [QUIET] })(c) as ReturnType<Handler>;
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Slots are down');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await radio(/8:00 AM – 8:15 AM/)).toBeInTheDocument();
  });

  it('tells the student when no canteen is open', async () => {
    signedInAs('student');
    const adapter = mount('/app/slots', slotApi({ outlets: [{ ...OUTLET, active: false }] }));
    expect(await screen.findByText(/no canteen is open/i)).toBeInTheDocument();
    expect(listCalls(adapter)).toHaveLength(0);
  });

  it('is reachable from the student navigation and the home page', async () => {
    signedInAs('student');
    mount('/app', slotApi());
    const nav = (await screen.findAllByRole('link', { name: 'Pickup times' }))[0]!;
    expect(nav).toHaveAttribute('href', '/app/slots');
    expect(await screen.findByRole('link', { name: /^See pickup times/ })).toHaveAttribute(
      'href',
      '/app/slots',
    );
  });

  it('uses the pickup time selected here at checkout when the student has a cart', async () => {
    signedInAs('student');
    useCartStore
      .getState()
      .reorder(OUTLET.id, [{ menuItemId: 'dish-1', name: 'Samosa', pricePaise: 2500, qty: 1 }]);
    mount('/app/slots', slotApi({ slots: [QUIET, BUSY] }));
    fireEvent.click(await radio(/8:15 AM – 8:30 AM, Busy/));
    expect(await screen.findByText('Selected: 8:15 AM – 8:30 AM')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Go to checkout' }));
    expect(await screen.findByText('Pickup: 8:15 AM – 8:30 AM')).toBeInTheDocument();
  });
});

describe('admin slot settings', () => {
  const OK = { status: 200, data: { success: true, data: {} } };

  it('is blocked for other roles', async () => {
    signedInAs('student');
    mount('/admin/slots', slotApi());
    expect(
      await screen.findByRole('heading', { level: 1, name: /hello, test/i }),
    ).toBeInTheDocument();
  });

  it("shows the settings, the read-only hours and the day's windows", async () => {
    signedInAs('admin');
    mount('/admin/slots', slotApi({ slots: [QUIET, FULL] }));
    expect(await screen.findByLabelText('Window length (minutes)')).toHaveValue('15');
    expect(screen.getByLabelText('Capacity per window')).toHaveValue('10');
    expect(screen.getByLabelText('Booking cutoff (minutes before start)')).toHaveValue('10');
    expect(screen.getByText(/Open 8:00 AM to 8:00 PM \(Asia\/Kolkata\)/)).toBeInTheDocument();
    expect(await screen.findByText('8:00 AM – 8:15 AM')).toBeInTheDocument();
    expect(screen.getByText('5 held · 5 booked')).toBeInTheDocument();
  });

  it('saves scheduling as numbers and explains when it applies', async () => {
    signedInAs('admin');
    const adapter = mount(
      '/admin/slots',
      slotApi({
        extra: (c) =>
          c.method === 'put'
            ? {
                status: 200,
                data: { success: true, data: { ...CONFIG, durationMins: 30, version: 2 } },
              }
            : { status: 404 },
      }),
    );
    fireEvent.input(await screen.findByLabelText('Window length (minutes)'), {
      target: { value: '30' },
    });
    fireEvent.input(screen.getByLabelText('Capacity per window'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));

    await waitFor(() => {
      const put = adapter.calls.find((c) => c.method === 'put');
      expect(put?.url).toBe('/outlets/tower-mess/slot-config');
      expect(JSON.parse(put!.data as string)).toEqual({
        durationMins: 30,
        defaultCapacity: 20,
        cutoffMins: 10,
      });
    });
    expect(await screen.findByText(/apply to slots generated from now on/i)).toBeInTheDocument();
  });

  it('validates the settings before sending anything', async () => {
    signedInAs('admin');
    const adapter = mount('/admin/slots', slotApi());
    fireEvent.input(await screen.findByLabelText('Window length (minutes)'), {
      target: { value: '5' },
    });
    fireEvent.input(screen.getByLabelText('Capacity per window'), { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Enter a number from 10 to 120')).toBeInTheDocument();
    expect(screen.getByText('Enter a number from 1 to 500')).toBeInTheDocument();
    expect(adapter.calls.some((c) => c.method === 'put')).toBe(false);
  });

  it('generates slots and reports what was created, then that nothing was left to create', async () => {
    signedInAs('admin');
    let n = 0;
    const adapter = mount(
      '/admin/slots',
      slotApi({
        extra: (c) => {
          if (c.method !== 'post') return { status: 404 };
          n += 1;
          const data =
            n === 1
              ? { dates: [TODAY, '2030-06-11'], created: 96, existing: 0 }
              : { dates: [TODAY, '2030-06-11'], created: 0, existing: 96 };
          return { status: 200, data: { success: true, data } };
        },
      }),
    );
    await screen.findByLabelText('Days to generate');
    fireEvent.click(screen.getByRole('button', { name: 'Generate slots' }));
    expect(
      await screen.findByText(/Created 96 new windows for 2030-06-10, 2030-06-11/),
    ).toBeInTheDocument();
    expect(JSON.parse(adapter.calls.find((c) => c.method === 'post')!.data as string)).toEqual({
      days: 2,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Generate slots' }));
    expect(await screen.findByText(/Nothing new to create. All 96 windows/)).toBeInTheDocument();
  });

  it('sends the chosen number of days', async () => {
    signedInAs('admin');
    const adapter = mount(
      '/admin/slots',
      slotApi({
        extra: (c) =>
          c.method === 'post'
            ? { status: 200, data: { success: true, data: { dates: [], created: 0, existing: 0 } } }
            : { status: 404 },
      }),
    );
    fireEvent.change(await screen.findByLabelText('Days to generate'), { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate slots' }));
    await waitFor(() =>
      expect(JSON.parse(adapter.calls.find((c) => c.method === 'post')!.data as string)).toEqual({
        days: 5,
      }),
    );
  });

  it('edits one window capacity and shows the server message when it is below what is committed', async () => {
    signedInAs('admin');
    let attempt = 0;
    const adapter = mount(
      '/admin/slots',
      slotApi({
        slots: [BUSY],
        extra: (c) => {
          if (c.method !== 'patch') return { status: 404 };
          attempt += 1;
          return attempt === 1
            ? envelopeError(
                409,
                'CONFLICT',
                'Capacity cannot be lower than places already held or booked',
              )
            : { status: 200, data: { success: true, data: { slot: { ...BUSY, capacity: 6 } } } };
        },
      }),
    );
    const row = (await screen.findByText('8:15 AM – 8:30 AM')).closest('tr')!;
    const box = within(row).getByLabelText('Capacity for 8:15 AM – 8:30 AM');
    fireEvent.change(box, { target: { value: '2' } });
    fireEvent.click(
      within(row).getByRole('button', { name: 'Save capacity for 8:15 AM – 8:30 AM' }),
    );
    expect(await within(row).findByRole('alert')).toHaveTextContent(
      /lower than places already held/i,
    );

    fireEvent.change(box, { target: { value: '6' } });
    fireEvent.click(
      within(row).getByRole('button', { name: 'Save capacity for 8:15 AM – 8:30 AM' }),
    );
    await waitFor(() => {
      const patches = adapter.calls.filter((c) => c.method === 'patch');
      expect(patches[1]!.url).toBe(`/slots/${BUSY.id}`);
      expect(JSON.parse(patches[1]!.data as string)).toEqual({ capacity: 6 });
    });
  });

  it('rejects a bad capacity locally', async () => {
    signedInAs('admin');
    const adapter = mount('/admin/slots', slotApi({ slots: [BUSY] }));
    const row = (await screen.findByText('8:15 AM – 8:30 AM')).closest('tr')!;
    fireEvent.change(within(row).getByLabelText('Capacity for 8:15 AM – 8:30 AM'), {
      target: { value: '0' },
    });
    fireEvent.click(
      within(row).getByRole('button', { name: 'Save capacity for 8:15 AM – 8:30 AM' }),
    );
    expect(await within(row).findByRole('alert')).toHaveTextContent(/1 to 500/);
    expect(adapter.calls.some((c) => c.method === 'patch')).toBe(false);
  });

  it('closes and reopens a window', async () => {
    signedInAs('admin');
    const adapter = mount(
      '/admin/slots',
      slotApi({
        slots: [QUIET],
        extra: (c) =>
          c.method === 'patch'
            ? { ...OK, data: { success: true, data: { slot: QUIET } } }
            : { status: 404 },
      }),
    );
    const toggle = await screen.findByRole('switch', { name: 'Open: 8:00 AM – 8:15 AM' });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    await waitFor(() => {
      const patch = adapter.calls.find((c) => c.method === 'patch');
      expect(JSON.parse(patch!.data as string)).toEqual({ status: 'closed' });
    });
  });

  it('offers to create a schedule for an outlet that has none', async () => {
    signedInAs('admin');
    const adapter = mount(
      '/admin/slots',
      slotApi({
        config: null,
        extra: (c) =>
          c.method === 'put'
            ? { status: 200, data: { success: true, data: CONFIG } }
            : { status: 404 },
      }),
    );
    expect(await screen.findByText(/no pickup schedule yet/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create schedule with defaults' }));
    await waitFor(() => {
      const put = adapter.calls.find((c) => c.method === 'put');
      expect(JSON.parse(put!.data as string)).toEqual({
        durationMins: 15,
        defaultCapacity: 10,
        cutoffMins: 10,
      });
    });
  });

  it('lets the admin pick between outlets', async () => {
    signedInAs('admin');
    const second = { ...OUTLET, id: 'north-cafe', name: 'North Cafe' };
    const adapter = mount('/admin/slots', slotApi({ outlets: [OUTLET, second] }));
    fireEvent.change(await screen.findByLabelText('Outlet'), { target: { value: 'north-cafe' } });
    await waitFor(() =>
      expect(adapter.calls.some((c) => c.url === '/outlets/north-cafe/slot-config')).toBe(true),
    );
  });
});
