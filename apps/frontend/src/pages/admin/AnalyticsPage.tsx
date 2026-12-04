import { motion, useReducedMotion } from 'framer-motion';
import { useMemo, useState } from 'react';
import { Button } from '../../components/ui/Button';
import {
  ChartCard,
  DailyChart,
  Heatmap,
  HourChart,
  ItemsChart,
  NoShowChart,
  WaitChart,
} from '../../features/analytics/Charts';
import { StatCard } from '../../features/analytics/StatCard';
import { useDashboard } from '../../features/analytics/hooks';
import {
  daysAgo,
  formatHour,
  todayLocal,
  WEEKDAYS,
  type DataChoice,
  type Filters,
} from '../../features/analytics/types';
import { useOutlets } from '../../features/catalog/hooks';
import { formatPrice } from '../../features/catalog/types';
import { staggerContainer } from '../../lib/motion';

const RANGES = [
  { label: 'Last 7 days', days: 7 },
  { label: 'Last 30 days', days: 30 },
  { label: 'Last 90 days', days: 90 },
] as const;

const percent = (r: number | null): number | null =>
  r === null ? null : Math.round(r * 1000) / 10;

/** "3 min ago", from an ISO instant. Coarse on purpose: this is a freshness hint, not a clock. */
function ago(iso: string | null, now = Date.now()): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}

