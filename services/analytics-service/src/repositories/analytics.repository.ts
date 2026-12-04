import { ANALYTICS_TIMEZONE } from '@canteenq/contracts';
import type { PipelineStage } from 'mongoose';
import { DEMAND_FILTER } from '../domain/facts.js';
import {
  OrderFactModel,
  ProjectionStateModel,
  SlotFactModel,
  type ProjectionState,
} from '../models/facts.model.js';

export interface Filter {
  outletId?: string | undefined;
  from: string;
  to: string;
  data: 'all' | 'real' | 'demo';
}

const syntheticMatch = (data: Filter['data']): Record<string, unknown> =>
  data === 'real' ? { synthetic: false } : data === 'demo' ? { synthetic: true } : {};

/** Orders of one outlet (or all) in a service-date range, honouring the real/demo choice. */
export const baseMatch = (f: Filter): Record<string, unknown> => ({
  serviceDate: { $gte: f.from, $lte: f.to },
  ...(f.outletId ? { outletId: f.outletId } : {}),
  ...syntheticMatch(f.data),
});

const ms = (later: string, earlier: string) => ({ $subtract: [later, earlier] });
const sumIf = (cond: unknown, value: unknown = 1) => ({ $sum: { $cond: [cond, value, 0] } });

/** Per-day orders and money, the pipeline behind the overview chart. Exported for the explain CLI. */
export function dailyMoneyPipeline(f: Filter): PipelineStage[] {
  const counter = {
    $and: [
      { $eq: ['$status', 'PICKED_UP'] },
      { $eq: ['$paymentMethod', 'PAY_AT_COUNTER'] },
      { $eq: ['$paymentStatus', 'PAID_AT_COUNTER'] },
    ],
  };
  return [
    { $match: baseMatch(f) },
    {
      $lookup: { from: 'paymentFacts', localField: 'orderId', foreignField: 'orderId', as: 'pay' },
    },
    {
      $group: {
        _id: '$serviceDate',
        orders: sumIf({
          $and: [{ $ne: ['$placedAt', null] }, { $ne: ['$status', 'CANCELLED'] }],
        }),
        onlineCapturedPaise: { $sum: { $sum: '$pay.capturedPaise' } },
        onlineRefundedPaise: { $sum: { $sum: '$pay.refundedPaise' } },
        counterRecordedPaise: sumIf(counter, { $ifNull: ['$totalPaise', 0] }),
      },
    },
    { $sort: { _id: 1 } },
  ];
}

/** Items by units sold, the pipeline behind the top-items chart. Exported for the explain CLI. */
export function topItemsPipeline(f: Filter, limit: number): PipelineStage[] {
  return [
    { $match: { ...baseMatch(f), ...DEMAND_FILTER } },
    { $unwind: '$items' },
    {
      $group: {
        _id: '$items.menuItemId',
        name: { $max: '$items.name' },
        units: { $sum: '$items.qty' },
        revenuePaise: {
          $sum: { $multiply: ['$items.qty', { $ifNull: ['$items.pricePaise', 0] }] },
        },
      },
    },
    { $sort: { units: -1, _id: 1 } },
    { $limit: limit },
  ];
}

export interface DailyMoney {
  _id: string;
  orders: number;
  onlineCapturedPaise: number;
  onlineRefundedPaise: number;
  counterRecordedPaise: number;
}

export class AnalyticsRepository {
  statusCounts(f: Filter): Promise<Array<{ _id: string; n: number }>> {
    return OrderFactModel.aggregate<{ _id: string; n: number }>([
      { $match: baseMatch(f) },
      { $group: { _id: '$status', n: { $sum: 1 } } },
    ]).exec();
  }

  dailyMoney(f: Filter): Promise<DailyMoney[]> {
    return OrderFactModel.aggregate<DailyMoney>(dailyMoneyPipeline(f)).exec();
  }

  async slotUtilization(f: Filter): Promise<{ booked: number; capacity: number; slots: number }> {
    const [row] = await SlotFactModel.aggregate<{
      booked: number;
      capacity: number;
      slots: number;
    }>([
      {
        $match: {
          serviceDate: { $gte: f.from, $lte: f.to },
          ...(f.outletId ? { outletId: f.outletId } : {}),
          ...syntheticMatch(f.data),
        },
      },
      {
        $group: {
          _id: null,
          booked: { $sum: '$booked' },
          capacity: { $sum: '$capacity' },
          slots: { $sum: 1 },
        },
      },
    ]).exec();
    return row ?? { booked: 0, capacity: 0, slots: 0 };
  }

