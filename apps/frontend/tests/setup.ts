import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// jsdom has no matchMedia; default to "no preference" and light scheme.
function installMatchMedia(matches: (q: string) => boolean = () => false) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) => ({
      matches: matches(query),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}
installMatchMedia();

// No test opens a real Socket.io connection. Tests that exercise the realtime behaviour replace
// this with their own fake (see realtime.test.tsx).
vi.mock('socket.io-client', () => {
  const socket = {
    connected: false,
    on: () => socket,
    emit: () => socket,
    close: () => undefined,
  };
  return { io: () => socket };
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.classList.remove('dark');
  installMatchMedia();
});

export { installMatchMedia };