export function AnalyticsPage() {
  const reduce = useReducedMotion();
  const { outlets } = useOutlets();
  const [outletId, setOutletId] = useState<string | null>(null);
  const [rangeDays, setRangeDays] = useState<number>(30);
  const [data, setData] = useState<DataChoice>('all');
  const filters = useMemo<Filters>(() => {
    const to = todayLocal();
    return { outletId, from: daysAgo(to, rangeDays - 1), to, data };
  }, [outletId, rangeDays, data]);
  const { status, data: d, error, reload } = useDashboard(filters);

  return (
    <section aria-labelledby="analytics-heading" className="space-y-6">
      <div className="space-y-2">
        <h1 id="analytics-heading" className="text-4xl">
          Analytics
        </h1>
        <div className="double-rule max-w-xs" aria-hidden />
      </div>

      <form
        aria-label="Filters"
        className="card flex flex-wrap items-end gap-3 p-4"
        onSubmit={(e) => e.preventDefault()}
      >
        <label className="space-y-1 text-sm">
          <span className="text-ink-soft">Outlet</span>
          <select
            className="block min-h-[44px] rounded-control border border-line bg-paper px-3"
            value={outletId ?? ''}
            onChange={(e) => setOutletId(e.target.value || null)}
          >
            <option value="">All outlets</option>
            {outlets.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-ink-soft">Period</span>
          <select
            className="block min-h-[44px] rounded-control border border-line bg-paper px-3"
            value={rangeDays}
            onChange={(e) => setRangeDays(Number(e.target.value))}
          >
            {RANGES.map((r) => (
              <option key={r.days} value={r.days}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-ink-soft">Data</span>
          <select
            className="block min-h-[44px] rounded-control border border-line bg-paper px-3"
            value={data}
            onChange={(e) => setData(e.target.value as DataChoice)}
          >
            <option value="all">Real and demo</option>
            <option value="real">Real orders only</option>
            <option value="demo">Demo data only</option>
          </select>
        </label>
        <Button type="button" variant="secondary" onClick={reload}>
          Refresh
        </Button>
      </form>

      {error && (
        <div role="alert" className="card space-y-2 p-4 text-terracotta">
          <p>{d ? `Could not refresh: ${error}. Showing the last numbers loaded.` : error}</p>
          {!d && <Button onClick={reload}>Try again</Button>}
        </div>
      )}

      {status === 'loading' && !d && (
        <div role="status" aria-label="Loading analytics" className="space-y-4">
          <div className="skeleton h-24 w-full" />
          <div className="skeleton h-64 w-full" />
        </div>
      )}

      {d && (
        <>
          {d.overview.meta.containsDemoData && (
            <p role="note" className="card border-saffron p-3 text-sm">
              <strong>Includes demo data.</strong> Part of what you see is synthetic history
              generated for the demo, not measured from real orders. Choose “Real orders only” to
              leave it out.
            </p>
          )}
          <p className="text-sm text-ink-soft" data-testid="freshness">
            {d.status.lastUpdatedAt
              ? `Last event applied ${ago(d.status.lastUpdatedAt)}`
              : 'No live events projected yet'}
            {d.status.lastProcessingDelayMs !== null &&
              `, ${Math.round(d.status.lastProcessingDelayMs / 100) / 10}s after it happened`}
            . {d.status.orders.real} real and {d.status.orders.demo} demo orders held. Figures
            update from events and may trail the kitchen by a few seconds.
          </p>

          <motion.div
            className="grid grid-cols-2 gap-3 lg:grid-cols-3"
            variants={staggerContainer}
            initial={reduce ? false : 'hidden'}
            animate="show"
          >
            <StatCard
              label="Orders"
              value={d.overview.totals.orders}
              hint="Placed, not cancelled"
            />
            <StatCard
              label="Collected"
              value={d.overview.totals.pickedUp}
              hint={`${d.overview.totals.active} still active`}
            />
            <StatCard
              label="Net revenue"
              value={d.overview.revenue.netPaise}
              format={(n) => formatPrice(n)}
              hint="Online received minus refunds, plus counter payments"
            />
            <StatCard
              label="No-show rate"
              value={percent(d.overview.noShowRate)}
              format={(n) => `${n}%`}
              hint={`${d.overview.totals.noShow} missed of ${d.overview.totals.noShow + d.overview.totals.pickedUp} resolved`}
            />
            <StatCard
              label="Slot utilization"
              value={percent(d.overview.utilization.ratio)}
              format={(n) => `${n}%`}
              hint={`${d.overview.utilization.bookedSlots} of ${d.overview.utilization.capacity} places`}
            />
            <StatCard
              label="Physical wait"
              value={d.overview.timing.wait.avgMinutes}
              format={(n) => `${n} min`}
              hint={
                d.overview.timing.wait.samples > 0
                  ? `From ${d.overview.timing.wait.samples} recorded arrivals`
                  : 'No student recorded an arrival'
              }
            />
          </motion.div>

          <div className="grid gap-4 lg:grid-cols-2">
            <ChartCard
              title="Orders and revenue per day"
              note={d.overview.revenue.basis}
              empty={d.overview.totals.orders === 0 ? 'No orders in this period.' : null}
            >
              <DailyChart data={d.overview.daily} />
            </ChartCard>

            <ChartCard
              title="Peak hours"
              note={d.peak.basis}
              empty={d.peak.cells.length === 0 ? 'No orders in this period.' : null}
            >
              <HourChart cells={d.peak.cells} />
              <Heatmap cells={d.peak.cells} />
              {d.peak.busiest[0] && (
                <p className="text-sm">
                  Busiest: {WEEKDAYS[d.peak.busiest[0].weekday - 1]} around{' '}
                  {formatHour(d.peak.busiest[0].hour)}, about {d.peak.busiest[0].avgPerDay} orders
                  each time.
                </p>
              )}
            </ChartCard>

            <ChartCard
              title="Top items"
              empty={d.items.items.length === 0 ? 'No items sold in this period.' : null}
            >
              <ItemsChart items={d.items.items} />
            </ChartCard>

            <ChartCard
              title="Physical wait at collection"
              note={d.wait.wait.note}
              empty={
                d.wait.wait.samples === 0
                  ? 'No wait to report: no collected order in this period had a recorded arrival.'
                  : null
              }
            >
              <WaitChart daily={d.wait.daily} />
              <p className="text-sm text-ink-soft">
                {d.wait.wait.samples} of {d.wait.collected} collected orders had a recorded arrival.
                Average time from order to collection:{' '}
                {d.wait.lead.avgMinutes === null ? 'no data' : `${d.wait.lead.avgMinutes} min`};
                preparation:{' '}
                {d.wait.prep.avgMinutes === null ? 'no data' : `${d.wait.prep.avgMinutes} min`}.
              </p>
            </ChartCard>

            <ChartCard
              title="No-shows"
              note={d.noShows.wasteNote}
              empty={
                d.noShows.totals.noShow + d.noShows.totals.pickedUp === 0
                  ? 'No collected or missed orders in this period.'
                  : null
              }
            >
              <NoShowChart daily={d.noShows.daily} />
              <p className="text-sm text-ink-soft">
                {d.noShows.totals.wasteUnits} prepared units (
                {formatPrice(d.noShows.totals.wasteValuePaise)}) were never collected.
              </p>
            </ChartCard>
          </div>
        </>
      )}
    </section>
  );
}
