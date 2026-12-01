# ADR 0001: Service boundaries and monorepo layout

Status: accepted (Phase 0). Source: planning.md sections 2 and 3.

## Context

CanteenQ needs no slot overbooking, no negative stock and recoverable checkout. A single campus
canteen does not require microservices. They are chosen as an explicit learning goal, and the cost
(latency, eventual consistency, operational weight) is accepted.

## Decision

Eight deployables in one npm-workspaces monorepo: `api-gateway` (4000), `auth` (4001), `catalog`
(4002), `slot` (4003), `order` (4004), `payment` (4005), `notification` (4006), `analytics` (4007),
plus one React frontend. The monorepo is a source-organisation choice, not a shared runtime.

- Services share only `packages/contracts` (versioned Zod schemas, constants) and generic
  infrastructure (`logger`, `messaging`, `http-common`). No shared Mongoose models.
- Every service builds, starts and deploys on its own (own `package.json`, `tsconfig`, `Dockerfile`).
- The gateway owns routing, edge auth and rate limits, and no domain database.
- Phase 0 enables only the core profile (gateway, auth, catalog, slot, order, frontend). Payment,
  notification and analytics skeletons exist but run under the `payments`, `realtime` and
  `analytics` Compose profiles.

## Alternatives considered

| Option                | Why not                                                                                                                                 |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Modular monolith      | Simpler and faster, and the right choice for production at this scale, but it does not meet the learning goal of distributed workflows. |
| Polyrepo              | Heavy for one developer. Contract changes would need cross-repo releases.                                                               |
| Shared domain library | Couples release cycles and invites cross-service coupling. Rejected.                                                                    |

## Consequences

- Cross-service consistency needs sagas, an outbox/inbox and idempotency (ADR 0003, 0004).
- Phase 0 generates all service skeletons from `scripts/new-service.mjs` so they stay uniform.
- `packages/observability` is deferred to Phase 9 rather than created as an empty placeholder.
