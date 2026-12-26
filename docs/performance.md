# Performance notes

Only measurements taken on this project, with the context needed to read them. Nothing here is a
production claim.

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
