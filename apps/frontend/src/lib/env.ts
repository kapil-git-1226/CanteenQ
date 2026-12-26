/** Public configuration only. Never put secrets in VITE_ variables. */
export const API_URL: string =
  (import.meta.env['VITE_API_URL'] as string | undefined) ?? 'http://localhost:4000/api/v1';

/** The gateway origin: Socket.io connects to `/socket.io` on it, never to a service directly. */
export const SOCKET_URL: string =
  (import.meta.env['VITE_SOCKET_URL'] as string | undefined) === ''
    ? window.location.origin
    : ((import.meta.env['VITE_SOCKET_URL'] as string | undefined) ?? 'http://localhost:4000');
