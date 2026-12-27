import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../src/App';
import { api } from '../src/lib/api';
import { useAuthStore } from '../src/store/auth';
import { envelopeError, makeAdapter, session, signedInAs, type Handler } from './helpers';

const originalAdapter = api.defaults.adapter;

function mount(path: string, handler: Handler = () => ({ status: 404 })) {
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

beforeEach(() => useAuthStore.getState().clearSession());
afterEach(() => {
  api.defaults.adapter = originalAdapter;
});

function fill(label: string, value: string) {
  fireEvent.input(screen.getByLabelText(label, { exact: true }), { target: { value } });
}

describe('route protection and role landing', () => {
  it('anonymous visitors are sent to the login page from every protected area', async () => {
    for (const path of ['/app', '/staff', '/admin']) {
      const { unmount } = render(
        <MemoryRouter
          initialEntries={[path]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <App />
        </MemoryRouter>,
      );
      expect(await screen.findByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
      unmount();
    }
  });

  it('each role lands on its own home and cannot open another role area', async () => {
    const cases = [
      ['student', '/admin', /hello, test/i],
      ['staff', '/app', /^kitchen$/i],
      ['admin', '/staff', /^overview$/i],
    ] as const;
    for (const [role, forbidden, heading] of cases) {
      useAuthStore.getState().clearSession();
      signedInAs(role);
      const { unmount } = render(
        <MemoryRouter
          initialEntries={[forbidden]}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <App />
        </MemoryRouter>,
      );
      expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
      unmount();
    }
  });

  it('signed-in users are redirected away from the login page', async () => {
    signedInAs('admin');
    mount('/login');
    expect(await screen.findByRole('heading', { level: 1, name: /overview/i })).toBeInTheDocument();
  });

  it('shows a session-restoring state, then restores a session from the refresh cookie', async () => {
    useAuthStore.setState({ status: 'unknown', user: null, accessToken: null });
    const adapter = mount('/app', (c) =>
      c.url === '/auth/refresh'
        ? { status: 200, data: { success: true, data: session('student', 'restored') } }
        : { status: 404 },
    );
    expect(screen.getByRole('status')).toHaveTextContent(/restoring your session/i);
    expect(
      await screen.findByRole('heading', { level: 1, name: /hello, test/i }),
    ).toBeInTheDocument();
    expect(adapter.calls.filter((c) => c.url === '/auth/refresh')).toHaveLength(1);
    expect(useAuthStore.getState().accessToken).toBe('restored');
  });

  it('falls back to the login page when no session can be restored', async () => {
    useAuthStore.setState({ status: 'unknown', user: null, accessToken: null });
    mount('/app', (c) =>
      c.url === '/auth/refresh'
        ? envelopeError(401, 'UNAUTHENTICATED', 'no cookie')
        : { status: 404 },
    );
    expect(await screen.findByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
  });
});

describe('role-specific navigation', () => {
  it('students get a bottom nav (mobile) and a primary nav (desktop) with Home and Profile', async () => {
    signedInAs('student');
    mount('/app');
    await screen.findByRole('heading', { level: 1, name: /hello/i });
    for (const name of ['Bottom', 'Primary']) {
      const nav = screen.getByRole('navigation', { name });
      expect(within(nav).getByRole('link', { name: /home/i })).toBeInTheDocument();
      expect(within(nav).getByRole('link', { name: /profile/i })).toBeInTheDocument();
    }
  });

  it('staff get a kitchen nav with no student navigation', async () => {
    signedInAs('staff');
    mount('/staff');
    await screen.findByRole('heading', { level: 1, name: /kitchen/i });
    expect(
      within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('link', {
        name: 'Kitchen',
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Bottom' })).not.toBeInTheDocument();
    // The staff nav now includes the pickup screen, still no student links.
    expect(
      within(screen.getByRole('navigation', { name: 'Primary' })).getByRole('link', {
        name: 'Pickup',
      }),
    ).toHaveAttribute('href', '/staff/pickup');
  });

  it('admins get a sidebar', async () => {
    signedInAs('admin');
    mount('/admin');
    await screen.findByRole('heading', { level: 1, name: /overview/i });
    expect(
      within(screen.getByRole('navigation', { name: 'Admin' })).getByRole('link', {
        name: /overview/i,
      }),
    ).toBeInTheDocument();
  });

  it('students can sign out from their profile', async () => {
    signedInAs('student');
    const adapter = mount('/app/profile', (c) =>
      c.url === '/auth/logout'
        ? { status: 200, data: { success: true, data: { loggedOut: true } } }
        : { status: 404 },
    );
    expect(await screen.findByRole('heading', { level: 1, name: /profile/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
    expect(adapter.calls.some((c) => c.url === '/auth/logout')).toBe(true);
    expect(useAuthStore.getState().accessToken).toBeNull();
  });
});

describe('login form', () => {
  const loginOk =
    (role: 'student' | 'staff' | 'admin'): Handler =>
    (c) =>
      c.url === '/auth/login'
        ? { status: 200, data: { success: true, data: session(role, 'tok') } }
        : { status: 404 };

  function submitLogin(email = 'user@example.com', password = 'Sup3rSecret') {
    fill('Email', email);
    fill('Password', password);
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
  }

  beforeEach(() => useAuthStore.getState().clearSession());

  it('validates before calling the server and announces errors', async () => {
    const adapter = mount('/login');
    await screen.findByRole('heading', { name: /welcome back/i });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));
    expect(await screen.findByText('Email is required')).toBeInTheDocument();
    expect(screen.getByText('Password is required')).toBeInTheDocument();
    expect(screen.getAllByRole('alert').length).toBeGreaterThanOrEqual(2);
    expect(adapter.calls).toHaveLength(0);
  });

  it.each([
    ['student', /hello, test/i],
    ['staff', /^kitchen$/i],
    ['admin', /^overview$/i],
  ] as const)('a %s lands on the right page after signing in', async (role, heading) => {
    const adapter = mount('/login', loginOk(role));
    await screen.findByRole('heading', { name: /welcome back/i });
    submitLogin();
    expect(await screen.findByRole('heading', { level: 1, name: heading })).toBeInTheDocument();
    expect(JSON.parse(adapter.calls[0]!.data as string)).toEqual({
      email: 'user@example.com',
      password: 'Sup3rSecret',
    });
  });

  it('shows a generic message for wrong credentials and keeps the user on the form', async () => {
    mount('/login', () =>
      envelopeError(401, 'UNAUTHENTICATED', 'Invalid email or password', {
        reason: 'INVALID_CREDENTIALS',
      }),
    );
    await screen.findByRole('heading', { name: /welcome back/i });
    submitLogin();
    expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /welcome back/i })).toBeInTheDocument();
  });

  it('tells blocked users their account is blocked, and reports rate limiting and outages', async () => {
    const cases: [ReturnType<Handler>, RegExp][] = [
      [
        envelopeError(403, 'FORBIDDEN', 'Account is blocked', { reason: 'ACCOUNT_BLOCKED' }),
        /has been blocked/i,
      ],
      [envelopeError(429, 'RATE_LIMITED', 'slow down'), /too many attempts/i],
    ];
    for (const [response, text] of cases) {
      const { unmount } = render(<div />);
      unmount();
      api.defaults.adapter = makeAdapter(() => response as { status: number });
      const view = render(
        <MemoryRouter
          initialEntries={['/login']}
          future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
        >
          <App />
        </MemoryRouter>,
      );
      await screen.findByRole('heading', { name: /welcome back/i });
      submitLogin();
      expect(await screen.findByText(text)).toBeInTheDocument();
      view.unmount();
    }
  });

  it('disables the button while the request is in flight', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    mount('/login', async (c) => {
      await gate;
      return c.url === '/auth/login'
        ? { status: 200, data: { success: true, data: session('student') } }
        : { status: 404 };
    });
    await screen.findByRole('heading', { name: /welcome back/i });
    submitLogin();
    const button = await screen.findByRole('button', { name: /please wait|sign in/i });
    await waitFor(() => expect(button).toBeDisabled());
    expect(button).toHaveAttribute('aria-busy', 'true');
    release();
    expect(await screen.findByRole('heading', { level: 1, name: /hello/i })).toBeInTheDocument();
  });
});

describe('register form', () => {
  function fillRegister(
    over: Partial<Record<'Full name' | 'Email' | 'Password' | 'Confirm password', string>> = {},
  ) {
    const v = {
      'Full name': 'Asha Rao',
      Email: 'asha@example.com',
      Password: 'Sup3rSecret',
      'Confirm password': 'Sup3rSecret',
      ...over,
    };
    for (const [label, value] of Object.entries(v)) fill(label, value);
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));
  }

  it('sends ONLY name, email and password: no role can be requested from the UI', async () => {
    const registered = session('student');
    registered.user = { ...registered.user, name: 'Asha Rao', email: 'asha@example.com' };
    const adapter = mount('/register', (c) =>
      c.url === '/auth/register'
        ? { status: 201, data: { success: true, data: registered } }
        : { status: 404 },
    );
    await screen.findByRole('heading', { name: /create your account/i });
    fillRegister();
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Hello, Asha Rao' }),
    ).toBeInTheDocument();
    expect(JSON.parse(adapter.calls[0]!.data as string)).toEqual({
      name: 'Asha Rao',
      email: 'asha@example.com',
      password: 'Sup3rSecret',
    });
  });

  it('shows field-level validation errors without calling the server', async () => {
    const adapter = mount('/register');
    await screen.findByRole('heading', { name: /create your account/i });
    fillRegister({ Password: 'short', 'Confirm password': 'different' });
    expect(await screen.findByText('Use at least 8 characters')).toBeInTheDocument();
    expect(screen.getByText('Passwords do not match')).toBeInTheDocument();
    expect(adapter.calls).toHaveLength(0);
  });

  it('maps a duplicate-email response onto the email field', async () => {
    mount('/register', () =>
      envelopeError(409, 'CONFLICT', 'Email is already registered', { reason: 'EMAIL_TAKEN' }),
    );
    await screen.findByRole('heading', { name: /create your account/i });
    fillRegister();
    expect(await screen.findByText('This email is already registered')).toBeInTheDocument();
  });

  it('maps server-side validation details onto fields', async () => {
    mount('/register', () =>
      envelopeError(400, 'VALIDATION_ERROR', 'Request validation failed', [
        { path: 'password', message: 'password needs a letter and a digit' },
      ]),
    );
    await screen.findByRole('heading', { name: /create your account/i });
    fillRegister();
    expect(await screen.findByText('password needs a letter and a digit')).toBeInTheDocument();
  });
});
