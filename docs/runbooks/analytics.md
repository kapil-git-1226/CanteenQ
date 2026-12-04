# Runbook: analytics

## The dashboard looks wrong or behind

1. Open Admin, Analytics. The line under the filters says when the last live event was applied.
   With no kitchen activity an old time is normal.
2. If events should be flowing but the time is stale, check the service and its queue:
   `docker compose logs analytics-service --tail 30` and the RabbitMQ queue `analytics.events.v1`
   (management UI, loopback port 15672). A growing queue means the consumer is down or failing;
   failed messages go to `analytics.events.v1.dlq` (see `docs/runbooks/dlq-replay.md`).
3. `GET /health/metrics` on the service (private network) shows `analytics_events_total` by outcome
   (`applied`, `stale`).

## Rebuild the projection from the owners

Use it when a missed event or a bug left facts wrong. It is safe beside the live consumer.

```bash
# Re-read everything and apply anything newer (never lowers a fact)
npm run analytics:rebuild

# Repair drift: delete the real facts first, then rebuild (demo data is kept)
docker compose exec analytics-service node dist/cli/rebuild.js --reset

# One outlet only
docker compose exec analytics-service node dist/cli/rebuild.js --reset --outlet main-canteen

# Continue an interrupted run
docker compose exec analytics-service node dist/cli/rebuild.js --resume
```

It prints how many records it read and applied per kind. A second run should apply 0.

## Demo data

```bash
npm run seed:analytics                 # 30 days, deterministic, labelled synthetic
npm run seed:analytics -- --days 60 --seed 11
```

It removes only its own previous synthetic facts. Real facts are untouched, and the dashboard says
when demo data is included. To see real numbers only, choose "Real orders only" in the filter.

## Index measurements

`npm run analytics:explain` prints `explain("executionStats")` with a forced collection scan and
with the index, for the dashboard's queries. It does not change the database.
