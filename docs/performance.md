# Performance notes

Only measurements taken on this project, with the context needed to read them. Nothing here is a
production claim.

## Lunch-rush replay baseline

Run `npm run --silent replay:lunch-rush` after installing workspace dependencies. It prints
deterministic JSON and runs without Docker, credentials, or writes to application data.
The recorded run is in [lunch-rush-baseline.json](lunch-rush-baseline.json).

This is a **synthetic simulation**. It uses the slot service's actual grid and availability
functions with the default 15-minute window, 10-order cap, and 10-minute booking cutoff.
Each request takes the earliest eligible slot in the modeled noon-to-2 PM lunch period.
Three identical kitchen workers prepare orders in FIFO order once each order enters the
kitchen queue, 10 minutes before its pickup window. Preparation times and student arrival
offsets are fixed inputs. Handoff is immediate once both the food and the student are
present. The replay assumes successful checkout for accepted bookings and excludes stock
shortages, cancellations, and payment delays.

| Metric                                      |  Fixed capacity |
| ------------------------------------------- | --------------: |
| Requests                                    |             114 |
| Booked                                      |              80 |
| Unbooked within the lunch period            |              34 |
| Median and 90th-percentile pickup wait      | 32 min / 62 min |
| Pickups at or after the booked window ended |        63 of 80 |
| Pickups at or after 2 PM                    |        27 of 80 |

Pickup wait measures student arrival to handoff, with zero wait when the food is ready
on arrival. Percentiles use nearest rank over booked orders. The per-window report
distinguishes orders booked into a window from pickups that actually happened during it.

### Workload-aware comparison

Run `npm run --silent replay:lunch-rush:compare` for both policies. The [recorded
comparison](lunch-rush-comparison.json) uses the exact same 114 requests, prep times,
arrival offsets, and kitchen model. The fixed-capacity result matches the saved baseline.

The workload-aware policy checks eligible windows in order. For each candidate, it
forecasts completion with the existing FIFO kitchen model. It books the earliest window
where the new order and all existing bookings are forecast to be ready before their
respective windows end. The 10-order cap and 10-minute cutoff still apply. A request stays
unbooked if no window passes the check.

| Metric                              | Fixed capacity | Workload-aware |
| ----------------------------------- | -------------: | -------------: |
| Orders booked and ultimately served |             80 |             56 |
| Orders served before 2 PM           |             53 |             56 |
| Unbooked requests                   |             34 |             58 |
| Median pickup wait                  |         32 min |          4 min |
| 90th-percentile pickup wait         |         62 min |         11 min |
| Late pickups                        |       63 of 80 |        0 of 56 |

Wait percentiles use each policy's admitted orders. The forecaster has the same prep
durations as the simulated kitchen, so the perfect on-time rate describes this workload
under exact estimates.

### Live checkout recommendations

Checkout now highlights the earliest bookable slot on the selected day that the forecast
can fit around existing orders. The estimate uses current catalog prep times multiplied by
quantities and the outlet's pending, placed, accepted, and preparing orders. It assumes
one worker per order, a 10-minute prep lead, and conservatively counts the full prep time
for orders already preparing. Set `PICKUP_KITCHEN_WORKERS` for the order service to the
number of prep workers to model (3 by default in Compose).

Students can select any available window, including when a forecast times out, cannot
estimate an item, or finds no suitable window. The recommendation makes no reservation.
Checkout still checks the booking cutoff and reserves stock and a fixed-capacity slot
through the existing saga. The model should be calibrated against observed prep times
before using the estimates as a service target.

## Distributed load profile (Phase 10)

The load profile runs k6 in Docker against a seeded, disposable Compose project. It exercises
240 menu and slot reads, 50 simultaneous checkout attempts for a 10-place window, and
36 status writes across 12 pre-placed kitchen orders. Setup is outside the timed run.
The phase records asynchronous capacity failures separately from transport and HTTP failures.

The first run used Windows with Docker Desktop on an Intel Core i5-1240P, with 16 logical CPUs
and 7.60 GiB available to Docker. There was one replica per application service and one each
of MongoDB and RabbitMQ. The run used a new outlet, two dishes, 13 participating windows,
and 12 fixture orders for the kitchen. Its 352 measured HTTP requests took 17.1 seconds
across the run, or 20.57 requests per second, including settlement polling.
The disposable project used the previously built Phase 9 service images after a fresh Docker
build hit an npm install error. Phase 10 changes are confined to test tooling and documentation.

| HTTP workload              | p50       | p95       | p99       |
| -------------------------- | --------- | --------- | --------- |
| Menu and slot reads        | 57.64 ms  | 282.28 ms | 615.18 ms |
| Checkout submission        | 1.30 s    | 1.99 s    | 2.01 s    |
| Kitchen status writes      | 100.59 ms | 1.45 s    | 1.85 s    |
| All measured HTTP requests | 75.11 ms  | 1.57 s    | 1.97 s    |

All 50 requests were accepted for asynchronous processing. Exactly 10 orders placed with
distinct positive tokens and 40 failed for slot capacity. The slot settled with 10 booked
and 0 held. k6 reported 0 unexpected responses. Sampled container CPU peaked at 106% for
the gateway, 141% for slots, 91% for order, 110% for MongoDB, and 250% for RabbitMQ
(`docker stats` reports 100% per CPU core). These are sampled peaks across fixture setup and
load. The sampled RabbitMQ depth on the three business queues was zero at the scrape points.
The oldest pending outbox record reached four seconds. Scrapes can miss short queue peaks.

