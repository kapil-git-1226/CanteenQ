import {
  HEADER_REQUEST_ID,
  SERVICE_SCOPES,
  slotDtoSchema,
  type SlotDto,
} from '@canteenq/contracts';
import { outgoingTraceHeaders, signServiceToken, type PrivateKey } from '@canteenq/http-common';

/** Where slot snapshots come from. The slot service owns them; tests substitute a fake. */
export interface SlotSource {
  /** Returns null when the slot does not exist. Throws when the lookup cannot be completed. */
  getSlot(slotId: string, requestId: string): Promise<SlotDto | null>;
}

export interface SlotClientOptions {
  slotUrl: string;
  privateKey: PrivateKey;
  issuer: string;
  audience?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Bounded read of one slot, authenticated with a short-lived service token. It is used before a
 * checkout is created, to fail fast and to size the deadline. It is advisory: the reservation
 * command is the authoritative check.
 */
export class SlotClient implements SlotSource {
  constructor(private readonly o: SlotClientOptions) {}

  async getSlot(slotId: string, requestId: string): Promise<SlotDto | null> {
    const token = await signServiceToken(
      { issuer: this.o.issuer, privateKey: this.o.privateKey },
      this.o.audience ?? 'slot-service',
      SERVICE_SCOPES.slotRead,
    );
    const res = await (this.o.fetchImpl ?? fetch)(
      new URL(`/internal/slots/${encodeURIComponent(slotId)}`, this.o.slotUrl),
      {
        headers: {
          'x-service-token': token,
          [HEADER_REQUEST_ID]: requestId,
          ...outgoingTraceHeaders(),
        },
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 2_000),
      },
    );
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`slot lookup failed: HTTP ${res.status}`);
    const body = (await res.json()) as { data?: unknown };
    return slotDtoSchema.parse(body.data);
  }
}