  /** Orders per local weekday and hour of the pickup window (Asia/Kolkata, not the server's zone). */
  peakHours(f: Filter): Promise<Array<{ weekday: number; hour: number; orders: number }>> {
    return OrderFactModel.aggregate<{ weekday: number; hour: number; orders: number }>([
      { $match: { ...baseMatch(f), ...DEMAND_FILTER, slotStartsAt: { $ne: null } } },
      {
        $group: {
          _id: {
            weekday: { $isoDayOfWeek: { date: '$slotStartsAt', timezone: ANALYTICS_TIMEZONE } },
            hour: { $hour: { date: '$slotStartsAt', timezone: ANALYTICS_TIMEZONE } },
          },
          orders: { $sum: 1 },
        },
      },
      {
        $project: { _id: 0, weekday: '$_id.weekday', hour: '$_id.hour', orders: 1 },
      },
      { $sort: { weekday: 1, hour: 1 } },
    ]).exec();
  }

  topItems(
    f: Filter,
    limit: number,
  ): Promise<Array<{ _id: string; name: string | null; units: number; revenuePaise: number }>> {
    return OrderFactModel.aggregate<{
      _id: string;
      name: string | null;
      units: number;
      revenuePaise: number;
    }>(topItemsPipeline(f, limit)).exec();
  }

  /**
   * Lead time, preparation time and physical wait for collected orders. Each average ignores
   * orders that lack the timestamps it needs, and reports how many it used: a missing check-in is
   * never turned into a wait.
   */
  async timings(f: Filter): Promise<{
    overall: TimingRow | undefined;
    daily: Array<TimingRow & { _id: string }>;
  }> {
    const group = (id: unknown) => ({
      $group: {
        _id: id,
        collected: { $sum: 1 },
        leadMs: { $avg: '$leadMs' },
        leadSamples: sumIf({ $ne: ['$leadMs', null] }),
        prepMs: { $avg: '$prepMs' },
        prepSamples: sumIf({ $ne: ['$prepMs', null] }),
        waitMs: { $avg: '$waitMs' },
        waitSamples: sumIf({ $ne: ['$waitMs', null] }),
      },
    });
    const [res] = await OrderFactModel.aggregate<{
      overall: TimingRow[];
      daily: Array<TimingRow & { _id: string }>;
    }>([
      { $match: { ...baseMatch(f), status: 'PICKED_UP', pickedUpAt: { $ne: null } } },
      {
        $project: {
          serviceDate: 1,
          leadMs: {
            $cond: [{ $ne: ['$createdAt', null] }, ms('$pickedUpAt', '$createdAt'), null],
          },
          prepMs: {
            $cond: [
              { $and: [{ $ne: ['$preparingAt', null] }, { $ne: ['$readyAt', null] }] },
              ms('$readyAt', '$preparingAt'),
              null,
            ],
          },
          waitMs: {
            $cond: [
              {
                $and: [{ $ne: ['$checkInAt', null] }, { $gte: ['$pickedUpAt', '$checkInAt'] }],
              },
              ms('$pickedUpAt', '$checkInAt'),
              null,
            ],
          },
        },
      },
      {
        $facet: {
          overall: [group(null)],
          daily: [group('$serviceDate'), { $sort: { _id: 1 } }],
        },
      },
    ]).exec();
    return { overall: res?.overall[0], daily: res?.daily ?? [] };
  }

  /** Collected versus missed orders per day, plus the prepared food that was never collected. */
  noShows(f: Filter): Promise<
    Array<{
      _id: string;
      noShow: number;
      pickedUp: number;
      noShowUnits: number;
      noShowValuePaise: number;
    }>
  > {
    return OrderFactModel.aggregate<{
      _id: string;
      noShow: number;
      pickedUp: number;
      noShowUnits: number;
      noShowValuePaise: number;
    }>([
      { $match: { ...baseMatch(f), status: { $in: ['NO_SHOW', 'PICKED_UP'] } } },
      {
        $group: {
          _id: '$serviceDate',
          noShow: sumIf({ $eq: ['$status', 'NO_SHOW'] }),
          pickedUp: sumIf({ $eq: ['$status', 'PICKED_UP'] }),
          noShowUnits: sumIf({ $eq: ['$status', 'NO_SHOW'] }, { $sum: '$items.qty' }),
          noShowValuePaise: sumIf({ $eq: ['$status', 'NO_SHOW'] }, { $ifNull: ['$totalPaise', 0] }),
        },
      },
      { $sort: { _id: 1 } },
    ]).exec();
  }

  countDemo(f: Filter): Promise<number> {
    return OrderFactModel.countDocuments({ ...baseMatch({ ...f, data: 'demo' }) }).exec();
  }

  projectionState(): Promise<ProjectionState | null> {
    return ProjectionStateModel.findById('projection').lean<ProjectionState>().exec();
  }

  async factCounts(): Promise<{ real: number; demo: number }> {
    const [real, demo] = await Promise.all([
      OrderFactModel.countDocuments({ synthetic: false }).exec(),
      OrderFactModel.countDocuments({ synthetic: true }).exec(),
    ]);
    return { real, demo };
  }
}

export interface TimingRow {
  collected: number;
  leadMs: number | null;
  leadSamples: number;
  prepMs: number | null;
  prepSamples: number;
  waitMs: number | null;
  waitSamples: number;
}
