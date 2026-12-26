import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { useAuthStore } from '../src/store/auth';

function renderAt(path: string) {
  return render(
    <MemoryRouter
      initialEntries={[path]}
      future={{ v7_startTransition: true, v7_relativeSplatPath: true }}
    >
      <App />
    </MemoryRouter>,
  );
}

const healthy = () =>
  new Response(
    JSON.stringify({
      success: true,
      data: { checks: { auth: { status: 'up' }, payment: { status: 'not_enabled' } } },
    }),
    { status: 200 },
  );

beforeEach(() => useAuthStore.getState().clearSession());
afterEach(() => vi.unstubAllGlobals());

describe('public pages', () => {
  it('shows a loading skeleton, then service status from the gateway', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(healthy()));
    renderAt('/status');
    expect(screen.getByLabelText(/loading service status/i)).toBeInTheDocument();
    expect(await screen.findByText('auth')).toBeInTheDocument();
    expect(screen.getByText('up')).toBeInTheDocument();
    expect(screen.getByText('not enabled')).toBeInTheDocument();
  });

  it('shows an error state with retry, and recovers', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValue(healthy());
    vi.stubGlobal('fetch', fetchMock);
    renderAt('/status');
    expect(await screen.findByRole('alert')).toHaveTextContent(/unreachable/i);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('auth')).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('renders the palette on /design with every token swatch', () => {
    renderAt('/design');
    expect(screen.getByRole('heading', { name: /design tokens/i })).toBeInTheDocument();
    for (const t of ['cream', 'maroon', 'saffron', 'olive', 'terracotta', 'line']) {
      expect(screen.getByTestId(`swatch-${t}`)).toBeInTheDocument();
    }
  });

  it('wraps routes in the page transition', () => {
    renderAt('/design');
    expect(screen.getByTestId('page-transition')).toBeInTheDocument();
  });

  it('has an accessible primary nav and a theme switch', () => {
    renderAt('/design');
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /dark mode/i })).toBeInTheDocument();
    const skip = screen.getByRole('link', { name: 'Skip to main content' });
    expect(skip).toHaveAttribute('href', '#main-content');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
    expect(screen.getByRole('main')).toHaveAttribute('tabindex', '-1');
  });

  it('renders a not-found message for unknown routes', () => {
    renderAt('/nope');
    expect(screen.getByRole('alert')).toHaveTextContent(/not found/i);
  });
});
