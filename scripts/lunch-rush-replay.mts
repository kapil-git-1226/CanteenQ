import assert from 'node:assert/strict';
import { forecastKitchen } from '../services/order-service/src/domain/pickup-forecast.js';
import { buildSlotGrid, unavailableReason } from '../services/slot-service/src/domain/slot-grid.js';
import { SLOT_CONFIG_DEFAULTS } from '../services/slot-service/src/models/slot-config.model.js';

const MINUTE = 60_000;
const DAY = '2030-06-10';
const at = (time: string) => Date.parse(`${DAY}T${time}:00Z`);

const scenario = {
  id: 'synthetic-lunch-rush-v1',
  lunchStarts: '12:00',
  lunchEnds: '14:00',
  kitchenWorkers: 3,
  prepLeadMinutes: 10,
  prepMinutes: [3, 5, 7, 9, 12],
  arrivalOffsetsMinutes: [0, 2, 4, 6, 8],
  demand: [
    { starts: '11:40', requests: 16, spacingSeconds: 40 },
    { starts: '11:55', requests: 42, spacingSeconds: 25 },
    { starts: '12:20', requests: 36, spacingSeconds: 35 },
    { starts: '13:00', requests: 20, spacingSeconds: 45 },
  ],
} as const;

const { durationMins, defaultCapacity, cutoffMins } = SLOT_CONFIG_DEFAULTS;
const buildWindows = () =>
  buildSlotGrid(scenario.lunchStarts, scenario.lunchEnds, durationMins).map(
    ({ startTime, endTime }) => ({
      startTime,
      endTime,
      startsAt: new Date(at(startTime)),
      endsAt: at(endTime),
      capacity: defaultCapacity,
      status: 'open' as const,
      held: 0,
      booked: 0,
    }),
  );

const requests = scenario.demand
  .flatMap(({ starts, requests, spacingSeconds }) =>
    Array.from({ length: requests }, (_, index) => at(starts) + index * spacingSeconds * 1000),
  )
  .sort((a, b) => a - b)
  .map((requestedAt, index) => ({
    requestedAt,
    prepMinutes: scenario.prepMinutes[index % scenario.prepMinutes.length]!,
    arrivalOffsetMinutes:
      scenario.arrivalOffsetsMinutes[
        Math.floor(index / scenario.prepMinutes.length) % scenario.arrivalOffsetsMinutes.length
      ]!,
  }));

type Window = ReturnType<typeof buildWindows>[number];
type Request = (typeof requests)[number];
type Policy = 'fixed-capacity' | 'workload-aware';

function assign(request: Request, window: Window) {
  return {
    ...request,
    window,
    prepReleaseAt: Math.max(
      request.requestedAt,
      window.startsAt.getTime() - scenario.prepLeadMinutes * MINUTE,
    ),
    arrivesAt: window.startsAt.getTime() + request.arrivalOffsetMinutes * MINUTE,
  };
}

type Booking = ReturnType<typeof assign>;

// FIFO kitchen with identical parallel workers. Each job occupies a worker for its full prep time.
function runKitchen(booked: readonly Booking[]) {
  return forecastKitchen(booked, scenario.kitchenWorkers).map((order) => ({
    ...order,
    pickedUpAt: Math.max(order.arrivesAt, order.readyAt),
  }));
}

function replay(policy: Policy) {
  const windows = buildWindows();
  const booked: Booking[] = [];
  for (const request of requests) {
    for (const window of windows) {
      if (unavailableReason(window, true, cutoffMins, new Date(request.requestedAt)) !== null) {
        continue;
      }
      const candidate = assign(request, window);
      // Forecast prep completion for the new order and protect every existing booking.
      if (
        policy === 'workload-aware' &&
        runKitchen([...booked, candidate]).some((order) => order.readyAt >= order.window.endsAt)
      ) {
        continue;
      }
      window.booked += 1;
      booked.push(candidate);
      break;
    }
  }
  return summarize(policy, windows, runKitchen(booked));
}

function summarize(policy: Policy, windows: Window[], completed: ReturnType<typeof runKitchen>) {
  const waits = completed
    .map((order) => (order.pickedUpAt - order.arrivesAt) / MINUTE)
    .sort((a, b) => a - b);
  function percentile(p: number): number | null {
    return waits[Math.ceil(p * waits.length) - 1] ?? null;
  }

  const byWindow = windows.map((window) => {
    const assigned = completed.filter((order) => order.window === window);
    return {
      window: `${window.startTime}–${window.endTime}`,
      booked: window.booked,
      pickedUpWithinBookedWindow: assigned.filter((order) => order.pickedUpAt < window.endsAt)
        .length,
      pickupsDuringWindow: completed.filter(
        (order) =>
          order.pickedUpAt >= window.startsAt.getTime() && order.pickedUpAt < window.endsAt,
      ).length,
    };
  });

  const pickedUpAfterLunch = completed.filter(
    (order) => order.pickedUpAt >= at(scenario.lunchEnds),
  ).length;
  assert(windows.every((window) => window.booked <= window.capacity));
  assert(
    completed.every(
      (order) => order.requestedAt < order.window.startsAt.getTime() - cutoffMins * MINUTE,
    ),
  );
  assert.equal(
    byWindow.reduce((total, window) => total + window.booked, 0),
    completed.length,
  );
  assert.equal(
    byWindow.reduce((total, window) => total + window.pickupsDuringWindow, 0) + pickedUpAfterLunch,
    completed.length,
  );

  return {
    evidence: 'simulation',
    policy,
    scenario,
    scheduling: SLOT_CONFIG_DEFAULTS,
    totals: {
      requests: requests.length,
      booked: completed.length,
      unbooked: requests.length - completed.length,
      pickupWaitMinutes: { median: percentile(0.5), p90: percentile(0.9) },
      latePickups: completed.filter((order) => order.pickedUpAt >= order.window.endsAt).length,
      pickedUpAfterLunch,
    },
    byWindow,
  };
}

const fixedCapacity = replay('fixed-capacity');
const output = process.argv.includes('--compare')
  ? { fixedCapacity, workloadAware: replay('workload-aware') }
  : fixedCapacity;
console.log(JSON.stringify(output, null, 2));
