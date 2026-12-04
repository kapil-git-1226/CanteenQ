import { api } from '../../lib/api';
import type {
  Filters,
  NoShows,
  Overview,
  PeakHours,
  ProjectionStatus,
  TopItems,
  WaitTimes,
} from './types';

const params = (f: Filters, extra: Record<string, string | number> = {}) => ({
  from: f.from,
  to: f.to,
  data: f.data,
  ...(f.outletId ? { outletId: f.outletId } : {}),
  ...extra,
});

async function read<T>(path: string, query: object, signal?: AbortSignal): Promise<T> {
  const res = await api.get<{ data: T }>(`/admin/analytics/${path}`, {
    params: query,
    ...(signal ? { signal } : {}),
  });
  return res.data.data;
}

export const getOverview = (f: Filters, s?: AbortSignal) =>
  read<Overview>('overview', params(f), s);
export const getPeakHours = (f: Filters, s?: AbortSignal) =>
  read<PeakHours>('peak-hours', params(f), s);
export const getTopItems = (f: Filters, s?: AbortSignal) =>
  read<TopItems>('top-items', params(f, { limit: 8 }), s);
export const getWaitTimes = (f: Filters, s?: AbortSignal) =>
  read<WaitTimes>('wait-times', params(f), s);
export const getNoShows = (f: Filters, s?: AbortSignal) => read<NoShows>('no-shows', params(f), s);
export const getStatus = (s?: AbortSignal) => read<ProjectionStatus>('status', {}, s);
