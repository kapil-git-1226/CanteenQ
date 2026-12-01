# ADR 0004: Checkout semantics (decided now, implemented in Phase 4)

Status: accepted as a contract for later phases. Source: planning.md section 5. Nothing in this ADR is
implemented in Phase 0.

## Decision

- `POST /api/v1/orders` with an `Idempotency-Key` UUID returns `202` with `PENDING_CHECKOUT`. The same
  user, key and canonical payload hash returns the existing order. A changed payload with the same key
  is `409`. Business failures such as a full slot or no stock surface later as order status `FAILED`
  with a machine-readable reason, never as a retroactive HTTP 409.
- The order service runs a saga over RabbitMQ commands and replies: reserve slot, reserve stock,
  optional payment, confirm both reservations, then a local transaction that assigns the token and
  moves the order to `PLACED`. Every transition is a compare-and-set on expected status and version,
  with its history entry and outbox record in the same transaction.
- A timeout is `UNKNOWN`, not a failure. The saga retries the same operation or queries authoritative
  state. After the deadline, idempotent releases are issued, including for unknown outcomes.
  Terminal tombstones stop delayed commands from resurrecting a released reservation.
- Compensation is only reported complete after acknowledgement. A stuck compensation stays
  `COMPENSATING` or `NEEDS_REVIEW` and raises an alert.
- Payment side effects are persisted as intent before any provider call and reconciled by provider
  lookup. If lookup cannot decide, the case goes to `NEEDS_REVIEW` with no blind retry.
- Pay-at-counter ships first. Online payment follows in Phase 7.

## Consequences

The user-visible flow is eventually consistent: the UI must show pending, reserving, payment and
compensating states, keep the idempotency key across retries of one attempt, and show the token and QR
only after `PLACED`.
