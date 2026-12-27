import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import type { MenuItem, Outlet } from '../src/features/catalog/types';
import { api } from '../src/lib/api';
import { useAuthStore } from '../src/store/auth';
import { envelopeError, makeAdapter, session, signedInAs, user, type Handler } from './helpers';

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

function dish(over: Partial<MenuItem> & { id: string; name: string }): MenuItem {
  return {
    outletId: 'tower-mess',
    description: '',
    category: 'Main Course',
    imageUrl: null,
    pricePaise: 10000,
    isVeg: true,
    isAvailable: true,
    dailyStockLimit: null,
    prepTimeMins: 10,
    version: 1,
    todayAvailable: null,
    ...over,
  };
}

const PANEER = dish({
  id: '1'.repeat(24),
  name: 'Paneer Butter Masala',
  description: 'Creamy tomato gravy',
  pricePaise: 18000,
  dailyStockLimit: 20,
  todayAvailable: 20,
});
const SAMOSA = dish({
  id: '2'.repeat(24),
  name: 'Samosa',
  category: 'Snacks',
  pricePaise: 2550,
  dailyStockLimit: 10,
  todayAvailable: 3,
});
const CHAI = dish({
  id: '3'.repeat(24),
  name: 'Masala Chai',
  category: 'Beverages',
  dailyStockLimit: 10,
  todayAvailable: 0,
});
const DOSA = dish({
  id: '4'.repeat(24),
  name: 'Masala Dosa',
  category: 'Breakfast',
  isAvailable: false,
});
const CHICKEN = dish({ id: '5'.repeat(24), name: 'Chicken Curry', isVeg: false });

const listBody = (items: MenuItem[]) => ({
  status: 200,
  data: { success: true, data: items, meta: { page: 1, limit: 12, total: items.length } },
});

