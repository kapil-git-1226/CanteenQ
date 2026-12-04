import { motion, useReducedMotion } from 'framer-motion';
import type { ReactNode } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatPrice } from '../catalog/types';
import {
  WEEKDAYS,
  formatHour,
  type NoShows,
  type Overview,
  type PeakHours,
  type TopItems,
  type WaitTimes,
} from './types';

/** The palette from the design tokens (planning section 10). */
const C = {
  maroon: '#7A1F2B',
  saffron: '#D98E04',
  olive: '#4F6F3A',
  terracotta: '#C4572F',
  line: '#E8DFD2',
};
const AXIS = { fontSize: 12, fill: '#6B625B' };
const shortDate = (d: string) => d.slice(5);

/** A card that fades and scales in when scrolled into view, once. Plain with reduced motion. */
export function ChartCard({
  title,
  note,
  children,
  empty,
}: {
  title: string;
  note?: string;
  children: ReactNode;
  /** When set, replaces the chart with an explanation instead of an empty plot. */
  empty?: string | null;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.section
      aria-label={title}
      className="card space-y-3 p-4"
      initial={reduce ? false : { opacity: 0, scale: 0.97 }}
      whileInView={reduce ? undefined : { opacity: 1, scale: 1 }}
      viewport={{ once: true }}
      transition={{ duration: 0.3, ease: 'easeOut' }}
    >
      <h2 className="text-xl">{title}</h2>
      {empty ? <p className="py-8 text-center text-ink-soft">{empty}</p> : children}
      {note && <p className="text-xs text-ink-soft">{note}</p>}
    </motion.section>
  );
}

const Frame = ({ children }: { children: ReactNode }) => (
  <div className="h-64 w-full">
    <ResponsiveContainer width="100%" height="100%">
      {children as never}
    </ResponsiveContainer>
  </div>
);

export function DailyChart({ data }: { data: Overview['daily'] }) {
  return (
    <Frame>
      <ComposedChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <CartesianGrid stroke={C.line} vertical={false} />
        <XAxis dataKey="date" tickFormatter={shortDate} tick={AXIS} interval="preserveStartEnd" />
        <YAxis yAxisId="o" allowDecimals={false} tick={AXIS} width={32} />
        <YAxis
          yAxisId="r"
          orientation="right"
          tickFormatter={(v: number) => `₹${Math.round(v / 100)}`}
          tick={AXIS}
          width={52}
        />
        <Tooltip
          formatter={(v: number, name: string) => (name === 'Revenue' ? formatPrice(v) : String(v))}
        />
        <Bar yAxisId="o" dataKey="orders" name="Orders" fill={C.maroon} radius={[4, 4, 0, 0]} />
        <Line
          yAxisId="r"
          dataKey="revenuePaise"
          name="Revenue"
          stroke={C.saffron}
          strokeWidth={2}
          dot={false}
        />
      </ComposedChart>
    </Frame>
  );
}

/** Orders by local hour, summed over the weekdays in the range. */
export function HourChart({ cells }: { cells: PeakHours['cells'] }) {
  const byHour = new Map<number, number>();
  for (const c of cells) byHour.set(c.hour, (byHour.get(c.hour) ?? 0) + c.orders);
  const data = [...byHour.entries()]
    .sort(([a], [b]) => a - b)
    .map(([hour, orders]) => ({ hour: formatHour(hour), orders }));
  return (
    <Frame>
      <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <CartesianGrid stroke={C.line} vertical={false} />
        <XAxis dataKey="hour" tick={AXIS} />
        <YAxis allowDecimals={false} tick={AXIS} width={32} />
        <Tooltip />
        <Bar dataKey="orders" name="Orders" fill={C.saffron} radius={[4, 4, 0, 0]} />
      </BarChart>
    </Frame>
  );
}

