import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger, maskUri } from '../src/index.js';

function capture() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  return { lines, destination };
}

describe('logger', () => {
  it('adds the service name and redacts secrets', () => {
    const { lines, destination } = capture();
    const log = createLogger({ service: 'test-service', destination });
    log.info(
      {
        req: { headers: { authorization: 'Bearer abc', cookie: 'rt=xyz' } },
        user: { password: 'hunter2', pickupCode: 'QR-SECRET' },
        password: 'top-level',
      },
      'hello',
    );
    const out = lines.join('');
    expect(out).toContain('"service":"test-service"');
    expect(out).not.toContain('Bearer abc');
    expect(out).not.toContain('rt=xyz');
    expect(out).not.toContain('hunter2');
    expect(out).not.toContain('QR-SECRET');
    expect(out).not.toContain('top-level');
    expect(out).toContain('[REDACTED]');
  });

  it('masks credentials in connection strings', () => {
    expect(maskUri('mongodb://user:p4ss@mongodb:27017/db?x=1')).toBe(
      'mongodb://user:***@mongodb:27017/db?x=1',
    );
    expect(maskUri('amqp://u:p@rabbitmq:5672/canteenq')).toBe(
      'amqp://u:***@rabbitmq:5672/canteenq',
    );
  });
});