/** Fake catalog API. `extra` handles anything not covered (mutations). */
function catalog(items: MenuItem[], extra?: Handler, outlets: Outlet[] = [OUTLET]): Handler {
  return (c) => {
    if (c.method === 'get' && c.url === '/outlets') {
      return {
        status: 200,
        data: {
          success: true,
          data: outlets,
          meta: { page: 1, limit: 100, total: outlets.length },
        },
      };
    }
    const outlet = outlets.find((entry) => c.url === `/outlets/${entry.id}`);
    if (c.method === 'get' && outlet) {
      return { status: 200, data: { success: true, data: { outlet } } };
    }
    if (c.method === 'get' && c.url?.endsWith('/menu')) return listBody(items);
    return extra?.(c) ?? { status: 404 };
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

const menuCalls = (adapter: ReturnType<typeof makeAdapter>) =>
  adapter.calls.filter((c) => c.method === 'get' && c.url?.endsWith('/menu'));

const cardOf = (name: string) => screen.getByRole('heading', { level: 3, name }).closest('li')!;

beforeEach(() => useAuthStore.getState().clearSession());
afterEach(() => {
  api.defaults.adapter = originalAdapter;
});

describe('student menu', () => {
  it('shows dishes with prices, diet marks, and sold-out / unavailable / low-stock states', async () => {
    signedInAs('student');
    mount('/app/menu', catalog([PANEER, SAMOSA, CHAI, DOSA, CHICKEN]));

    expect(await screen.findByRole('heading', { level: 3, name: PANEER.name })).toBeInTheDocument();
    expect(within(cardOf(PANEER.name)).getByText('₹180')).toBeInTheDocument();
    expect(within(cardOf(SAMOSA.name)).getByText('₹25.50')).toBeInTheDocument();
    expect(within(cardOf(SAMOSA.name)).getByText('Only 3 left')).toBeInTheDocument();
    expect(within(cardOf(CHAI.name)).getByText('Sold out')).toBeInTheDocument();
    expect(within(cardOf(DOSA.name)).getByText('Unavailable')).toBeInTheDocument();
    expect(cardOf(CHAI.name)).toHaveAttribute('data-sold-out', 'true');
    expect(cardOf(PANEER.name)).not.toHaveAttribute('data-sold-out');
    expect(
      within(cardOf(PANEER.name)).getByRole('img', { name: 'Vegetarian' }),
    ).toBeInTheDocument();
    expect(
      within(cardOf(CHICKEN.name)).getByRole('img', { name: 'Non-vegetarian' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Tower Mess, Block A/)).toBeInTheDocument();
  });

  it('ignores a non-campus canteen requested in the URL', async () => {
    signedInAs('student');
    const adapter = mount(
      '/app/menu?canteen=another-canteen',
      catalog([PANEER], undefined, [
        { ...OUTLET, id: 'another-canteen', name: 'Another Canteen' },
        OUTLET,
      ]),
    );
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    expect(menuCalls(adapter)[0]!.url).toBe('/outlets/tower-mess/menu');
    expect(screen.queryByRole('switch', { name: /available/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /edit|delete|update/i })).not.toBeInTheDocument();
  });

  it('shows a loading skeleton first', async () => {
    signedInAs('student');
    mount('/app/menu', catalog([PANEER]));
    expect(screen.getByRole('status', { name: /loading canteen/i })).toBeInTheDocument();
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
  });

  it('loads only the selected canteen’s menu and clears the previous outlet’s items', async () => {
    signedInAs('student');
    const cafe = { ...OUTLET, id: 'd-cafe', name: 'D Cafe' };
    const cafeDish = { ...PANEER, id: 'cafe-item', outletId: cafe.id, name: 'Veg Sandwich' };
    const main = catalog([PANEER], undefined, [OUTLET, cafe]);
    const adapter = mount('/app/menu?canteen=tower-mess', (c) =>
      c.url === '/outlets/d-cafe/menu' ? listBody([cafeDish]) : main(c),
    );
    await screen.findByRole('heading', { name: PANEER.name });
    fireEvent.change(screen.getByRole('combobox', { name: 'Canteen' }), {
      target: { value: cafe.id },
    });
    expect(await screen.findByRole('heading', { name: cafeDish.name })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: PANEER.name })).not.toBeInTheDocument();
    expect(menuCalls(adapter).at(-1)?.url).toBe('/outlets/d-cafe/menu');
  });

  it('sends category and diet filters to the API and clears them on a second click', async () => {
    signedInAs('student');
    const adapter = mount('/app/menu', catalog([PANEER]));
    await screen.findByRole('heading', { level: 3, name: PANEER.name });

    fireEvent.click(screen.getByRole('button', { name: 'Snacks' }));
    await waitFor(() => expect(menuCalls(adapter).at(-1)!.params.category).toBe('Snacks'));
    expect(screen.getByRole('button', { name: 'Snacks' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Veg' }));
    await waitFor(() => expect(menuCalls(adapter).at(-1)!.params.veg).toBe('true'));

    fireEvent.click(screen.getByRole('button', { name: 'Non-veg' }));
    await waitFor(() => expect(menuCalls(adapter).at(-1)!.params.veg).toBe('false'));

    fireEvent.click(screen.getByRole('button', { name: 'Snacks' }));
    await waitFor(() => expect(menuCalls(adapter).at(-1)!.params.category).toBeUndefined());
  });

  it('debounces search so one request is made for a burst of typing', async () => {
    signedInAs('student');
    const adapter = mount('/app/menu', catalog([PANEER]));
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    const input = screen.getByLabelText('Search the menu');
    for (const v of ['c', 'ch', 'cha', 'chai']) fireEvent.change(input, { target: { value: v } });

    await waitFor(() => expect(menuCalls(adapter).at(-1)!.params.q).toBe('chai'));
    expect(menuCalls(adapter).filter((c) => c.params.q !== undefined)).toHaveLength(1);
  });

  it('explains an empty result differently when filters are active', async () => {
    signedInAs('student');
    mount('/app/menu', catalog([]));
    expect(await screen.findByText(/menu is empty today/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Snacks' }));
    expect(await screen.findByText(/nothing matches those filters/i)).toBeInTheDocument();
  });

  it('shows an error with retry and recovers', async () => {
    signedInAs('student');
    let menuRequests = 0;
    const adapter = mount('/app/menu', (c) => {
      if (c.method === 'get' && c.url?.endsWith('/menu')) {
        menuRequests += 1;
        return menuRequests === 1
          ? envelopeError(500, 'INTERNAL', 'Menu is down')
          : listBody([PANEER]);
      }
      return catalog([PANEER])(c) as ReturnType<Handler>;
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Menu is down');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { level: 3, name: PANEER.name })).toBeInTheDocument();
    expect(menuCalls(adapter)).toHaveLength(2);
  });

  it('tells the student when no canteen is open', async () => {
    signedInAs('student');
    const adapter = mount(
      '/app/menu',
      catalog([PANEER], undefined, [{ ...OUTLET, active: false }]),
    );
    expect(await screen.findByText(/no canteen is open/i)).toBeInTheDocument();
    expect(menuCalls(adapter)).toHaveLength(0);
  });

  it('is reachable from the student navigation', async () => {
    signedInAs('student');
    mount('/app', catalog([PANEER]));
    const link = (await screen.findAllByRole('link', { name: 'Menu' }))[0]!;
    expect(link).toHaveAttribute('href', '/app/menu');
  });
});

describe('staff stock manager', () => {
  it("loads only the staff member's own outlet", async () => {
    signedInAs('staff');
    const adapter = mount('/staff/stock', catalog([PANEER]));
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    expect(menuCalls(adapter)[0]!.url).toBe('/outlets/main-canteen/menu');
    expect(screen.getByText('20 left today (limit 20)')).toBeInTheDocument();
  });

  it('refuses to load a menu when the account has no outlet', async () => {
    useAuthStore
      .getState()
      .setSession({ ...session('staff'), user: user('staff', { outletId: null }) });
    const adapter = mount('/staff/stock', catalog([PANEER]));
    expect(await screen.findByRole('alert')).toHaveTextContent(/not assigned to an outlet/i);
    expect(menuCalls(adapter)).toHaveLength(0);
  });

  it('toggles availability and refreshes the list', async () => {
    signedInAs('staff');
    const adapter = mount(
      '/staff/stock',
      catalog([PANEER], (c) =>
        c.method === 'patch'
          ? { status: 200, data: { success: true, data: { item: PANEER } } }
          : { status: 404 },
      ),
    );
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    fireEvent.click(screen.getByRole('switch', { name: `Available: ${PANEER.name}` }));

    await waitFor(() => {
      const patch = adapter.calls.find((c) => c.method === 'patch');
      expect(patch?.url).toBe(`/menu/${PANEER.id}/availability`);
      expect(JSON.parse(patch!.data as string)).toEqual({ isAvailable: false });
    });
    await waitFor(() => expect(menuCalls(adapter)).toHaveLength(2));
  });

  it("updates today's limit, and an empty box means unlimited", async () => {
    signedInAs('staff');
    const adapter = mount(
      '/staff/stock',
      catalog([PANEER], (c) =>
        c.method === 'patch'
          ? { status: 200, data: { success: true, data: { item: PANEER } } }
          : { status: 404 },
      ),
    );
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    const card = within(cardOf(PANEER.name));
    const box = card.getByLabelText(`Today's limit for ${PANEER.name}`);

    fireEvent.change(box, { target: { value: '15' } });
    fireEvent.click(card.getByRole('button', { name: 'Update' }));
    await waitFor(() => {
      const patch = adapter.calls.filter((c) => c.method === 'patch' && c.url?.endsWith('/stock'));
      expect(JSON.parse(patch[0]!.data as string)).toEqual({ newLimit: 15 });
    });
    expect(await card.findByText('Stock updated.')).toBeInTheDocument();

    fireEvent.change(box, { target: { value: '' } });
    fireEvent.click(card.getByRole('button', { name: 'Update' }));
    await waitFor(() => {
      const patch = adapter.calls.filter((c) => c.method === 'patch' && c.url?.endsWith('/stock'));
      expect(JSON.parse(patch[1]!.data as string)).toEqual({ newLimit: null });
    });
  });

  it('rejects a non-numeric limit locally without calling the API', async () => {
    signedInAs('staff');
    const adapter = mount('/staff/stock', catalog([PANEER]));
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    const card = within(cardOf(PANEER.name));
    fireEvent.change(card.getByLabelText(`Today's limit for ${PANEER.name}`), {
      target: { value: 'lots' },
    });
    fireEvent.click(card.getByRole('button', { name: 'Update' }));
    expect(await card.findByRole('alert')).toHaveTextContent(/whole number/i);
    expect(adapter.calls.some((c) => c.method === 'patch')).toBe(false);
  });

  it('shows the server message when the limit cannot go below committed stock', async () => {
    signedInAs('staff');
    mount(
      '/staff/stock',
      catalog([PANEER], (c) =>
        c.method === 'patch'
          ? envelopeError(
              409,
              'CONFLICT',
              'Limit cannot be lower than the 12 already held or ordered',
            )
          : { status: 404 },
      ),
    );
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    const card = within(cardOf(PANEER.name));
    fireEvent.change(card.getByLabelText(`Today's limit for ${PANEER.name}`), {
      target: { value: '5' },
    });
    fireEvent.click(card.getByRole('button', { name: 'Update' }));
    expect(await card.findByRole('alert')).toHaveTextContent(/already held or ordered/i);
  });

  it("shows the server's forbidden message when another outlet is touched", async () => {
    signedInAs('staff');
    mount(
      '/staff/stock',
      catalog([PANEER], (c) =>
        c.method === 'patch' ? envelopeError(403, 'FORBIDDEN', 'Not your outlet') : { status: 404 },
      ),
    );
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    fireEvent.click(screen.getByRole('switch', { name: `Available: ${PANEER.name}` }));
    expect(await within(cardOf(PANEER.name)).findByRole('alert')).toHaveTextContent(
      'Not your outlet',
    );
  });
});

describe('admin menu manager', () => {
  const created = { status: 201, data: { success: true, data: { item: DOSA } } };

  it('is blocked for other roles', async () => {
    signedInAs('staff');
    mount('/admin/menu', catalog([PANEER]));
    expect(
      await screen.findByRole('heading', { level: 1, name: /^kitchen$/i }),
    ).toBeInTheDocument();
  });

  it('validates the add form before sending anything', async () => {
    signedInAs('admin');
    const adapter = mount('/admin/menu', catalog([PANEER]));
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));

    const dialog = await screen.findByRole('dialog', { name: 'Add menu item' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add item' }));
    expect(await within(dialog).findByText('Enter at least 2 characters')).toBeInTheDocument();
    expect(within(dialog).getByText('Enter a price like 80 or 79.50')).toBeInTheDocument();
    expect(adapter.calls.some((c) => c.method === 'post')).toBe(false);
  });

  it('creates an item with price in paise and unlimited stock, then refreshes', async () => {
    signedInAs('admin');
    const adapter = mount(
      '/admin/menu',
      catalog([PANEER], (c) => (c.method === 'post' ? created : { status: 404 })),
    );
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));

    const dialog = await screen.findByRole('dialog', { name: 'Add menu item' });
    fireEvent.input(within(dialog).getByLabelText('Name'), { target: { value: 'Masala Dosa' } });
    fireEvent.input(within(dialog).getByLabelText('Price (₹)'), { target: { value: '79.50' } });
    fireEvent.change(within(dialog).getByLabelText('Category'), { target: { value: 'Breakfast' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add item' }));

    await waitFor(() => {
      const post = adapter.calls.find((c) => c.method === 'post');
      expect(post?.url).toBe('/menu');
      expect(JSON.parse(post!.data as string)).toMatchObject({
        outletId: 'tower-mess',
        name: 'Masala Dosa',
        category: 'Breakfast',
        pricePaise: 7950,
        isVeg: true,
        prepTimeMins: 10,
        dailyStockLimit: null,
        imageUrl: '',
      });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent('Added Masala Dosa.');
    expect(menuCalls(adapter).length).toBeGreaterThanOrEqual(2);
  });

  it('keeps the dialog open and shows the server error when saving fails', async () => {
    signedInAs('admin');
    mount(
      '/admin/menu',
      catalog([PANEER], (c) =>
        c.method === 'post'
          ? envelopeError(409, 'CONFLICT', 'An item with that name already exists')
          : { status: 404 },
      ),
    );
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.input(within(dialog).getByLabelText('Name'), {
      target: { value: 'Paneer Butter Masala' },
    });
    fireEvent.input(within(dialog).getByLabelText('Price (₹)'), { target: { value: '180' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add item' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/already exists/i);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('edits an existing item with its values prefilled', async () => {
    signedInAs('admin');
    const adapter = mount(
      '/admin/menu',
      catalog([PANEER], (c) =>
        c.method === 'patch'
          ? { status: 200, data: { success: true, data: { item: PANEER } } }
          : { status: 404 },
      ),
    );
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    fireEvent.click(screen.getByRole('button', { name: `Edit ${PANEER.name}` }));

    const dialog = await screen.findByRole('dialog', { name: `Edit ${PANEER.name}` });
    expect(within(dialog).getByLabelText('Name')).toHaveValue(PANEER.name);
    expect(within(dialog).getByLabelText('Price (₹)')).toHaveValue('180');
    expect(within(dialog).getByLabelText('Daily stock limit')).toHaveValue('20');

    fireEvent.input(within(dialog).getByLabelText('Price (₹)'), { target: { value: '190' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      const patch = adapter.calls.find((c) => c.method === 'patch');
      expect(patch?.url).toBe(`/menu/${PANEER.id}`);
      expect(JSON.parse(patch!.data as string)).toMatchObject({
        pricePaise: 19000,
        dailyStockLimit: 20,
      });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('asks for confirmation before removing an item', async () => {
    signedInAs('admin');
    const adapter = mount(
      '/admin/menu',
      catalog([PANEER], (c) =>
        c.method === 'delete'
          ? { status: 200, data: { success: true, data: { item: PANEER } } }
          : { status: 404 },
      ),
    );
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    fireEvent.click(screen.getByRole('button', { name: `Delete ${PANEER.name}` }));

    const dialog = await screen.findByRole('dialog', { name: 'Remove this item?' });
    expect(adapter.calls.some((c) => c.method === 'delete')).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      const del = adapter.calls.find((c) => c.method === 'delete');
      expect(del?.url).toBe(`/menu/${PANEER.id}`);
    });
    expect(await screen.findByText(`Removed ${PANEER.name}.`)).toBeInTheDocument();
  });

  it('closes a dialog with Escape and returns focus to the button that opened it', async () => {
    signedInAs('admin');
    mount('/admin/menu', catalog([PANEER]));
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    const trigger = screen.getByRole('button', { name: 'Add item' });
    trigger.focus();
    fireEvent.click(trigger);
    await screen.findByRole('dialog');

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it('lets the admin pick between outlets', async () => {
    signedInAs('admin');
    const second = { ...OUTLET, id: 'north-cafe', name: 'North Cafe' };
    const adapter = mount('/admin/menu', catalog([PANEER], undefined, [OUTLET, second]));
    await screen.findByRole('heading', { level: 3, name: PANEER.name });
    fireEvent.change(screen.getByLabelText('Outlet'), { target: { value: 'north-cafe' } });
    await waitFor(() => expect(menuCalls(adapter).at(-1)!.url).toBe('/outlets/north-cafe/menu'));
  });
});
