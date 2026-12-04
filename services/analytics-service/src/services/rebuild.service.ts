import {
  HEADER_REQUEST_ID,
  SERVICE_SCOPES,
  orderSnapshotSchema,
  type OrderSnapshot,
} from '@canteenq/contracts';
import { signServiceToken, type PrivateKey } from '@canteenq/http-common';
import { z } from 'zod';
import {
  CheckpointModel,
  OrderFactModel,
  PaymentFactModel,
  SlotFactModel,
} from '../models/facts.model.js';
import type { ProjectorService, SlotSnapshot } from './projector.service.js';

export interface Page<T> {
  items: T[];
  /** Cursor of the next page, or null on the last one. */
  next: string | null;
}

export interface PaymentSnapshot {
  orderId: string;
  outletId: string;
  attemptId: string;
  capturedPaise: number;
  refundedPaise: number;
}

/** Where owner snapshots come from: the owners' internal APIs in production, a fake in tests. */
export interface SnapshotSource {
  orders(after: string | null, limit: number): Promise<Page<OrderSnapshot>>;
  slots(after: string | null, limit: number): Promise<Page<SlotSnapshot>>;
  payments(after: string | null, limit: number): Promise<Page<PaymentSnapshot>>;
}

const slotSchema = z.object({
  slotId: z.string(),
  outletId: z.string(),
  serviceDate: z.string(),
  capacity: z.number().int(),
  held: z.number().int(),
  booked: z.number().int(),
  status: z.string(),
  version: z.number().int(),
});
const paymentSchema = z.object({
  orderId: z.string(),
  outletId: z.string(),
  attemptId: z.string(),
  capturedPaise: z.number().int(),
  refundedPaise: z.number().int(),
});

export interface HttpSourceOptions {
  urls: { order: string; slot: string; payment: string };
  privateKey: PrivateKey;
  issuer: string;
  fetchImpl?: typeof fetch;
}

/** Reads each owner's paginated, versioned snapshots with a short-lived service token. */
export class HttpSnapshotSource implements SnapshotSource {
  constructor(private readonly o: HttpSourceOptions) {}

  private async page<T>(
    base: string,
    audience: string,
    path: string,
    schema: z.ZodType<T>,
    after: string | null,
    limit: number,
  ): Promise<Page<T>> {
    const token = await signServiceToken(
      { issuer: this.o.issuer, privateKey: this.o.privateKey },
      audience,
      SERVICE_SCOPES.snapshotRead,
    );
    const url = new URL(path, base);
    url.searchParams.set('limit', String(limit));
    if (after) url.searchParams.set('after', after);
    const res = await (this.o.fetchImpl ?? fetch)(url, {
      headers: { 'x-service-token': token, [HEADER_REQUEST_ID]: crypto.randomUUID() },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`${audience} snapshots failed: HTTP ${res.status}`);
    const body = (await res.json()) as { data?: unknown; meta?: { next?: string | null } };
    return {
      items: z.array(schema).parse(body.data),
      next: body.meta?.next ?? null,
    };
  }

  orders(after: string | null, limit: number) {
    return this.page(
      this.o.urls.order,
      'order-service',
      '/internal/snapshots/orders',
      orderSnapshotSchema,
      after,
      limit,
    );
  }
  slots(after: string | null, limit: number) {
    return this.page(
      this.o.urls.slot,
      'slot-service',
      '/internal/snapshots/slots',
      slotSchema,
      after,
      limit,
    );
  }
  payments(after: string | null, limit: number) {
    return this.page(
      this.o.urls.payment,
      'payment-service',
      '/internal/snapshots/payments',
      paymentSchema,
      after,
      limit,
    );
  }
}

export interface RebuildReport {
  orders: { read: number; applied: number };
  slots: { read: number; applied: number };
  payments: { read: number; applied: number };
}

type Kind = 'orders' | 'slots' | 'payments';

/**
 * Rebuilds the projection from the owners' snapshots (planning section 9). It applies them through
 * the same version-guarded writes as live events, so it can run beside the consumer without ever
 * lowering a fact, and it resumes from a checkpoint if interrupted. `reset` first removes the real
 * (non-synthetic) facts, which is how drift or a missed event is repaired.
 */
export class RebuildService {
  constructor(
    private readonly source: SnapshotSource,
    private readonly projector: ProjectorService,
    private readonly clock: () => Date = () => new Date(),
    private readonly pageSize = 200,
  ) {}

  async run(
    opts: { reset?: boolean; resume?: boolean; outletId?: string } = {},
  ): Promise<RebuildReport> {
    if (opts.reset) {
      // Scoped to one outlet when asked, so repairing one canteen never touches another's facts.
      const scope = { synthetic: false, ...(opts.outletId ? { outletId: opts.outletId } : {}) };
      await Promise.all([
        OrderFactModel.deleteMany(scope),
        SlotFactModel.deleteMany(scope),
        PaymentFactModel.deleteMany(scope),
        CheckpointModel.deleteMany({}),
      ]);
    }
    const report: RebuildReport = {
      orders: { read: 0, applied: 0 },
      slots: { read: 0, applied: 0 },
      payments: { read: 0, applied: 0 },
    };
    for (const kind of ['orders', 'slots', 'payments'] as const) {
      await this.pass(kind, report[kind], opts.resume ?? false);
    }
    return report;
  }

  private async pass(kind: Kind, tally: { read: number; applied: number }, resume: boolean) {
    const cp = resume ? await CheckpointModel.findById(kind).lean() : null;
    if (cp?.completedAt) return;
    let after = cp?.after ?? null;
    for (;;) {
      const page = await this.fetch(kind, after);
      for (const item of page.items) {
        tally.read += 1;
        if ((await this.apply(kind, item)) === 'applied') tally.applied += 1;
      }
      after = page.next;
      await CheckpointModel.updateOne(
        { _id: kind },
        {
          $set: {
            after,
            updatedAt: this.clock(),
            completedAt: after === null ? this.clock() : null,
          },
        },
        { upsert: true },
      );
      if (after === null) return;
    }
  }

  private fetch(kind: Kind, after: string | null): Promise<Page<unknown>> {
    if (kind === 'orders') return this.source.orders(after, this.pageSize);
    if (kind === 'slots') return this.source.slots(after, this.pageSize);
    return this.source.payments(after, this.pageSize);
  }

  private async apply(kind: Kind, item: unknown): Promise<'applied' | 'stale'> {
    if (kind === 'orders') {
      return (await this.projector.applyOrder(item as OrderSnapshot)) === 'applied'
        ? 'applied'
        : 'stale';
    }
    if (kind === 'slots') {
      return (await this.projector.applySlot(item as SlotSnapshot)) === 'applied'
        ? 'applied'
        : 'stale';
    }
    const p = item as PaymentSnapshot;
    const captured = await this.projector.applyCaptured({
      orderId: p.orderId,
      attemptId: p.attemptId,
      outletId: p.outletId,
      amountPaise: p.capturedPaise,
    });
    const refunded =
      p.refundedPaise > 0
        ? await this.projector.applyRefunded({ orderId: p.orderId, amountPaise: p.refundedPaise })
        : 'stale';
    return captured === 'applied' || refunded === 'applied' ? 'applied' : 'stale';
  }
}
