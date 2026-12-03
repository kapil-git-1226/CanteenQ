# Runbook: dead-letter queue (DLQ) replay

A message reaches `<queue>.dlq` when its contract is invalid or it failed every step of the retry
ladder (1s, 5s, 30s, 2min, 10min). Nothing consumes the DLQ; a person decides.

## 1. Look

```bash
npm run build:packages
npm run dlq -- depth                       # message count in every DLQ
npm run dlq -- list slot.commands.v1       # id, type, correlation id (the order id), retry count
```

The service logs say why each message failed (`handler failed`, `invalid contract`). Counters:
`messaging_consumed_total{queue,result="dead_letter"}` and the gauge `dlq_depth` on
`GET /health/metrics` of the owning service (private network only).

## 2. Decide whether replay is safe

| Cause                                                 | Action                                                                                                    |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Dependency was down (database, another service)       | Fix it, then replay.                                                                                      |
| Bug in the consumer                                   | Deploy the fix, then replay.                                                                              |
| Invalid contract (producer bug)                       | Do **not** replay. Fix the producer; the order saga's recovery re-sends the command with a valid message. |
| Command for an order that no longer matters           | Leave it, or purge it after noting the ids.                                                               |
| Anything that moves money (payment commands, refunds) | Never replay blindly. Check the provider state first.                                                     |

Replay is safe for the order, slot and catalog messages because every consumer deduplicates by
message id and every command is idempotent per order.

## 3. Replay

```bash
npm run dlq -- replay slot.commands.v1 --actor "your.name" --id <messageId>   # one message
npm run dlq -- replay slot.commands.v1 --actor "your.name"                    # every message
```

Each message is republished with its **original message id**, its retry count reset to 0 and
`x-replay-count` incremented. One audit document per message is written to the owning service's
database, collection `dlqAudit` (`queue`, `messageId`, `type`, `correlationId`, `actor`,
`replayedAt`, `previousRetryCount`, `replayCount`). The DLQ copy is removed only after the
republish was confirmed and the audit entry written, so a failure leaves the message in the DLQ.

## 4. Verify

- `npm run dlq -- depth` shows the DLQ drained.
- If a replayed message dead-letters again, `x-replay-count` is 1 or more on the new copy. Do not
  loop: find the cause.
- For checkout messages, open the order (`GET /api/v1/orders/:id`) and confirm it settled.
