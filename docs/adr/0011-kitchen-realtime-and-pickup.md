# ADR 0011: Kitchen operations, realtime updates and pickup

Status: accepted (Phase 6). Source: planning.md sections 1, 5, 7, 8 and 10 and the Phase 6 scope.

## Decisions

**Every kitchen change is a compare-and-set.** Staff move an order one step at a time (`PLACED` to
`ACCEPTED` to `PREPARING` to `READY`) with `PATCH /orders/:id/status`. The update matches only the
expected status and the version the staff member saw, and the history entry and the event are written
in the same transaction. A stale click, a skipped step, a cancelling student or the no-show worker all
lose cleanly with a 409 that says why (`STALE_VERSION`, `INVALID_TRANSITION`). Cancellation needs
`PLACED`, so it and acceptance cannot both win; the integration and end-to-end tests race them.

**Pickup is a separate, guarded step.** `verify-pickup` only looks an order up (by the QR's code or by
the token number, scoped to the outlet and day) and says whether it can be handed over. `pickup`
needs `READY`, a recorded counter payment (`PAYMENT_DUE` otherwise) and the matching code or token,
then flips `READY` to `PICKED_UP` once. A second pickup is `ALREADY_PICKED_UP`. A missing order, a
wrong code and another outlet's order all answer the same, so the endpoints cannot be probed.
Verification and pickup have their own gateway rate limit.

**The QR holds only the pickup code.** It is the opaque derived code from Phase 4: no name, no order
details. It is shown to the owner only while the order is `PLACED` to `READY`. Staff and admins never
receive it; they find an order by scanning or by token. Scanning uses a lazily loaded camera library;
without a camera the token field works.

**No-show is a worker with a compare-and-set.** A `READY` order whose window ended 15 minutes ago
becomes `NO_SHOW` from `READY` only, so it can never overwrite a pickup that won, and a second
instance finds nothing. It sends no release command: the food was prepared and the window used, so
stock and the slot booking stay. `order.no_show` makes the auth service add one warning, deduplicated
by the inbox and by a per-order unique row; blocking a user stays an admin decision.

**Check-in is recorded, never inferred.** The student (or staff) can record arrival once; the first
one wins. Nothing is measured from it unless a check-in exists.

**Realtime is a hint, not a source of truth.** The notification service consumes sanitized order,
slot and menu events and emits invalidations to Socket.io rooms: identifiers, status and version
only, never items, prices or the pickup code. Rooms: the user's own, an order (owner, that outlet's
staff or an admin, confirmed with the order service over a service-token call), an outlet's kitchen
(its staff or an admin) and public menu and slot rooms per outlet. The handshake carries the access
token in `auth`, never the URL; a connection without a valid token never opens. When the token
expires the socket is told and closed, and the client refreshes and reconnects. A new connection
starts with no rooms, so the client rejoins and refetches after every reconnect. Without a connection
the order page and the kitchen board poll every few seconds, so both are correct either way. The
service has no database and no inbox: a duplicate invalidation costs one refetch, a lost one is
repaired by the refetch on reconnect. The gateway rate-limits `/socket.io` and proxies the upgrade.

**Public token screen.** `GET /display/outlets/:outletId/tokens` needs no sign-in and returns token
numbers being prepared or ready, nothing else.

**Kitchen grouped by window.** The board groups by pickup window and shows, per window, the quantity
of each dish still to cook, derived from confirmed orders that are not ready. Pending checkouts never
appear. Windows starting within 15 minutes pulse.

## Trade-offs and limits

- **Socket authorization is checked at join time.** A student whose account is blocked keeps a live
  socket until the token expires (15 minutes). Reads over HTTP check the account. The staleness is
  documented in planning.md section 7.
- **Single notification instance.** Several would need the Redis adapter and sticky routing.
- **The counter payment records that money was taken; it does not move money.** Online payment is
  Phase 7.
- **No-show timing uses the polling interval** (30 seconds), so an order can be marked up to that much
  after the grace ends.
- **The latency figure** (publish to socket, local) is measured by the tests, which assert only that
  it stays well under a few seconds. It is not a production claim.

## Verification

Order service integration (`order-kitchen.test.ts`): the step sequence and events, refused skips and
stale versions, role and outlet scoping, five repeated cancel-versus-accept races, two staff picking up
at once, payment and readiness blockers, preview without change, check-in, the public screen, no-show
timing, no release commands, and pickup racing the worker. Auth (`auth-no-show.test.ts`): one warning
per order under redelivery and 20 parallel deliveries. Notification (`notification.test.ts`):
handshake refusal, token expiry disconnect, user, order and kitchen room isolation, unavailable order
service, reconnect, and a real broker event reaching the owner and the kitchen. Frontend: the board,
pickup flow and scanner, public screen, realtime refetch, rejoin, token refresh. End to end
(`npm run test:e2e`): the full flow through the gateway and the real services.
