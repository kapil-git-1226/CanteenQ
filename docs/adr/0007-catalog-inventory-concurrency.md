# ADR 0007: Catalog, daily inventory and stock reservation

Status: accepted (Phase 2). Source: planning.md sections 4, 5 and 6 and the Phase 2 scope.

## Context

Checkout (Phase 4) must never sell more of a dish than the kitchen can make, even when many students
order at once, when messages arrive twice or out of order, and when a service or the broker restarts
mid-flow. The catalog service owns menu, outlets and stock, so it owns that guarantee.

## Decisions

**Data model.** `Outlet` has a string `_id` (for example `main-canteen`) so other services, such as a
staff account's `outletId`, can reference it without a lookup. `MenuItem` holds the template
`dailyStockLimit` (`null` means unlimited) and prices in integer paise. `Inventory` is one row per
outlet, item and service date with `limit`, `held`, `allocated` and `available`. `StockReservation` is
one row per `orderId` (unique index) with a snapshot of each item's name and price.

**The invariant.** For a limited item, `held + allocated + available = limit` and no counter is ever
negative. Every stock change is a conditional atomic update that only matches when the move is legal
(`available >= qty` to reserve, `held >= qty` to confirm or release). A change that does not match
is a business outcome, not a partial write.

**Lazy daily materialisation.** Inventory rows are created the first time an item is touched for a
date, by an idempotent upsert (`$setOnInsert`) from the menu template. No nightly job exists to fail
or run twice. Unlimited items never get a row.

**Atomic multi-item reserve.** All items of a cart are reserved in one MongoDB transaction. If any
item lacks stock the transaction aborts and every earlier hold in that attempt disappears. Concurrent
transactions that touch the same row conflict and MongoDB retries them
(`TransientTransactionError`), so no lease or mutex is needed and two buyers cannot both take the
last unit. Items are processed in a normalised order so retries are deterministic.

**Reserve, confirm, release are commands over RabbitMQ, not HTTP.** The order service will drive
them as saga steps (Phase 4). HTTP only covers admin and staff CRUD and stock edits. The service
never throws for a business reason at its public boundary. It returns `{ ok: false, reasonCode }`
(`INSUFFICIENT_STOCK`, `ITEM_UNAVAILABLE`, `OUTLET_INACTIVE`, ...), the command is acked, and a
`inventory.reservation_failed` event carries the reason. Infrastructure errors do propagate, so the
broker retries and eventually dead-letters.

**Idempotency.**

| Situation                                             | Result                                        |
| ----------------------------------------------------- | --------------------------------------------- |
| Same `orderId`, same items, reserved twice            | one reservation, one deduction, same reply    |
| Same `orderId`, different items                       | `DUPLICATE_PAYLOAD_MISMATCH`, nothing changes |
| Confirm twice                                         | second is a no-op success                     |
| Release twice, or release of something never reserved | succeeds, stock is never returned twice       |
| Concurrent duplicate insert                           | unique `orderId` index loses, loser rereads   |

The request hash is a SHA-256 of the normalised items, so item order in the command does not matter.

**Release before reserve (tombstone).** A release for an unknown `orderId` inserts a terminal
`RELEASED` row with `tombstone: true`. A reserve or confirm that arrives later is rejected
(`ALREADY_RELEASED`) instead of resurrecting an order the saga already compensated.

**Expiry.** A held reservation has `expiresAt`. A worker flips `HELD` to `EXPIRED` and returns the
held stock in one transaction, guarded by `state: 'HELD'`. Confirm uses the same guard plus
`expiresAt > now`, so expiry and confirmation cannot both succeed. A confirm that loses the race is
rejected with `RESERVATION_EXPIRED` and touches no stock.

**Stock edits.** Staff and admins change today's limit through a compare-and-set on the row's
`version`. A limit below `held + allocated` is rejected (`STOCK_BELOW_COMMITTED`), so an edit can
never make the invariant false. Staff are limited to their own outlet by a guard that loads the
item first, so a missing item is a 404 and another outlet's item is a 403.

**Events and the outbox.** Replies and lifecycle events (`inventory.reserved`, `.confirmed`,
`.released`, `.reservation_failed`, `.expired`, `outlet.updated`, `menu.availability_changed`) are
written to the outbox collection and published by a relay after the broker confirms, so a crash
between "stock changed" and "event sent" cannot lose the event.

## Trade-offs and known limits

- **Two transactions per command.** The stock change runs in `InventoryService`'s own transaction. The
  consumer then records the inbox entry and the reply event in a second one. MongoDB has no nested
  transactions, and splitting them is safe because the stock step is idempotent per `orderId`: if the
  second transaction fails and the message is redelivered, the stock step returns the existing result
  instead of deducting again. The cost is a short window where stock is held but the reply is not yet
  queued.
- **Per-date rows grow with time.** One row per item per day. Old dates can be archived later;
  nothing reads them.
- **Menu reads show remaining stock, not a promise.** The list endpoint reports today's `available`,
  but only a reservation reserves. A card can show "3 left" and still lose the race at checkout.
- **Availability and sold-out are separate.** `isAvailable` is a manual switch. Sold out is derived
  from stock. The UI labels them differently ("Unavailable" and "Sold out").
- **Reads of the menu are not outlet-scoped by role.** Any signed-in user can list any outlet's menu.
  Writes are scoped.

## Verification

Integration tests against a real replica set and broker (`tests/integration/catalog-*.test.ts`):
concurrent requests for the last units, multi-item rollback, duplicate reserve, confirm and release,
release before reserve, expiry versus confirm, the stock-adjustment invariant, staff outlet scoping,
the outbox row existing before the relay runs, and a real RabbitMQ restart that replays the pending
reply exactly once and shows the consumer re-attaching.
