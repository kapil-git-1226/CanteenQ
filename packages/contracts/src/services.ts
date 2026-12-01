/** Static service registry. Ports are internal container ports (planning.md section 2). */
export const SERVICES = {
  gateway: { name: 'api-gateway', port: 4000, database: null },
  auth: { name: 'auth-service', port: 4001, database: 'canteenq_auth' },
  catalog: { name: 'catalog-service', port: 4002, database: 'canteenq_catalog' },
  slot: { name: 'slot-service', port: 4003, database: 'canteenq_slots' },
  order: { name: 'order-service', port: 4004, database: 'canteenq_orders' },
  payment: { name: 'payment-service', port: 4005, database: 'canteenq_payments' },
  notification: { name: 'notification-service', port: 4006, database: null },
  analytics: { name: 'analytics-service', port: 4007, database: 'canteenq_analytics' },
} as const;

export type ServiceKey = keyof typeof SERVICES;
export type ServiceName = (typeof SERVICES)[ServiceKey]['name'];

/** Services that own a MongoDB database (six logical databases). */
export const DATABASE_OWNERS = (Object.keys(SERVICES) as ServiceKey[]).filter(
  (k) => SERVICES[k].database !== null,
);

export const HEADER_REQUEST_ID = 'x-request-id';
