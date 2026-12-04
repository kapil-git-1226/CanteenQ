# ADR 0013: Event-driven operational analytics

Status: accepted (Phase 8). Builds on ADR 0003 (messaging) and ADR 0010 (reliability).

## Context

The admin needs to see orders, revenue, peak hours, popular items, waits and no-shows. Planning
section 9 sets the definitions and two rules: analytics never reads another service's database, and
no number may be invented (no physical wait without a recorded check-in, no gross order value
passed off as revenue).

## Decisions

**Facts built from events, owned by analytics.** `orderFacts`, `slotFacts` and `paymentFacts` live in
`canteenq_analytics`. The service consumes order lifecycle, `slot.updated` and payment
`captured`/`refunded` events from `analytics.events.v1`. It stores no user id or name.

**Order events carry what analytics needs, additively.** The order snapshot gained optional fields
(`slotStartsAt`, `paymentMethod`, `paymentStatus`, `createdAt`, `checkInAt`, `history`), still
contract v1. Timestamps (placed, accepted, preparing, ready, picked up, no-show) come from the
order's own history. The same builder (`orderSnapshot`) produces the live events and the rebuild
snapshots, so the two cannot drift apart.

**Version-guarded, order-independent writes.** An order or slot fact is written by one atomic
pipeline update that keeps the stored value when its `version` is the same or newer. So a repeated
event, a reordered event and a concurrent delivery of the same order all end in one fact at the
highest version, with no application-level lock. Payment facts are monotone instead: a capture sets
the amount, a refund only raises the refunded total, so a refund arriving before its capture, or a
smaller refund arriving late, cannot corrupt the totals. The inbox still dedups messages, as
everywhere else.

**Metric definitions (section 9), as implemented.**

| Metric        | Definition                                                                                                                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Orders        | reached `PLACED` and were not cancelled                                                                                                                                                                                |
| Revenue       | online captured minus online refunded, plus counter payments recorded for collected orders. Never gross order value. Counter revenue is recognised at pickup, because that is when the payment is known to be recorded |
| Lead time     | collected minus created                                                                                                                                                                                                |
| Preparation   | ready minus preparing, only where both exist                                                                                                                                                                           |
| Physical wait | collected minus the student's recorded check-in, **only** for orders that have one; the sample count is reported, and a day or period with none shows "no data", not 0                                                 |
| No-show rate  | no-shows over (no-shows + collected)                                                                                                                                                                                   |
| Waste         | units and value of no-show orders, labelled a proxy                                                                                                                                                                    |
| Utilization   | booked places over capacity from slot facts, a lower bound of historical demand because cancellation before the cutoff releases a place                                                                                |
| Peak hours    | orders by local (Asia/Kolkata) weekday and hour of the pickup window, grouped in the database with the time zone, never in UTC                                                                                         |
| Expected load | orders per weekday-hour divided by how many such weekdays the range contains. A plain average, no forecast                                                                                                             |

**Real versus demo data.** `seed:analytics` generates 30 days of deterministic synthetic history as
the same domain events the services publish and projects it through the same code. Every fact it
makes carries `synthetic: true`. Responses say `containsDemoData`, the dashboard shows a banner, and
the admin can ask for `real` or `demo` data only. Seeding never changes the freshness record and is
idempotent (it removes its own previous facts first, and the same seed gives the same history).

**Freshness is shown, not hidden.** A one-row `projectionState` records when the last live event was
applied and how long after it happened. The dashboard prints it. Lag is "last event applied N ago,
M seconds after it happened", not a queue-depth estimate: with no traffic, an old timestamp is
normal and says so.

**Rebuild from the owners.** Each owner exposes a paginated internal snapshot
(`/internal/snapshots/{orders,slots,payments}`, scope `snapshot:read`, service token). The rebuild
applies them through the same guarded writes, so it can run beside the live consumer and can never
lower a fact. It checkpoints per kind and resumes. `--reset` first deletes real facts (optionally
for one outlet) to repair drift; demo facts survive. Owner snapshots include only states that have
a lifecycle event, so transient checkout states (pending, compensating, cancel pending) are not
projected by either path.

**Indexes, measured.** `docs/performance.md` records `explain("executionStats")` with and without
the supporting indexes, taken by `npm run analytics:explain`, which hints a collection scan or the
index and does not alter the database.

## Consequences

- Analytics is eventually consistent. It can trail the kitchen by seconds, and the page says so.
- A missed event is repaired by a rebuild, not by reading another service's database.
- Payment facts store captured and refunded totals, not individual refund records; partial refunds
  are not distinguished (none exist yet).

## Limits

- Counter revenue for an order that is paid at the counter and then not collected is not counted.
- One outlet's slot capacity changes after booking appear only when the slot service publishes
  `slot.updated`.
- Aggregations run on demand with no cache; the bounded 92-day range and the indexes keep them
  cheap at this scale. They were not load-tested (Phase 10).
