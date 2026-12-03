# ADR 0010: Messaging reliability and recovery hardening

Status: accepted (Phase 5). Source: planning.md sections 5, 6 and 12 and the Phase 5 scope. The outbox,
inbox, retry ladder, DLQ topology and saga recovery worker already existed from Phases 0 to 4; this
phase adds the operator tooling, the limits and the proof that they converge.

## Decisions

**Retry jitter.** The ladder stays 1s, 5s, 30s, 2min, 10min. A failed delivery is republished to the
retry queue with a per-message expiry of 80% to 100% of the step, so a burst of failures does not
return as one wave. The retry queue's own TTL stays the upper bound, because RabbitMQ applies the
smaller of queue and message TTL. The lower bound is deliberate: a queue only expires from its head,
so a long expiry at the head would hold back shorter ones behind it.

**Audited DLQ replay.** `npm run dlq -- depth|list|replay` (code in `packages/messaging/src/dlq.ts`).
Replay republishes through the retry exchange to the original queue with the original `messageId`,
retry count reset to 0, `x-replay-count` incremented, and `x-replayed-by` and `x-replayed-at` set. The
order is: confirmed republish, audit document (`dlqAudit` in the owning service's database), then
remove the DLQ copy. If any step fails the copy stays in the DLQ, so a message is never lost; the
worst case is a duplicate, which the consumer's inbox already absorbs. `--actor` is mandatory, and
`--id` replays one message. The tool never decides whether replay is safe; the runbook does, and
payment side effects are excluded.

**Backlog admission.** The order service refuses new checkouts with 503 when more than
`OUTBOX_MAX_PENDING` (2000) events are waiting to be sent or the oldest has waited longer than
`OUTBOX_MAX_AGE_MS` (120s). Below the limits, checkouts are accepted as pending while the broker is
down, because the order, saga and first command commit in one local transaction. The check comes after
the idempotency lookup, so a retry of an order that was already accepted is still answered. The order
service's `/health/ready` reports a broker outage as `degraded`, not `down`. Catalog and slot only
consume, so for them it stays `down`.

**Events with no subscriber are not failures.** Publishing is mandatory, so an event that no queue
receives comes back as unroutable. Until the notification and analytics services exist, nothing is
bound to `order.confirmed`, `order.failed` and `order.cancelled`. The relay used to retry those
forever, which left hundreds of pending rows and would have tripped backlog admission. It now marks an
unroutable event on the events exchange as sent (counter `outbox_unrouted_events_total`). An unroutable
command stays pending and is retried, because it means its owner is missing. Consequence, accepted: an
event published while nobody listens is not stored for a consumer that appears later; consumers
reconcile from the owner's API (planning.md section 6).

**Visibility, not heroics.** `SagaWatchdog` never changes state. Every `SAGA_WATCHDOG_INTERVAL_MS` it
sets the gauges `saga_active`, `saga_stale`, `saga_needs_review` and `outbox_*`, and logs an `ALERT:`
error when a saga is still active `SAGA_STALE_MS` (15 min, past the 10 minute deadline) after it
started or has given up (`NEEDS_REVIEW`). Recovery stays with the existing recovery worker.

**Metrics.** A small in-process registry (`metrics` in `packages/messaging`) counts consumed messages
by queue and result (`ok`, `retry`, `dead_letter`, `invalid_dead_letter`, `requeued`), outbox publishes
and failures, inbox duplicates, DLQ replays and refused checkouts, and holds gauges for backlog, oldest
pending age, DLQ depth and saga health. Services expose a JSON snapshot at `/health/metrics`. The
gateway proxies only listed routes, so it is reachable on the private network only. Labels are queue
names and result codes, never order or user ids. Phase 9 replaces this with Prometheus and traces.

## What the fault tests prove

In process (`npm run test:faults`, real MongoDB and RabbitMQ, service containers stopped): a restarted
service graph finishes a saga from database state alone; a restarted recovery worker re-sends with the
same operation id; a stock reply that overtakes the slot reply is ignored and the saga still completes;
one confirmation failing after the other succeeded releases both and fails the order with no token; an
expired hold compensates; compensation nobody acknowledges becomes `NEEDS_REVIEW`, the watchdog reports
it, and late acknowledgements resolve it; a stale saga is reported; a stored but unsent command is sent
by a new relay; an unreachable broker leaves records pending; an unroutable message is retried with
backoff and delivered once routable; a crash after publish but before marking sent produces a duplicate
with the same message id, and the crashed relay's late mark is rejected by the lease fence; backlog
admission refuses at the limit, still answers retries and recovers when the relay catches up.

Against the live stack (`npm run test:faults:stack`, scheduled and on demand): the order service is
killed right after accepting an order; catalog is stopped while a saga waits for stock; slot is stopped
(checkouts are refused with 503 and create nothing); RabbitMQ is stopped (a checkout is still accepted as
pending). Every order ends `PLACED` after recovery.

## Limits

- Release-before-reserve tombstones and the expiry versus confirm race are proven in the slot and
  catalog integration and concurrency suites, not repeated here.
- The in-process fault suite cannot run several services in one process, so cross-service crashes are
  covered by the live-stack suite.
- Metrics are per process and reset on restart. Alerts are log lines until Phase 9.
- The stack suite stops RabbitMQ and services. Use it only in a disposable environment.