The run repeated with two slot, two catalog, and two order replicas sharing the same MongoDB
replica set and RabbitMQ broker. It used a new outlet and fresh fixture orders. It processed
347 measured HTTP requests at 29.61 requests per second over 11.7 seconds. The 50 attempts
again settled as 10 placed and 40 capacity failures, with zero unexpected responses.

| HTTP workload              | p50       | p95       | p99       |
| -------------------------- | --------- | --------- | --------- |
| Menu and slot reads        | 48.95 ms  | 212.63 ms | 579.55 ms |
| Checkout submission        | 546.95 ms | 985.56 ms | 1.00 s    |
| Kitchen status writes      | 136.22 ms | 258.09 ms | 615.26 ms |
| All measured HTTP requests | 66.17 ms  | 738.41 ms | 972.71 ms |

During the separate five-case checkout suite, the two slot replicas handled 54 and 55 successful
queue deliveries, the two catalog replicas handled 34 and 35, and the two order replicas handled
89 each. The run observed consumption on both copies of each service. These local samples are
warm runs on a shared laptop and include polling requests in throughput. More repetitions would
be required to attribute latency differences to replica count.

Verification also passed 15 gateway end-to-end tests, three browser role smoke tests, five
slot concurrency tests, 326 integration tests, and 18 fault tests across the in-process and
live-stack suites. The MongoDB probe survived dump and restore, and the restart probe
confirmed both a MongoDB document and a durable RabbitMQ delivery survived restarting their
containers.

The instrumented repeat passed all 554 service unit and integration tests. It measured
93.12% line coverage, 89.95% branch coverage, and 91.02% function coverage across service
and domain modules. Line coverage exceeded the roadmap's 70% target.

See the [distributed testing runbook](runbooks/distributed-testing.md) for reproduction.

## Frontend and observability (Phase 9)

A Lighthouse 12.8.2 run against the production build's sign-in page on the local Compose stack
used headless Chrome and the default simulated mobile profile. The final scores were
**87 performance, 100 accessibility, and 96 best practices**. The accessibility recheck passed
color contrast after the dark-mode form links were updated. The earlier Lighthouse run logged the
expected HTTP 401 from the anonymous session-restore request. The performance score fell short of
the roadmap's 90 target on this run.

The entry JavaScript bundle was 676 kB minified and 216 kB gzip, rounded from Vite's build report.
The Phase 8 audit measured 1,116 kB minified and 334 kB gzip for that bundle. The admin analytics
route now loads its own chunk on demand. These numbers describe the entry bundle alone.

The Chrome smoke test checked the student home at 360, 768, and 1280 pixels, used the keyboard to
move focus to main content, and opened the offline fallback from a signed-in order route after the
frontend server was stopped. The fallback displayed the dated public preview. The service worker's
cache contained only that preview and its two offline assets.

The local observability profile reported all nine scrape targets healthy. A successful checkout
produced 29 spans across seven services, including the gateway and both slot and inventory
confirmations. Prometheus also showed service-unavailable alerts while the application targets
were down. See the [observability runbook](runbooks/observability.md).

## Analytics queries: with and without their index (Phase 8)

How it was measured: `npm run analytics:explain` runs MongoDB's own
`explain("executionStats")` for each dashboard query twice, once with the hint `{ $natural: 1 }` (a
forced collection scan, standing for "no index") and once hinted to the index. It does not change
the database. The two indexes under test:

- `orderFacts.outlet_date_status` on `{ outletId: 1, serviceDate: 1, status: 1 }`
- `slotFacts.outlet_date` on `{ outletId: 1, serviceDate: 1 }`

Context: developer laptop (Windows 11, Docker Desktop), MongoDB single-node replica set from
`compose.yaml`, one run, nothing else deliberately idle or busy. Dataset: the labelled synthetic
history from `npm run seed:analytics`: 1,795 order facts and 900 slot facts, one outlet
(`main-canteen`), service dates 2026-11-04 to 2026-12-03.

| Query                                                  | Range       | Plan            | docs examined | keys examined | returned |   time |
| ------------------------------------------------------ | ----------- | --------------- | ------------: | ------------: | -------: | -----: |
| Daily orders and money (overview, joins payment facts) | 30 days     | collection scan |         2,397 |           602 |    1,795 | 255 ms |
|                                                        |             | with index      |         2,397 |         2,397 |    1,795 |  59 ms |
| Top items by units                                     | 30 days     | collection scan |         1,795 |             0 |    1,645 |  55 ms |
|                                                        |             | with index      |         1,719 |         1,746 |    1,645 |  29 ms |
| Top items by units                                     | last 7 days | collection scan |         1,795 |             0 |      404 |   5 ms |
|                                                        |             | with index      |           420 |           426 |      404 |   7 ms |
| Slot utilization                                       | 30 days     | collection scan |           900 |             0 |        1 |  35 ms |
|                                                        |             | with index      |           900 |           900 |        1 |   4 ms |

What this does and does not show:

- The index changes the plan from a collection scan to an index scan in every case. For the
  seven-day window it cuts the documents read from 1,795 to 420, which is what scales: a window that
  is a small part of a long history reads only that part.
- The 30-day queries cover the whole dataset, so the index cannot reduce the documents read there.
  The time differences in those rows are a single run each and are noisy; the first row's join with
  payment facts is why it examines more documents than it returns.
- On the seven-day query the measured times (5 ms and 7 ms) are within noise at this size. The
  document counts, not the milliseconds, are the finding.
- These are one-off measurements on a small synthetic dataset. They are not a load test, and no
  throughput or latency target is claimed (that is Phase 10).

To reproduce: `npm run seed:analytics` then `npm run analytics:explain`.
