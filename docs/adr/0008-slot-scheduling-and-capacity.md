# ADR 0008: Slot scheduling and capacity reservation

Status: accepted (Phase 3). Source: planning.md sections 4, 5, 6 and 8 and the Phase 3 scope.

## Context

A student picks a pickup window at checkout. A window has a fixed capacity, and the kitchen can only
serve so many orders in it. The slot service must never accept more orders than a window can hold,
even when many students check out at once, when a message arrives twice, and when a hold expires at
the moment it is being confirmed.

## Decisions

**Data model.** `slotConfigs` has one row per outlet (`_id` is the outlet id). `slots` has one row per
outlet, date and start time (unique index) with `capacity`, `held`, `booked` and `status`.
`slotReservations` has one row per `orderId` (unique index). The invariant is
`held + booked <= capacity` with no negative counter, and it is enforced by the update itself, not by
a check made beforehand.

**Opening hours belong to the catalog.** Opening and closing time, timezone and the active flag are a
projection of the catalog outlet. This service owns only window length, capacity and cutoff. The
`outlet.updated` event is a trigger, not the data: the handler fetches the current snapshot from the
catalog's internal API with a short-lived service token and applies it only if its `configVersion` is
not older than what is stored. Duplicate, late and reordered events are therefore harmless, so that
consumer needs no inbox. On startup the service refetches every outlet it already knows, and the
first time an admin configures an outlet it loads it from the catalog on demand.

**One transaction per command.** The consumer runs the inbox insert, the counter change, the
reservation row and the reply events inside a single MongoDB transaction. The catalog service uses
two (stock first, reply second); here the reservation logic accepts the caller's session, so a crash
can never leave a place held without its reply queued, or the reverse.

**The hold is one conditional update.** `findOneAndUpdate` matches only when the slot belongs to the
outlet, is `open`, starts later than `now + cutoff`, and `held + booked < capacity`, and increments
`held` in the same step. Two concurrent reservations cannot both take the last place: if both read the
same state, one write conflicts, MongoDB retries it, and it then sees the slot is full. When the
update matches nothing, a follow-up read names the reason (`SLOT_NOT_FOUND`, `SLOT_CLOSED`,
`SLOT_CUTOFF_PASSED`, `SLOT_FULL`). A cross-outlet slot id is `SLOT_NOT_FOUND`, never a hint that the
slot exists.

**Confirm, expire and release.**

| Command                                        | Effect                                                                                 |
| ---------------------------------------------- | -------------------------------------------------------------------------------------- |
| confirm                                        | CAS `HELD` to `CONFIRMED` only while `expiresAt > now`, then `held - 1`, `booked + 1`. |
| expiry worker                                  | CAS `HELD` to `EXPIRED` only while `expiresAt <= now`, then `held - 1`.                |
| release of a hold                              | `held - 1`.                                                                            |
| release of a confirmed place before its cutoff | `booked - 1`.                                                                          |
| release of a confirmed place after its cutoff  | `booked` stays (history); `cancelledAfterCutoff + 1`.                                  |

Confirm and expiry guard on the same `state: 'HELD'` document, so for one reservation exactly one of
them wins. A confirm that arrives after the deadline is refused (`RESERVATION_EXPIRED`) and moves
nothing; the worker then returns the place. The cutoff that decides a cancellation is stored on the
reservation (`cutoffAt`) when it is created, so a later settings change cannot reinterpret it.

**Idempotency.** `orderId` is unique. A repeated reserve for the same slot answers again with what is
true now (`slot.reserved`, or `slot.confirmed` if it was already confirmed) and changes nothing. A
reused `orderId` for another slot is `DUPLICATE_PAYLOAD_MISMATCH`. A release for an unknown order
writes a terminal tombstone, so a late reserve or confirm is refused (`ALREADY_RELEASED`) instead of
resurrecting it. Two concurrent first requests for the same order both pass the "no reservation yet"
read; the unique index lets one win. On the broker path the loser's transaction aborts (its hold is
rolled back) and the redelivered command finds the winner's row. The direct path
(`reserveStandalone`, used by tests and internal callers) repeats once itself.

**Generation.** Slots for today and the next days are created by an idempotent upsert on
(outlet, date, start). Windows that have already started are skipped. Existing slots are never
rewritten, so a slot with bookings keeps its window and capacity. A worker re-checks every 15 minutes
rather than once each night: repeating the upsert is cheap, a missed night heals on the next tick,
and two instances cannot create duplicates. Wall-clock times become UTC instants with `Intl` per
instant, so daylight-saving zones are handled; "today" is the date in the outlet's timezone.

**Settings apply forward.** A change to window length, capacity or cutoff affects slots generated
afterwards. It does not edit existing slots (planning.md says future unbooked slots; this is the
simpler, safer subset). The cutoff is read at reservation time, so it applies immediately. Individual
slots are edited through `PATCH /slots/:id`.

**Slot edits.** Capacity can be changed only if it still covers `held + booked`; the check is part of
the same atomic update, so it cannot race a reservation. Closing a slot stops new holds and leaves
existing bookings alone.

**Crowd level.** Quiet below 50% of capacity, busy from 50%, crowded from 80%, full at 100%, computed
from `held + booked` over `capacity`.

**HTTP versus messages.** Reserve, confirm and release exist only as broker commands, as in the
catalog. HTTP offers reading windows (any signed-in user) and admin configuration. Each counter
change also emits `slot.updated`, so a later realtime service can invalidate clients.

## Trade-offs and known limits

- **The student UI polls.** The pickup page refetches every 30 seconds and re-checks a window when it
  is chosen. Live updates arrive with the realtime service in Phase 6.
- **A displayed window can still be lost.** The check at selection time narrows the window of
  disagreement; only the reservation itself is authoritative.
- **Crowd level counts holds.** A hold that is never confirmed makes a window look busier until it
  expires (default checkout deadline: 10 minutes).
- **Closing a slot does not move existing bookings.** Cancelling or rescheduling affected orders is a
  separate, later concern.
- **`slot.updated` is emitted for every change.** It is cheap now and the volume is bounded by
  checkout rate; it can be thinned if a consumer needs less.
- **Generation interval, not a clock schedule.** A slot may appear up to 15 minutes after midnight;
  the admin "generate" action covers the gap.

## Verification

Integration tests against a real replica set and broker (`tests/integration/slot-*.test.ts`): config
and projection (forward-only versions), generation (twice, past windows, timezone and daylight
saving, inactive outlet), listing, slot edits and the capacity floor, internal routes, every
rejection reason, the cutoff boundary to the millisecond, duplicate reserve, confirm and release,
tombstones, expiry versus confirm, and the outbox row existing before the relay runs. Concurrency
tests (`npm run test:concurrency`): 50 parallel attempts for 10 places give exactly 10 holds and 40
`SLOT_FULL`; 20 identical requests hold once; mixed parallel reserve, confirm and release keep every
counter equal to its reservations; a capacity edit racing reservations never drops below the
committed total; and a real-time confirm and expiry race ends every reservation confirmed or expired,
never both.
