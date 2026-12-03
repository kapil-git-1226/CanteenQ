# Runbook: payments

Test mode only. Nothing here moves real money.

## Where to look

- `GET http://payment-service:4005/health/metrics` (private network): `payment_attempts_in_doubt`,
  `payment_refunds_needing_review`, `payment_webhooks_total{outcome=...}`.
- Mongo `canteenq_payments`: `attempts`, `refunds`, `webhooks`, `outbox`.

## An attempt is `UNKNOWN`

The provider never answered a create call, or a payment is in an unclear state. The customer was told
not to pay again.

1. Find it: `db.attempts.find({ state: 'UNKNOWN' })`. Note `receipt` (`<orderId>-<n>`).
2. In the Razorpay test dashboard search the orders by that receipt.
   - Found: copy its id into `providerOrderId` and set `state: 'CREATED'`. The reconciler resumes.
   - Not found: the order will fail by its deadline; nothing was taken.
3. Never create a second provider order for the same receipt by hand.

## A refund is `NEEDS_REVIEW` or `FAILED`

1. `db.refunds.find({ state: { $in: ['NEEDS_REVIEW', 'FAILED'] } })`. `lastError` says why.
2. In the dashboard open the payment (`providerPaymentId`) and look at its refunds. The refund
   `receipt` equals `refundKey`.
   - A refund exists and is processed: set the refund `state: 'PROCESSED'` and replay nothing; the
     order's `paymentStatus` can be set to `REFUNDED` by hand.
   - No refund exists: refund it in the dashboard, then mark the record `PROCESSED`.
3. Do not set the record back to `PENDING` unless you have checked the provider: that triggers a call.

## An amount mismatch

`attempts.reviewReason = 'AMOUNT_MISMATCH'`. A signed event reported a different amount. This cannot
happen through normal checkout. Check the payment in the dashboard before doing anything.

## Webhooks are not arriving

Expected when no tunnel is set up. The reconciler finds payments by itself within
`RECONCILE_POLL_GAP_MS` (5 s). If `payment_webhooks_total{outcome="bad_signature"}` rises, the
`PAYMENT_WEBHOOK_SECRET` in `.env` differs from the Secret saved in the Razorpay webhook form.

## Never

- Replay payment commands from the DLQ without reading `docs/runbooks/dlq-replay.md`. Initiate and
  refund are idempotent per order, but check the order first.
- Put Razorpay keys in the repository, a ticket or a chat.
