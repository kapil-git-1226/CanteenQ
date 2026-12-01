import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATABASE_OWNERS, SERVICES, SERVICE_QUEUES } from '@canteenq/contracts';
import { describe, expect, it } from 'vitest';
import { env } from './helpers/env.js';

const root = join(import.meta.dirname, '..', '..');

describe('generated configuration matches the contracts', () => {
  it('has credentials for every database owner and broker user', () => {
    for (const k of DATABASE_OWNERS) {
      expect(env[`MONGO_${k.toUpperCase()}_USER`], k).toBeTruthy();
      expect(env[`MONGO_${k.toUpperCase()}_PASSWORD`], k).toBeTruthy();
    }
    for (const k of Object.keys(SERVICE_QUEUES)) {
      expect(env[`RABBITMQ_${k.toUpperCase()}_USER`], k).toBeTruthy();
      expect(env[`RABBITMQ_${k.toUpperCase()}_PASSWORD`], k).toBeTruthy();
    }
  });

  it('mongo bootstrap provisions exactly the six contract databases', () => {
    const text = readFileSync(join(root, 'infrastructure', 'mongodb', 'bootstrap.js'), 'utf8');
    for (const k of DATABASE_OWNERS) expect(text).toContain(`'${SERVICES[k].database}'`);
    expect(DATABASE_OWNERS).toHaveLength(6);
  });

  it('gateway and notification own no Mongo credentials', () => {
    expect(env['MONGO_GATEWAY_USER']).toBeUndefined();
    expect(env['MONGO_NOTIFICATION_USER']).toBeUndefined();
    expect(env['RABBITMQ_GATEWAY_USER']).toBeUndefined();
  });

  it('RabbitMQ permissions are scoped per service in definitions.json', () => {
    const defs = JSON.parse(
      readFileSync(join(root, 'infrastructure', 'rabbitmq', 'definitions.json'), 'utf8'),
    ) as {
      vhosts: { name: string }[];
      permissions: { user: string; configure: string; vhost: string }[];
    };
    expect(defs.vhosts.map((v) => v.name)).toContain('canteenq');
    const order = defs.permissions.find((p) => p.user === env['RABBITMQ_ORDER_USER']);
    expect(order?.vhost).toBe('canteenq');
    expect(order?.configure).toContain('order\\.');
    expect(order?.configure).not.toContain('slot\\.');
  });
});
