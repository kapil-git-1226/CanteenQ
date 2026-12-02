import {
  HEADER_REQUEST_ID,
  SERVICE_SCOPES,
  outletDtoSchema,
  type OutletDto,
} from '@canteenq/contracts';
import { signServiceToken, type PrivateKey } from '@canteenq/http-common';
import type { Logger } from '@canteenq/logger';
import type { SlotConfigRepository } from '../repositories/slot-config.repository.js';

/** Where outlet snapshots come from. The catalog is the owner; tests substitute a fake. */
export interface OutletSource {
  /** Returns null when the outlet does not exist. Throws when the lookup cannot be completed. */
  fetchOutlet(outletId: string): Promise<OutletDto | null>;
}

export interface CatalogClientOptions {
  catalogUrl: string;
  privateKey: PrivateKey;
  issuer: string;
  audience?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/** Bounded internal lookup of a catalog outlet, signed with this service's own key. */
export class CatalogClient implements OutletSource {
  constructor(private readonly o: CatalogClientOptions) {}

  async fetchOutlet(outletId: string): Promise<OutletDto | null> {
    const token = await signServiceToken(
      { issuer: this.o.issuer, privateKey: this.o.privateKey },
      this.o.audience ?? 'catalog-service',
      SERVICE_SCOPES.catalogRead,
    );
    const res = await (this.o.fetchImpl ?? fetch)(
      new URL(`/internal/outlets/${encodeURIComponent(outletId)}`, this.o.catalogUrl),
      {
        headers: { 'x-service-token': token, [HEADER_REQUEST_ID]: `slot-projection-${outletId}` },
        signal: AbortSignal.timeout(this.o.timeoutMs ?? 2_000),
      },
    );
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`catalog outlet lookup failed: HTTP ${res.status}`);
    const body = (await res.json()) as { data?: unknown };
    return outletDtoSchema.parse(body.data);
  }
}

export type RefreshResult = 'created' | 'updated' | 'stale' | 'missing';

/**
 * Keeps this service's copy of outlet hours, timezone and active flag in step with the catalog.
 * The `outlet.updated` event is only a trigger: the snapshot is always fetched, so a delayed or
 * reordered event can never apply stale data (the stored version only moves forward).
 */
export class OutletProjectionService {
  constructor(
    private readonly source: OutletSource,
    private readonly configs: SlotConfigRepository,
    private readonly logger: Logger,
  ) {}

  async refresh(outletId: string): Promise<RefreshResult> {
    const outlet = await this.source.fetchOutlet(outletId);
    if (!outlet) {
      this.logger.warn({ outletId }, 'outlet not found in catalog, projection unchanged');
      return 'missing';
    }
    return this.configs.applyProjection({
      outletId: outlet.id,
      openTime: outlet.openTime,
      closeTime: outlet.closeTime,
      timezone: outlet.timezone,
      active: outlet.active,
      configVersion: outlet.configVersion,
    });
  }

  /** Startup reconciliation: refetch every outlet already known, repairing any missed event. */
  async reconcileKnown(): Promise<{ checked: number; failed: number }> {
    const known = await this.configs.listAll();
    let failed = 0;
    for (const config of known) {
      try {
        await this.refresh(config._id);
      } catch (err) {
        failed += 1;
        this.logger.warn(
          { outletId: config._id, err: (err as Error).message },
          'outlet reconcile failed',
        );
      }
    }
    return { checked: known.length, failed };
  }
}
