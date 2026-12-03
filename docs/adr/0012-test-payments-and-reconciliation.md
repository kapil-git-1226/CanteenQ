# ADR 0012: Test payments and reconciliation

Status: accepted (Phase 7). Extends ADR 0004 (checkout semantics) and ADR 0009 (checkout saga).

## Context

Phase 4 placed pay-at-counter orders only. Planning section 5 adds an online branch: the order waits
for a verified captured payment before it is confirmed, and money must never be taken for an order
that does not go ahead. A payment provider cannot take part in a MongoDB transaction, so the design
has to stay correct when a call times out, a webhook is lost or repeated, or a payment arrives late.

## Decisions

**The saga gets one more step, not another state machine.** `RESERVE_SLOT, RESERVE_STOCK, PAYMENT,
CONFIRM`. The saga stays `RUNNING` while it waits (planning lists `WAITING_PAYMENT`; a step on
`RUNNING` keeps the existing recovery, deadline and watchdog code unchanged). Only a counter order
skips `PAYMENT`. Reservations are confirmed only after `payment.captured`, so an unpaid order never
holds confirmed stock, and the order is `PLACED` only after both confirmations.

**The amount comes from the order, never the client.** `payment.initiate` carries the catalog price
snapshot total. The payment service compares every captured amount and currency to it. A mismatch
is recorded for review and not acted on.

**Payment failure is not checkout failure.** A failed attempt is shown to the customer, who may retry
until the checkout deadline. The deadline, not the first declined card, ends the order. A retry is a
new attempt (unique `orderId + attemptNo`) and is allowed only when the latest attempt is `FAILED`,
the order service says the order is still waiting, and at least 60 seconds remain.

**No provider call inside a transaction.** The intent (an attempt in `CREATING`, with `providerCalls`
raised) is saved first, then the call is made, then the result and its outbox event are saved in a
second transaction. A crash in between leaves `providerCalls > 0`, which tells the next pass to look
the provider up (orders by `receipt`, refunds by `receipt`) before calling again. If the lookup
cannot answer, nothing is called. After `PROVIDER_MAX_ATTEMPTS` unanswered calls the attempt becomes
`UNKNOWN` (or the refund `NEEDS_REVIEW`) and an event says so. This follows the plan: no blind retry,
and no assumption that every endpoint is idempotent.

**Facts about Razorpay used (checked against razorpay.com/docs/api):** orders can be listed by
`receipt`; an order's payments can be fetched; refunds accept an `X-Refund-Idempotency` header (at
least 10 characters, India) and can be listed per payment; order creation has no idempotency key,
which is why the receipt lookup exists. Webhooks are signed with HMAC-SHA256 over the raw body and
carry an event id header.

**Webhook handling.** The raw body is verified before it is parsed. The webhook record (unique event
id), the state change and the outbox event commit in one transaction, so a repeat delivery changes
nothing. A repeated payment under a new event id is also recognised by state. Unknown orders, other
events and amount mismatches are acknowledged (200) so the provider stops retrying, and are visible
in the webhook collection.

**The webhook is optional for correctness.** The reconciler polls the provider for every open attempt
every `RECONCILE_POLL_GAP_MS` until the deadline plus `LATE_CAPTURE_GRACE_MS`, and captures an
`authorized` payment itself. This is what makes a laptop without a tunnel work, and it is what finds
a payment whose webhook never arrived.

**Late and duplicate money goes back.** The payment service always reports a capture. The order
service decides: a capture for an order that failed, expired or was cancelled, or that arrives while
the checkout is being undone, becomes one `payment.refund` command. A capture followed by a failed
confirmation refunds as part of the same compensation. Cancelling a paid online order refunds it. A
second payment on the same order is refunded by the payment service itself and the order is not told.
Refunds are unique per captured payment (`rf_<paymentId>`), which is also the provider idempotency
key. A refund never holds the checkout open: the order's `paymentStatus` moves
`REFUND_PENDING -> REFUNDED | REFUND_FAILED`, only forward, without changing `version` (staff
compare-and-set on it).

**Mock provider for CI.** `PAYMENT_PROVIDER=mock` (default) creates deterministic order ids and
holds no state. A customer "paying" is simulated by sending a correctly signed webhook, which also
exercises the real webhook path. Tests that need failures use a scriptable fake provider instead.
Razorpay live keys (`rzp_live_`) are refused at startup.

## Consequences

- One service owns money state; the order service only stores a display `paymentStatus`.
- The payment service calls the order service once, on retry, through a scoped service token
  (`order:checkout`). Nothing else is synchronous.
- Single payment-service instance is assumed for the reconciler claim (it is claim-by-update, so
  several instances would also be safe, only wasteful).

## Limits and deviations

- Refunds are full-amount only; partial refunds are not needed yet.
- Reconciliation of refunds in `UNKNOWN` provider state relies on the provider listing refunds by
  receipt; if that ever stops working the refund ends in `NEEDS_REVIEW`, not in a blind retry.
- Real-money behaviour is out of scope by design. Test mode behaves like live mode for the calls used
  here, but timing and error cases that only occur in production were not observed.
- The webhook route is exposed through the gateway with its own rate limiter; an IP allowlist for
  Razorpay is not configured.
