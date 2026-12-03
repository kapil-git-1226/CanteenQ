# Runbook: RabbitMQ outage

## What happens by design

- Each service's `/health/ready` reports the `rabbitmq` check as down. The order service is then
  `degraded` (still ready, because it can accept pending checkouts); catalog and slot report `down`
  because they only consume. The gateway keeps serving reads.
- Writes still commit to the local database together with their outbox rows. The outbox relay keeps
  retrying with backoff (1s doubling to 60s) and marks a row sent only after a broker confirm.
- New checkouts are **accepted as pending** while the backlog is within limits
  (`OUTBOX_MAX_PENDING`, default 2000 events, and `OUTBOX_MAX_AGE_MS`, default 120s for the oldest
  unsent event). Beyond that they get `503` with the message "Orders are delayed right now", and
  `checkout_rejected_total{reason="backlog"}` increases. Retries of an order that was already
  accepted are still answered.
- Pending orders wait. If the outage outlasts a checkout's deadline, the recovery worker compensates
  it and the student sees a failed order with a "took too long" message and can try again.
- When the broker returns, services reconnect on their own, declare their topology again, and the
  outbox drains. No manual step is required.

## Steps

1. `docker compose ps` and `docker compose logs rabbitmq`. Restart: `docker compose start rabbitmq`.
2. Wait for `/health/ready` of the order, slot and catalog services to be `ok` again.
3. Watch `outbox_pending` fall to 0 and `outbox_oldest_pending_age_seconds` return to 0
   (`GET /health/metrics`).
4. Check `npm run dlq -- depth`. A burst of dead letters right after an outage means a consumer
   failed for another reason; see `dlq-replay.md`.
5. Check for stale sagas (`stuck-saga.md`).

## Volumes

RabbitMQ and MongoDB data live in named volumes. `docker compose down -v` deletes them and is never
part of an outage procedure.
