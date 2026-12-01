import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SERVICES, type Message, type ServiceKey } from '@canteenq/contracts';

const rootDir = join(import.meta.dirname, '..', '..', '..');

/** Reads the generated root `.env` (created by `npm run env:init`). */
export function loadRootEnv(): Record<string, string> {
  const path = join(rootDir, '.env');
  if (!existsSync(path)) throw new Error('.env missing: run `npm run env:init` and start Compose');
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m?.[1] !== undefined && m[2] !== undefined) out[m[1]] = m[2];
  }
  return out;
}

export const env = loadRootEnv();

const MONGO_HOST = process.env['MONGO_HOST'] ?? '127.0.0.1';
const RABBIT_HOST = process.env['RABBITMQ_HOST'] ?? '127.0.0.1';

export function need(key: string): string {
  const v = env[key];
  if (!v) throw new Error(`missing ${key} in .env`);
  return v;
}

export function dbNameOf(key: ServiceKey): string {
  const db = SERVICES[key].database;
  if (!db) throw new Error(`${key} owns no database`);
  return db;
}

/** Host-side URI. `directConnection=true` because the replica set advertises `mongodb:27017`. */
export function mongoUri(key: ServiceKey, authDb: string = dbNameOf(key)): string {
  const u = encodeURIComponent(need(`MONGO_${key.toUpperCase()}_USER`));
  const p = encodeURIComponent(need(`MONGO_${key.toUpperCase()}_PASSWORD`));
  return `mongodb://${u}:${p}@${MONGO_HOST}:27017/${authDb}?authSource=${authDb}&directConnection=true`;
}

export function mongoAnonymousUri(): string {
  return `mongodb://${MONGO_HOST}:27017/?directConnection=true`;
}

export function rabbitUrl(user: string, password: string): string {
  const vhost = encodeURIComponent(need('RABBITMQ_VHOST'));
  return `amqp://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${RABBIT_HOST}:5672/${vhost}`;
}

export function rabbitServiceUrl(svc: string): string {
  return rabbitUrl(
    need(`RABBITMQ_${svc.toUpperCase()}_USER`),
    need(`RABBITMQ_${svc.toUpperCase()}_PASSWORD`),
  );
}

export function rabbitAdminUrl(): string {
  return rabbitUrl(need('RABBITMQ_ADMIN_USER'), need('RABBITMQ_ADMIN_PASSWORD'));
}

export function smokeMessage(note = 'smoke', id: string = randomUUID()): Message {
  return {
    messageId: id,
    kind: 'event',
    type: 'system.smoke',
    version: 1,
    occurredAt: new Date().toISOString(),
    producer: 'integration-test',
    correlationId: id,
    aggregateId: id,
    aggregateVersion: 1,
    payload: { note },
  };
}

export const runId = (): string => randomUUID().replace(/-/g, '').slice(0, 10);
