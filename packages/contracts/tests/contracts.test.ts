import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DATABASE_OWNERS,
  ERROR_CODES,
  HTTP_STATUS_BY_CODE,
  RETRY_DELAYS_MS,
  SERVICES,
  apiErrorSchema,
  parseMessage,
} from '../src/index.js';

const validSmoke = () => ({
  messageId: randomUUID(),
  kind: 'event',
  type: 'system.smoke',
  version: 1,
  occurredAt: new Date().toISOString(),
  producer: 'order-service',
  correlationId: 'c-1',
  aggregateId: 'a-1',
  aggregateVersion: 1,
  payload: { note: 'hello' },
});

describe('message envelope', () => {
  it('accepts a valid message', () => {
    expect(parseMessage(validSmoke()).type).toBe('system.smoke');
  });

  it('rejects an unknown type', () => {
    expect(() => parseMessage({ ...validSmoke(), type: 'nope.nope' })).toThrow();
  });

  it('rejects a non-uuid messageId', () => {
    expect(() => parseMessage({ ...validSmoke(), messageId: 'abc' })).toThrow();
  });

  it('rejects a non-UTC occurredAt', () => {
    expect(() =>
      parseMessage({ ...validSmoke(), occurredAt: '2026-01-01T00:00:00+05:30' }),
    ).toThrow();
  });

  it('rejects an invalid payload', () => {
    expect(() => parseMessage({ ...validSmoke(), payload: { note: 5 } })).toThrow();
  });
});

describe('service registry', () => {
  it('has eight services with unique ports 4000-4007', () => {
    const ports = Object.values(SERVICES).map((s) => s.port);
    expect(new Set(ports).size).toBe(8);
    expect(Math.min(...ports)).toBe(4000);
    expect(Math.max(...ports)).toBe(4007);
  });

  it('has exactly six database owners with distinct databases', () => {
    expect(DATABASE_OWNERS).toHaveLength(6);
    const dbs = DATABASE_OWNERS.map((k) => SERVICES[k].database);
    expect(new Set(dbs).size).toBe(6);
  });
});

describe('error contract', () => {
  it('maps every code to an HTTP status', () => {
    for (const code of ERROR_CODES) expect(HTTP_STATUS_BY_CODE[code]).toBeGreaterThanOrEqual(400);
  });

  it('validates the error envelope', () => {
    expect(
      apiErrorSchema.safeParse({
        success: false,
        error: { code: 'NOT_FOUND', message: 'x' },
        requestId: 'r',
      }).success,
    ).toBe(true);
  });

  it('retry delays are bounded and increasing', () => {
    expect([...RETRY_DELAYS_MS]).toEqual([1000, 5000, 30000, 120000, 600000]);
  });
});
