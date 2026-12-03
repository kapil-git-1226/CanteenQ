# Runbook: stuck or stale checkout saga

## How you find out

- The order service logs an error line starting `ALERT: sagas are stale or need review` (written by
  the saga watchdog every `SAGA_WATCHDOG_INTERVAL_MS`, default 30s).
- `GET /health/metrics` on the order service: gauges `saga_stale`, `saga_needs_review`,
  `saga_active`, `saga_oldest_active_age_seconds`, `outbox_pending`,
  `outbox_oldest_pending_age_seconds`.

## What the states mean

| Saga state     | Meaning                                                                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RUNNING`      | Reserving or confirming. A recovery worker re-sends unanswered commands and, past the deadline (10 min or the slot's booking cutoff), starts compensation. |
| `COMPENSATING` | Releasing both reservations. The order stays `COMPENSATING` until both releases are acknowledged.                                                          |
| `NEEDS_REVIEW` | Compensation was not acknowledged after `SAGA_MAX_ATTEMPTS` (default 8). Nothing is retried any more, but a late acknowledgement still resolves it.        |
| `stale`        | Still `RUNNING` or `COMPENSATING` more than `SAGA_STALE_MS` (default 15 min) after it started: it should have ended by the deadline.                       |

A resource is never reported released until the owning service said so.

## Steps

1. Is the broker up and the other services healthy? `docker compose ps`, then the runbook
   `broker-outage.md`. Most stale sagas are a downed dependency; when it returns, recovery resumes
   with no manual action.
2. Is the outbox draining? `outbox_oldest_pending_age_seconds` should be near 0. If not, check the
   relay errors in the order service log.
3. Are there dead letters? `npm run dlq -- depth`. See `dlq-replay.md`.
4. For a `NEEDS_REVIEW` order, find out what the slot and catalog services hold for it:
   `slotReservations` and `stockReservations` documents keyed by `orderId` in their databases. A
   `RELEASED` or tombstone state means the release happened and the acknowledgement was lost.
5. Re-send the release by replaying (if the release command is in a DLQ) or wait for the next
   delivery. Do not edit saga or order documents by hand. When the late acknowledgements arrive the
   order becomes `FAILED` or `CANCELLED` by itself.
6. If the owning service shows the reservation still held, that is a bug: keep the evidence (order
   id, both reservation documents, message ids) before changing anything.
