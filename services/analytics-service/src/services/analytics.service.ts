import { ANALYTICS_TIMEZONE, rangeDays, type AnalyticsQuery } from '@canteenq/contracts';
import type {
  AnalyticsRepository,
  Filter,
  TimingRow,
} from '../repositories/analytics.repository.js';

export interface Meta {
  outletId: string | null;
  from: string;
  to: string;
  timezone: string;
  data: 'all' | 'real' | 'demo';
  /** True when the numbers include the labelled synthetic demo history. */
  containsDemoData: boolean;
  generatedAt: string;
}

const MIN = 60_000;
const minutes = (ms: number | null | undefined): number | null =>
  ms === null || ms === undefined ? null : Math.round((ms / MIN) * 10) / 10;
const ratio = (num: number, den: number): number | null =>
  den > 0 ? Math.round((num / den) * 1000) / 1000 : null;

/** The calendar date in the canteen's time zone. Service dates are local dates (planning section 4). */
export function localDate(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ANALYTICS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

const addDays = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** How many of each ISO weekday (1 = Monday) fall in the range, for "average per day" figures. */
export function weekdayCounts(from: string, to: string): Record<number, number> {
  const out: Record<number, number> = {};
  for (let i = 0; i < rangeDays(from, to); i += 1) {
    const iso = new Date(`${addDays(from, i)}T00:00:00Z`).getUTCDay() || 7;
    out[iso] = (out[iso] ?? 0) + 1;
  }
  return out;
}

const summarise = (row: TimingRow | undefined, key: 'lead' | 'prep' | 'wait') => ({
  avgMinutes: minutes(row?.[`${key}Ms`]),
  samples: row?.[`${key}Samples`] ?? 0,
});

/**
 * Turns aggregated facts into the numbers section 9 defines. Nothing here invents a figure: an
 * average with no samples is `null`, and revenue is money received minus money returned, never
 * the gross value of orders.
 */
export class AnalyticsService {
  constructor(
    private readonly repo: AnalyticsRepository,
    private readonly defaultRangeDays: number,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  /** Apply the default window and return the repository filter plus the response metadata. */
  private async scope(q: AnalyticsQuery): Promise<{ f: Filter; meta: Meta }> {
    const to = q.to ?? localDate(this.clock());
    const from = q.from ?? addDays(to, -(this.defaultRangeDays - 1));
    const f: Filter = { outletId: q.outletId, from, to, data: q.data };
    const containsDemoData = q.data !== 'real' && (await this.repo.countDemo(f)) > 0;
    return {
      f,
      meta: {
        outletId: q.outletId ?? null,
        from,
        to,
        timezone: ANALYTICS_TIMEZONE,
        data: q.data,
        containsDemoData,
        generatedAt: this.clock().toISOString(),
      },
    };
  }

  async overview(q: AnalyticsQuery) {
    const { f, meta } = await this.scope(q);
    const [statuses, daily, slots, timings] = await Promise.all([
      this.repo.statusCounts(f),
      this.repo.dailyMoney(f),
      this.repo.slotUtilization(f),
      this.repo.timings(f),
    ]);
    const n = (s: string) => statuses.find((x) => x._id === s)?.n ?? 0;
    const sum = (
      k: 'orders' | 'onlineCapturedPaise' | 'onlineRefundedPaise' | 'counterRecordedPaise',
    ) => daily.reduce((t, d) => t + d[k], 0);
    const online = sum('onlineCapturedPaise');
    const refunded = sum('onlineRefundedPaise');
    const counter = sum('counterRecordedPaise');
    const noShow = n('NO_SHOW');
    const pickedUp = n('PICKED_UP');
    return {
      meta,
      totals: {
        orders: sum('orders'),
        active: n('PLACED') + n('ACCEPTED') + n('PREPARING') + n('READY'),
        pickedUp,
        noShow,
        cancelled: n('CANCELLED'),
        failed: n('FAILED'),
      },
      revenue: {
        onlineCapturedPaise: online,
        onlineRefundedPaise: refunded,
        counterRecordedPaise: counter,
        netPaise: online - refunded + counter,
        basis:
          'Online payments captured minus refunds, plus counter payments recorded at pickup. Not the gross value of orders.',
      },
      noShowRate: ratio(noShow, noShow + pickedUp),
      utilization: {
        bookedSlots: slots.booked,
        capacity: slots.capacity,
        ratio: ratio(slots.booked, slots.capacity),
        slots: slots.slots,
        note: 'Booked places over capacity. Places of orders cancelled before the cutoff are released, so this is a lower bound of historical demand.',
      },
      timing: {
        collected: timings.overall?.collected ?? 0,
        lead: summarise(timings.overall, 'lead'),
        prep: summarise(timings.overall, 'prep'),
        wait: summarise(timings.overall, 'wait'),
      },
      daily: this.fillDays(meta, daily).map((d) => ({
        date: d.date,
        orders: d.orders,
        revenuePaise: d.onlineCapturedPaise - d.onlineRefundedPaise + d.counterRecordedPaise,
      })),
    };
  }

  /** Every day of the range, so a quiet day shows as zero rather than vanishing from a chart. */
  private fillDays(
    meta: Meta,
    rows: Array<{
      _id: string;
      orders: number;
      onlineCapturedPaise: number;
      onlineRefundedPaise: number;
      counterRecordedPaise: number;
    }>,
  ) {
    const byDate = new Map(rows.map((r) => [r._id, r]));
    return Array.from({ length: rangeDays(meta.from, meta.to) }, (_, i) => {
      const date = addDays(meta.from, i);
      const r = byDate.get(date);
      return {
        date,
        orders: r?.orders ?? 0,
        onlineCapturedPaise: r?.onlineCapturedPaise ?? 0,
        onlineRefundedPaise: r?.onlineRefundedPaise ?? 0,
        counterRecordedPaise: r?.counterRecordedPaise ?? 0,
      };
    });
  }

  /** Local weekday and hour of the pickup window, with the simple average per matching day. */
  async peakHours(q: AnalyticsQuery) {
    const { f, meta } = await this.scope(q);
    const rows = await this.repo.peakHours(f);
    const days = weekdayCounts(meta.from, meta.to);
    const cells = rows.map((r) => ({
      weekday: r.weekday,
      hour: r.hour,
      orders: r.orders,
      avgPerDay: Math.round((r.orders / (days[r.weekday] ?? 1)) * 100) / 100,
    }));
    return {
      meta,
      cells,
      weekdayDays: days,
      busiest: [...cells].sort((a, b) => b.orders - a.orders).slice(0, 5),
      basis:
        'Orders per local weekday and hour of the pickup window. avgPerDay divides by the number of such weekdays in the range, a plain historical average and not a forecast.',
    };
  }

  async topItems(q: AnalyticsQuery) {
    const { f, meta } = await this.scope(q);
    const rows = await this.repo.topItems(f, q.limit);
    return {
      meta,
      items: rows.map((r) => ({
        menuItemId: r._id,
        name: r.name,
        units: r.units,
        revenuePaise: r.revenuePaise,
      })),
    };
  }

  async waitTimes(q: AnalyticsQuery) {
    const { f, meta } = await this.scope(q);
    const t = await this.repo.timings(f);
    const lead = summarise(t.overall, 'lead');
    const prep = summarise(t.overall, 'prep');
    const wait = summarise(t.overall, 'wait');
    return {
      meta,
      collected: t.overall?.collected ?? 0,
      lead,
      prep,
      wait: {
        ...wait,
        coverage: ratio(wait.samples, t.overall?.collected ?? 0),
        note: 'Measured only for orders whose student recorded an arrival. Without a recorded check-in no wait is reported.',
      },
      daily: t.daily.map((d) => ({
        date: d._id,
        collected: d.collected,
        wait: summarise(d, 'wait'),
        lead: summarise(d, 'lead'),
        prep: summarise(d, 'prep'),
      })),
    };
  }

  async noShows(q: AnalyticsQuery) {
    const { f, meta } = await this.scope(q);
    const rows = await this.repo.noShows(f);
    const noShow = rows.reduce((t, r) => t + r.noShow, 0);
    const pickedUp = rows.reduce((t, r) => t + r.pickedUp, 0);
    return {
      meta,
      totals: {
        noShow,
        pickedUp,
        rate: ratio(noShow, noShow + pickedUp),
        wasteUnits: rows.reduce((t, r) => t + r.noShowUnits, 0),
        wasteValuePaise: rows.reduce((t, r) => t + r.noShowValuePaise, 0),
      },
      daily: rows.map((r) => ({
        date: r._id,
        noShow: r.noShow,
        pickedUp: r.pickedUp,
        rate: ratio(r.noShow, r.noShow + r.pickedUp),
      })),
      wasteNote:
        'Units and value of prepared orders that were never collected. A proxy for food waste, not a measured waste figure.',
    };
  }

  /** How fresh the projection is, for the dashboard. */
  async status() {
    const [state, counts] = await Promise.all([
      this.repo.projectionState(),
      this.repo.factCounts(),
    ]);
    return {
      lastUpdatedAt: state?.lastAppliedAt?.toISOString() ?? null,
      lastEventAt: state?.lastEventOccurredAt?.toISOString() ?? null,
      lastProcessingDelayMs: state?.lastProcessingDelayMs ?? null,
      eventsApplied: state?.applied ?? 0,
      staleIgnored: state?.staleIgnored ?? 0,
      orders: counts,
      containsDemoData: counts.demo > 0,
    };
  }
}