/** Weekday by hour. Darker means more orders; each cell also states its number for everyone. */
export function Heatmap({ cells }: { cells: PeakHours['cells'] }) {
  const max = Math.max(1, ...cells.map((c) => c.orders));
  const hours = [...new Set(cells.map((c) => c.hour))].sort((a, b) => a - b);
  const at = (weekday: number, hour: number) =>
    cells.find((c) => c.weekday === weekday && c.hour === hour);
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-1 text-center text-xs">
        <caption className="sr-only">Orders by weekday and hour of the pickup window</caption>
        <thead>
          <tr>
            <th scope="col" />
            {hours.map((h) => (
              <th key={h} scope="col" className="font-normal text-ink-soft">
                {formatHour(h)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {WEEKDAYS.map((name, i) => (
            <tr key={name}>
              <th scope="row" className="pr-2 text-left font-normal text-ink-soft">
                {name}
              </th>
              {hours.map((h) => {
                const cell = at(i + 1, h);
                const orders = cell?.orders ?? 0;
                return (
                  <td
                    key={h}
                    title={`${name} ${formatHour(h)}: ${orders} orders${cell ? `, about ${cell.avgPerDay} a day` : ''}`}
                    className="h-7 min-w-7 rounded"
                    style={{
                      background: orders === 0 ? 'transparent' : C.maroon,
                      opacity: orders === 0 ? 1 : 0.15 + 0.85 * (orders / max),
                      color: orders / max > 0.5 ? '#fff' : 'inherit',
                    }}
                  >
                    {orders === 0 ? '' : orders}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ItemsChart({ items }: { items: TopItems['items'] }) {
  const data = items.map((i) => ({ name: i.name ?? i.menuItemId, units: i.units }));
  return (
    <div style={{ height: Math.max(180, data.length * 36 + 24) }} className="w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16, top: 4 }}>
          <CartesianGrid stroke={C.line} horizontal={false} />
          <XAxis type="number" allowDecimals={false} tick={AXIS} />
          <YAxis type="category" dataKey="name" width={120} tick={AXIS} />
          <Tooltip />
          <Bar dataKey="units" name="Units" fill={C.olive} radius={[0, 4, 4, 0]} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Average physical wait per day. Days without a recorded arrival are gaps, not zeros. */
export function WaitChart({ daily }: { daily: WaitTimes['daily'] }) {
  const data = daily.map((d) => ({
    date: d.date,
    wait: d.wait.avgMinutes,
    samples: d.wait.samples,
  }));
  return (
    <Frame>
      <LineChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <CartesianGrid stroke={C.line} vertical={false} />
        <XAxis dataKey="date" tickFormatter={shortDate} tick={AXIS} interval="preserveStartEnd" />
        <YAxis tick={AXIS} width={32} unit="m" />
        <Tooltip
          formatter={(v, _n, p) =>
            v === null || v === undefined
              ? 'no recorded arrivals'
              : `${String(v)} min (${(p as { payload?: { samples: number } }).payload?.samples ?? 0} samples)`
          }
        />
        <Line
          dataKey="wait"
          name="Wait"
          stroke={C.terracotta}
          strokeWidth={2}
          connectNulls={false}
          dot={{ r: 3 }}
        />
      </LineChart>
    </Frame>
  );
}

export function NoShowChart({ daily }: { daily: NoShows['daily'] }) {
  const data = daily.map((d) => ({
    date: d.date,
    rate: d.rate === null ? null : Math.round(d.rate * 1000) / 10,
    noShow: d.noShow,
  }));
  return (
    <Frame>
      <BarChart data={data} margin={{ left: 0, right: 8, top: 8 }}>
        <CartesianGrid stroke={C.line} vertical={false} />
        <XAxis dataKey="date" tickFormatter={shortDate} tick={AXIS} interval="preserveStartEnd" />
        <YAxis tick={AXIS} width={36} unit="%" />
        <Tooltip
          formatter={(v, _n, p) =>
            v === null || v === undefined
              ? 'no collected or missed orders'
              : `${String(v)}% (${(p as { payload?: { noShow: number } }).payload?.noShow ?? 0} missed)`
          }
        />
        <Bar dataKey="rate" name="No-show rate" fill={C.terracotta} radius={[4, 4, 0, 0]} />
      </BarChart>
    </Frame>
  );
}
