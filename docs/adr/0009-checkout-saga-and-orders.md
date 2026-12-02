# ADR 0009: Checkout saga and orders

Status: accepted (Phase 4). Source: planning.md sections 4, 5, 6 and 8 and the Phase 4 scope.

## Context

A checkout must take a pickup place (slot service) and food (catalog service), then become a placed
order with a token number. The two services own separate databases, so no transaction spans them.
Messages can arrive twice, late or out of order, and any service can be down for a while. The order
service must never leave a place or portions held for an order that failed, never place an order that
holds only one of the two, and never double-order when a client retries.

## Decisions

**Orchestrated saga with a pure state machine.** `domain/saga.ts` has no I/O: given the saga's
recorded state and one reply it returns the next state, the commands to send and the effects on the
order. The service layer writes the result in one MongoDB transaction: saga row (compare-and-set on
`stepVersion`), order row, token counter and outbox commands. A crash cannot record a step without
its commands, or the reverse.

Steps: reserve slot, then reserve stock (the cheap, contended resource first), then confirm both,
then place. A reply is acted on only in the state that expects it. Duplicate, stale and unknown-order
replies change nothing and never throw, so the broker is not asked to redeliver them.

**Compensation releases both resources, always.** Any failure sends `slot.release` and
`inventory.release`, including for a resource that may never have been taken. A release for an unknown
order leaves a tombstone in the receiving service, so a reserve that was delayed in the broker cannot
succeed afterwards. The order becomes `FAILED` (or `CANCELLED`) only after both releases are
acknowledged, and is `COMPENSATING` until then, so the UI never claims "nothing is held" too early.

**Recovery worker.** State lives in MongoDB. A worker leases sagas whose next attempt is due and, for
each, either re-sends the unanswered command (same `operationId`; the receivers are idempotent), or,
for a running checkout past its deadline, starts compensation with `CHECKOUT_TIMEOUT`. Retries back
off from 15 seconds to a 60 second cap. A compensation that is still unacknowledged after
`SAGA_MAX_ATTEMPTS` is marked `NEEDS_REVIEW` and logged at error level instead of retried forever;
a late acknowledgement still resolves it.

The checkout deadline is the earlier of `now + 10 minutes` and the slot's `bookingClosesAt`, and it is
sent as the `expiresAt` of both reservations. Whatever happens to the saga, the holds expire on their
own at the receiving service. A checkout with less than 60 seconds left is refused (`SLOT_TOO_SOON`).

**Idempotent checkout.** `POST /orders` requires an `Idempotency-Key` UUID. The unique index
(user, key) makes the order creation atomic: the same user, key and body return the existing order
with 202; the same key with a different body is `409 IDEMPOTENCY_KEY_REUSED`. Twenty parallel requests
with one key create one order. The order, its saga and the first command (`slot.reserve`) are created
in one transaction. The client keeps one key per checkout attempt and starts a new one only after a
failure or a change to the cart or window.

The endpoint answers 202 with the order id; the client polls `GET /orders/:id`. The order is
`PENDING_CHECKOUT` until both confirms arrive, so 202 is never presented as success.

**Advisory slot read.** Before creating the order the service reads the slot over the internal API
(service token, scope `slotRead`, 2 second timeout). It only fails fast (unknown window, wrong outlet,
not bookable, too soon, slot service down: 503) and sizes the deadline. The reservation command
remains the authoritative check, so the read cannot overbook.

**Token numbers.** The token comes from a counter per outlet and service date and is taken in the same
transaction that sets `PLACED`. A partial unique index (outlet, date, token) backs it up. Failed
orders consume no token, so numbers are consecutive. Thirty parallel placements produce exactly
1 to 30.

**Pickup code.** Derived on demand as HMAC-SHA256 of the order id with `PICKUP_CODE_SECRET` (24
Crockford base32 characters, 120 bits). Only its SHA-256 is stored, and the kitchen scan (Phase 5)
compares hashes. The owner sees the code only while the order is `PLACED` to `READY`; staff and admins
never do; events never carry it. Rotating the secret invalidates codes of open orders; this is
acceptable for a day-scoped code and documented in the README.

**Cancellation.** Student only. A compare-and-set from `PLACED` to `CANCEL_PENDING` is the only way in,
so cancellation and the kitchen accepting the order cannot both win. It starts a cancel saga that
releases both resources and ends `CANCELLED` after both acknowledgements. Repeating a cancel is
answered with the current order, not an error.

**Reads.** The owner sees everything including the code. Staff of the order's outlet and admins see the
order without the code. Another student gets 404 (ids do not leak existence); staff of another outlet
get 403.

**Events.** `order.confirmed`, `order.failed` and `order.cancelled` carry a sanitized snapshot (user id,
outlet, slot, items, total, token, status, reason). They go through the outbox like commands.

## Trade-offs and known limits

- **No checkout-specific rate limiter.** The gateway has an auth and a general limiter; checkout uses
  the general one. Idempotency, bounded carts (20 distinct items, 10 each) and the per-window capacity
  bound the damage of abuse. A dedicated limiter can be added at the gateway later.
- **The student UI polls** `GET /orders/:id` once a second until the order settles. Push updates arrive
  with the realtime service in Phase 6.
- **Payment is pay-at-counter only.** `ONLINE` is rejected with `ONLINE_PAYMENT_NOT_ENABLED` until
  the payment phase.
- **No QR yet.** The detail page shows the pickup code as text; QR rendering is Phase 6.
- **Orders left in `NEEDS_REVIEW`** need a person. There is no admin screen for them yet; they are
  visible in the logs and the saga collection.
- **A saga that is slow, not stuck, can be compensated.** After the deadline the order fails even if
  the confirms were about to arrive; the student is told and can try again. Holds are never left behind.

## Verification

Unit tests for the state machine (every transition, duplicates, stale replies, backoff) and cart
normalisation. Integration tests against a real replica set and broker
(`tests/integration/order-*.test.ts`): acceptance and deadline, idempotency (including 20 parallel
requests), validation, read access, the happy path with token and code rules, 30 parallel placements,
failure paths and ordering of compensation, ignored duplicate and stale replies, recovery (re-send,
timeout, review), cancellation (including the race with acceptance) and a real-broker consumer with a
redelivered reply. End-to-end tests (`npm run test:e2e`) drive the running Compose stack through the
gateway: a placed order, a retried key, insufficient stock with the window given back, cancellation, and
50 concurrent checkouts for a window of 10 places, which place exactly 10.
