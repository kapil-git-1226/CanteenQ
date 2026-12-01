# ADR 0002: Database ownership and local MongoDB topology

Status: accepted (Phase 0). Source: planning.md sections 2, 3 and 4.

## Decision

- Six logical databases, each owned by exactly one service: `canteenq_auth`, `canteenq_catalog`,
  `canteenq_slots`, `canteenq_orders`, `canteenq_payments`, `canteenq_analytics`. Gateway and
  notification have no database.
- One MongoDB single-node replica set `rs0` hosts all six locally, because local ACID transactions
  need a replica set. The set advertises `mongodb:27017`.
- Authentication and a replica-set keyfile are mandatory. A one-shot `mongo-init` container
  initiates the set idempotently, waits for a writable primary and creates one user per database
  with `readWrite` on that database only. The root user is only for bootstrap, is never given to
  services, and its port is bound to loopback.
- No cross-service population, shared models, foreign DB access or cross-service transactions.
- Services verify `isWritablePrimary` on a replica set (transaction support) before reporting ready.
- Index creation is explicit (`autoIndex: false`); indexes land with each phase's models.

## Fresh vs existing volume

- Fresh volume: the official entrypoint creates the root user, then `mongo-init` initiates `rs0` and
  creates the service users.
- Existing volume: `mongo-init` finds the set already initiated, waits for the primary and re-applies
  users (a rotated password in `.env` takes effect). Running `npm run env:init -- --force` while a
  volume exists changes the root password, which the existing volume does not know. Remove the
  volume deliberately (`docker compose down -v`, destroys data) or keep the old `.env`.

## Host access

Inside Compose use `mongodb:27017`. From the host (Compass, `npm run dev`, integration tests) use
`127.0.0.1:27017` with `directConnection=true`, because the advertised member name does not resolve
from the host.

## Consequences

One MongoDB process is a shared failure domain, not high availability. Production can split
databases or move to Atlas with per-service credentials without changing contracts.
