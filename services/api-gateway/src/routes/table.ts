/**
 * The gateway proxies only what is listed here. Anything else is a 404 from the gateway itself, so
 * `/internal/*` and every unreleased service route are unreachable from outside by construction.
 */
export type RouteMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';
export type RouteAuth = 'none' | 'bearer';
export type RouteLimiter = 'auth' | 'general' | 'checkout' | 'pickup' | 'webhook';
export type ServiceKey =
  'auth' | 'catalog' | 'slot' | 'order' | 'payment' | 'notification' | 'analytics';

export interface GatewayRoute {
  method: RouteMethod;
  path: string;
  service: ServiceKey;
  auth: RouteAuth;
  limiter: RouteLimiter;
}

export const ROUTES: readonly GatewayRoute[] = [
  { method: 'post', path: '/api/v1/auth/register', service: 'auth', auth: 'none', limiter: 'auth' },
  { method: 'post', path: '/api/v1/auth/login', service: 'auth', auth: 'none', limiter: 'auth' },
  { method: 'post', path: '/api/v1/auth/refresh', service: 'auth', auth: 'none', limiter: 'auth' },
  { method: 'post', path: '/api/v1/auth/logout', service: 'auth', auth: 'none', limiter: 'auth' },
  { method: 'get', path: '/api/v1/auth/me', service: 'auth', auth: 'bearer', limiter: 'general' },
  {
    method: 'get',
    path: '/api/v1/admin/users',
    service: 'auth',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'post',
    path: '/api/v1/admin/staff',
    service: 'auth',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'patch',
    path: '/api/v1/admin/users/:id/block',
    service: 'auth',
    auth: 'bearer',
    limiter: 'general',
  },

  // Catalog: outlets, menu and inventory (Phase 2).
  {
    method: 'get',
    path: '/api/v1/public/menu',
    service: 'catalog',
    auth: 'none',
    limiter: 'general',
  },
  {
    method: 'get',
    path: '/api/v1/outlets',
    service: 'catalog',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'get',
    path: '/api/v1/outlets/:id',
    service: 'catalog',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'post',
    path: '/api/v1/outlets',
    service: 'catalog',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'patch',
    path: '/api/v1/outlets/:id',
    service: 'catalog',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'get',
    path: '/api/v1/outlets/:id/menu',
    service: 'catalog',
    auth: 'bearer',
    limiter: 'general',
  },
  { method: 'post', path: '/api/v1/menu', service: 'catalog', auth: 'bearer', limiter: 'general' },
  {
    method: 'patch',
    path: '/api/v1/menu/:id',
    service: 'catalog',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'delete',
    path: '/api/v1/menu/:id',
    service: 'catalog',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'patch',
    path: '/api/v1/menu/:id/availability',
    service: 'catalog',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'patch',
    path: '/api/v1/menu/:id/stock',
    service: 'catalog',
    auth: 'bearer',
    limiter: 'general',
  },

  // Slots: pickup windows and capacity (Phase 3). Reserve/confirm/release are broker commands,
  // never HTTP, so they have no route here.
  {
    method: 'get',
    path: '/api/v1/outlets/:id/slots',
    service: 'slot',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'get',
    path: '/api/v1/outlets/:id/slot-config',
    service: 'slot',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'put',
    path: '/api/v1/outlets/:id/slot-config',
    service: 'slot',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'post',
    path: '/api/v1/outlets/:id/slots/generate',
    service: 'slot',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'patch',
    path: '/api/v1/slots/:id',
    service: 'slot',
    auth: 'bearer',
    limiter: 'general',
  },

  // Orders: checkout, cancellation and reads (Phase 4). `mine` is listed before `:id` so it is
  // never read as an order id.
  { method: 'post', path: '/api/v1/orders', service: 'order', auth: 'bearer', limiter: 'checkout' },
  {
    method: 'post',
    path: '/api/v1/orders/pickup-recommendation',
    service: 'order',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'get',
    path: '/api/v1/orders/mine',
    service: 'order',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'get',
    path: '/api/v1/orders/:id',
    service: 'order',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'post',
    path: '/api/v1/orders/:id/cancel',
    service: 'order',
    auth: 'bearer',
    limiter: 'general',
  },

  // Kitchen and pickup (Phase 6). Role and outlet scope are enforced by the order service.
  {
    method: 'patch',
    path: '/api/v1/orders/:id/status',
    service: 'order',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'post',
    path: '/api/v1/orders/:id/check-in',
    service: 'order',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'get',
    path: '/api/v1/staff/orders',
    service: 'order',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'post',
    path: '/api/v1/staff/orders/verify-pickup',
    service: 'order',
    auth: 'bearer',
    limiter: 'pickup',
  },
  {
    method: 'post',
    path: '/api/v1/staff/orders/:id/pickup',
    service: 'order',
    auth: 'bearer',
    limiter: 'pickup',
  },
  {
    method: 'post',
    path: '/api/v1/staff/orders/:id/counter-payment',
    service: 'order',
    auth: 'bearer',
    limiter: 'general',
  },
  // Online payments (Phase 7). The webhook has no bearer token: its HMAC signature, checked by the
  // payment service over the raw body, is the credential. The gateway does not parse bodies.
  {
    method: 'get',
    path: '/api/v1/payments/orders/:orderId',
    service: 'payment',
    auth: 'bearer',
    limiter: 'general',
  },
  {
    method: 'post',
    path: '/api/v1/payments/orders/:orderId/retry',
    service: 'payment',
    auth: 'bearer',
    limiter: 'checkout',
  },
  {
    method: 'post',
    path: '/api/v1/payments/webhook',
    service: 'payment',
    auth: 'none',
    limiter: 'webhook',
  },
  // Admin analytics (Phase 8). The analytics service checks the admin role itself.
  ...['overview', 'peak-hours', 'top-items', 'wait-times', 'no-shows', 'status'].map(
    (name): GatewayRoute => ({
      method: 'get',
      path: `/api/v1/admin/analytics/${name}`,
      service: 'analytics',
      auth: 'bearer',
      limiter: 'general',
    }),
  ),
  // The public token screen: token numbers only, no sign-in.
  {
    method: 'get',
    path: '/api/v1/display/outlets/:outletId/tokens',
    service: 'order',
    auth: 'none',
    limiter: 'general',
  },
];
