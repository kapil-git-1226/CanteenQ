/** Public configuration only. Never put secrets in VITE_ variables. */
export const API_URL: string =
  (import.meta.env['VITE_API_URL'] as string | undefined) ?? 'http://localhost:4000/api/v1';
