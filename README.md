# CanteenQ

Campus canteen preorder platform, built as a microservices monorepo. `planning.md` is the single
source of truth. **Phase 11** adds deployment and demo tooling on top of Phase 10
(distributed testing and performance), Phase 9 (observability, security, and PWA),
Phase 8 (operational analytics), and Phase 7
(test payments and reconciliation), Phase 6 (realtime kitchen and pickup), Phase 5 (messaging and
recovery hardening), Phase 4 (orders and checkout saga), Phase 3 (slot service), Phase 2 (catalog
and inventory), Phase 1 (gateway and auth) and the Phase 0 skeleton. A student can fill a cart,
pick a window and pay at the counter or online (test mode), the kitchen runs the order through to
pickup, and the admin sees what happened.

> Microservices add latency and operational weight, and a single campus does not need them. They are
> a deliberate learning goal. See `docs/adr/`.

## Deployment, demo, and API contracts

The [deployment runbook](docs/runbooks/deployment.md) covers the HTTPS edge, per-service secrets,
immutable release images, health checks, and rollback. The [demo walkthrough](docs/runbooks/demo.md)
covers the student, kitchen, and admin flows.

- [OpenAPI for the gateway](docs/api/openapi.json)
- [AsyncAPI for the broker](docs/api/asyncapi.json)
- [Deployment architecture and tradeoffs](docs/adr/0015-single-host-deployment.md)
- [Measured test and performance results](docs/performance.md)

After changing a route or message schema, run `npm run build:packages` and
`npm run api:generate`. CI checks the generated specs against the repository.

```mermaid
flowchart LR
    Browser -->|HTTPS| Edge[Caddy]
    Edge --> Frontend[React frontend]
    Edge -->|API and sockets| Gateway[API gateway]
    Gateway --> Services[Seven application services]
    Services --> Mongo[(Service-owned MongoDB databases)]
    Services --> Rabbit[(RabbitMQ commands and events)]
```

The single-host deployment has a shared application failure domain. Hosted deployment requires a
VM, domain, registry access, and data providers.

![Student menu in the local HTTPS demo](docs/screenshots/student-menu.png)

[Sign-in screenshot](docs/screenshots/sign-in.png)

### Pilot status

A campus pilot has not been conducted. The recorded performance samples come from synthetic local
tests.

## Phase 10 distributed testing

The [distributed testing runbook](docs/runbooks/distributed-testing.md) covers k6 traffic,
two-replica checkout verification, browser smoke tests, and backup and restart probes.
See the [performance report](docs/performance.md) for measured results.

## Phase 9 observability and offline support

```bash
docker compose --profile observability up -d --build --wait
npm run seed:demo
```

- Grafana at `http://localhost:3000/d/canteenq-operations` shows HTTP rate, errors, latency,
  RabbitMQ queue depth, outbox and saga health, and payment reconciliation.
- Jaeger at `http://localhost:16686` shows checkout across HTTP services and RabbitMQ. Use the
  trace ID in the application logs to find the same request. Prometheus at `http://localhost:9090`
  shows scrape targets and alert states.
- The production frontend is installable on supported browsers. After an online visit, offline
  navigation shows a dated public menu preview for up to 24 hours. Reconnect to submit checkout
  or verify its outcome. The offline cache contains no private order, account, or payment data.
- The gateway retries the internal account-status read once within its timeout and briefly opens
  a circuit on repeated failure. Mutations still require verified account status.

See the [observability runbook](docs/runbooks/observability.md) and
[Phase 9 security and design decisions](docs/adr/0014-observability-security-and-offline.md).

## What Phase 8 adds

- **Analytics service** (now in the core stack): builds facts from order, slot and payment events and
  answers the admin's questions. It never reads another service's database.
- **Admin dashboard** (`/admin/analytics`): orders, collected, net revenue, no-show rate, slot
  utilization, physical wait; orders and revenue per day, peak hours (chart and weekday-by-hour
  heatmap with a plain historical average), top items, wait trend, no-shows with a waste proxy.
- **No invented numbers.** Revenue is money received minus refunds plus recorded counter payments,
  never the gross value of orders. A physical wait is measured only for orders whose student
  recorded an arrival, with the sample count, and shows "no data" when there are none. Waste is
  labelled a proxy.
- **Demo data is labelled.** `npm run seed:analytics` projects 30 days of deterministic synthetic
  history through the same code as real events. The dashboard shows a banner when it is included
  and can show real orders only.
- **Freshness is shown:** when the last live event was applied and how long after it happened.
- **Rebuild:** `npm run analytics:rebuild` re-reads each owner's paginated snapshots through the same
  version-guarded writes (safe beside live traffic); `--reset` repairs drift.
- Design record: `docs/adr/0013-event-driven-analytics.md`. Runbook: `docs/runbooks/analytics.md`.
  Index measurements: `docs/performance.md`.

```bash
docker compose up -d --build        # analytics-service is part of the stack now
npm run seed:analytics              # optional labelled demo history
# sign in as admin@canteenq.local, open Analytics
```

## What Phase 7 adds

- **Online payment, test mode only.** At checkout a student can choose "Pay online". The order holds
  the pickup window and food, waits for a verified payment, and is placed only after it. No real
  money is ever taken: Razorpay test keys are required and live keys are refused at startup.
- **Payment service** (now in the core stack): payment attempts, the signed provider webhook, refunds
  and a reconciler that asks the provider about anything left open. It works without a webhook (for
  example when no tunnel is available): the reconciler polls the provider every few seconds.
- **Money safety.** A payment is believed only from the provider (verified webhook, or the
  provider's own answer), with amount and currency checked against the order's price snapshot. A
  payment captured after the order failed, expired or was cancelled is refunded, never rebooked. A
  provider call that gets no answer is looked up before it is repeated, and after bounded tries is
  flagged for a person. Customers who pay twice get the extra payment refunded.
- **Retry.** After a failed payment the student can try again while the order is still waiting and has
  time left; never while an attempt is in doubt or already paid.
- **Two providers behind one interface.** `PAYMENT_PROVIDER=mock` (default) is offline and
  deterministic for CI and demos. `PAYMENT_PROVIDER=razorpay` talks to Razorpay test mode.
- Design record: `docs/adr/0012-test-payments-and-reconciliation.md`. Runbook:
  `docs/runbooks/payments.md`.

### Try a real test payment (Razorpay test mode)

1. Create a free Razorpay account and switch the dashboard to **Test Mode**. Settings, API Keys,
   Generate Test Key. No real money moves and no KYC is needed.
2. Put the keys in your own `.env` (never commit it):

   ```bash
   PAYMENT_PROVIDER=razorpay
   RAZORPAY_KEY_ID=rzp_test_...
   RAZORPAY_KEY_SECRET=...
   ```

3. `docker compose up -d --build payment-service api-gateway`, sign in as a student, choose
   "Pay online", and pay with a Razorpay test card or test UPI id from their docs.
4. Optional, for instant confirmation: expose the gateway with a tunnel and add
   `https://<tunnel>/api/v1/payments/webhook` in Razorpay (Settings, Webhooks) with the secret from
   `PAYMENT_WEBHOOK_SECRET` in your `.env`, and events `payment.captured`, `payment.failed`,
   `refund.processed`, `refund.failed`. Without it the reconciler finds the payment within seconds.

## What Phase 6 adds

- **Kitchen board** (staff, `/staff`): live columns Placed, Accepted, Preparing, Ready, grouped by
  pickup window with what is left to cook per window, a visual and optional sound alert for a new
  order, and a pulse for windows starting soon.
- **Pickup** (staff, `/staff/pickup`): find an order by token number or by scanning the student's QR,
  record the counter payment, hand over once. The lookup only previews.
- **Student tracking:** the order page updates by itself (Socket.io, with slow polling as fallback),
  shows the pickup QR, and has an optional "I am here" check-in.
- **Public token screen** (`/display/<outletId>`): numbers being prepared and ready, no sign-in.
- **No-show:** a ready order not collected 15 minutes after its window ends is marked `NO_SHOW`; the
  student gets one warning (no blocking), and the prepared food is not returned to stock.
- **Notification service:** now part of the core stack, behind the gateway at `/socket.io`.
- Design record: `docs/adr/0011-kitchen-realtime-and-pickup.md`.

Try it (stack running, seeded):

```bash
docker compose up -d --build            # includes notification-service now
npm run seed:demo
cd apps/frontend && npm run dev         # staff@canteenq.local: Kitchen and Pickup
npm run test:e2e                        # kitchen flow with live updates through the gateway
```

## What Phase 5 adds

- **Audited DLQ replay:** `npm run dlq -- depth | list <queue> | replay <queue> --actor <who> [--id <messageId>]`.
  Replays keep the original message id and write an audit document to the owning service's
  `dlqAudit` collection. Run `npm run build:packages` first.
- **Backlog admission:** while commands cannot be sent, the order service accepts checkouts as pending
  up to `OUTBOX_MAX_PENDING` / `OUTBOX_MAX_AGE_MS`, then answers 503. Retries of accepted orders are
  still answered. The order service reports `degraded` (not `down`) when only the broker is down.
- **Visibility:** retry jitter, reliability counters and gauges at `GET /health/metrics` (private
  network), a saga watchdog that logs `ALERT:` for stale or `NEEDS_REVIEW` sagas.
- **Fault tests:** `npm run test:faults` (in process, needs the service containers stopped, like the
  integration suite) and `npm run test:faults:stack` (kills and stops real containers and the broker;
  disposable environments only; also a scheduled/manual workflow, `faults.yml`).
- Runbooks: `docs/runbooks/` (`dlq-replay`, `stuck-saga`, `broker-outage`). Design record:
  `docs/adr/0010-messaging-reliability-and-recovery.md`.

## What Phase 4 adds

- **Order service and checkout saga:** `POST /orders` accepts a cart and returns 202. A saga then
  reserves the pickup window, reserves the food, confirms both and only then marks the order
  `PLACED` with a token number. Any failure releases both reservations; the order is `FAILED` only
  after both releases are acknowledged. A recovery worker re-sends unanswered commands and
  compensates checkouts that pass their deadline.
- **Safe retries:** every checkout carries an `Idempotency-Key` UUID. The same key and body return
  the same order; the same key with a different body is `409`.
- **Cancel:** a student can cancel a `PLACED` order; the window and food are released.
- **Pickup code:** derived from `PICKUP_CODE_SECRET`, only its hash is stored, shown only to the
  student who owns the order. There is no QR yet (Phase 6).
- **Frontend:** add to cart on menu cards, a cart sheet with a navbar badge, a checkout page (review,
  pickup window, confirm, live progress), **Orders** history and an order page with cancel.
- Design record: `docs/adr/0009-checkout-saga-and-orders.md`.

### Order API (through the gateway, prefix `/api/v1`)

| Route                     | Access                                                                     |
| ------------------------- | -------------------------------------------------------------------------- |
| `POST /orders`            | student; `Idempotency-Key` header; `{outletId,slotId,items,paymentMethod}` |
| `GET /orders/mine`        | student; paged                                                             |
| `GET /orders/:id`         | owner (with code), staff of that outlet and admin (without code)           |
| `POST /orders/:id/cancel` | student who owns a `PLACED` order                                          |

### Try checkout

```bash
npm run env:init                                        # adds PICKUP_CODE_SECRET (existing values are kept)
docker compose up -d --build api-gateway order-service slot-service catalog-service
npm run seed:demo
npm run test:e2e                                        # real stack: placed, failed, cancelled, 50 concurrent
cd apps/frontend && npm run dev                         # student1@canteenq.local: Menu, Add, Checkout
```

Deviations: no checkout-specific rate limiter (the gateway's general one applies), online payment
is rejected until its phase, and the cart sheet is a bottom sheet / centred dialog rather than a
side drawer.

## What Phase 3 adds

- **Slot service:** pickup windows per outlet and day, each with a capacity. Opening hours and the
  active flag are copied from the catalog outlet; window length, capacity and booking cutoff are set
  here. Today's and tomorrow's windows are generated automatically and on demand, safely repeatable.
- **No overbooking:** a hold is one conditional update, so a window with 10 places given 50 parallel
  requests ends with exactly 10 holds and 40 refusals. Reserve, confirm and release are RabbitMQ
  commands (the order service drives them from Phase 4). Unconfirmed holds expire, a release that
  arrives first leaves a tombstone, and expiry and confirmation cannot both succeed.
- **Frontend:** a student **Pickup** page with a `SlotPicker` (crowd level, places left, full or closed
  windows disabled, a chosen window re-checked with the server) and an admin **Slots** page
  (settings, generate, per-window capacity and open/closed).
- Design record: `docs/adr/0008-slot-scheduling-and-capacity.md`.

### Slot API (through the gateway, prefix `/api/v1`)

| Route                                 | Access                                                |
| ------------------------------------- | ----------------------------------------------------- |
| `GET /outlets/:id/slots?date=`        | any signed-in user; defaults to today at the outlet   |
| `GET`, `PUT /outlets/:id/slot-config` | admin; window length, capacity per window, cutoff     |
| `POST /outlets/:id/slots/generate`    | admin; `{ "days": 1-7 }`, never rewrites existing     |
| `PATCH /slots/:id`                    | admin; `capacity` (not below held + booked), `status` |

### Try the slots

```bash
docker compose up -d --build api-gateway slot-service   # pick up the Phase 3 services
npm run seed:demo                                       # also creates slots for main-canteen
cd apps/frontend && npm run dev                         # sign in as student1@canteenq.local
```

Open **Pickup** as a student, and **Slots** as `admin@canteenq.local`. The slot service gets outlet
hours from the catalog, so keep `catalog-service` running.

## What Phase 2 adds

- **Catalog service:** outlets, menu items priced in paise, and per-day stock. The seeded
  `main-canteen` menu has 25 dishes across breakfast, lunch, dinner, snacks, and beverages,
  with locally served food photos and attribution on the menu page.
- **Atomic stock reservation:** reserve, confirm and release run as RabbitMQ commands (the order
  service drives them from Phase 4). A multi-item reserve is one transaction, duplicates are
  idempotent, a release that arrives first leaves a tombstone, and a worker expires unconfirmed holds.
  Replies go through an outbox, so they survive a crash or a broker restart.
- **Frontend:** student menu (search, category and veg filters, sold-out and low-stock labels), staff
  stock manager (availability switch, today's limit, own outlet only) and admin menu manager
  (add, edit, delete, availability).
- Design record: `docs/adr/0007-catalog-inventory-concurrency.md`.

### Catalog API (through the gateway, prefix `/api/v1`)

| Route                                               | Access                                                              |
| --------------------------------------------------- | ------------------------------------------------------------------- |
| `GET /outlets`, `/outlets/:id`                      | any signed-in user                                                  |
| `GET /outlets/:id/menu`                             | any signed-in user; filters `category`, `veg`, `q`, `page`, `limit` |
| `POST /outlets`, `PATCH /outlets/:id`               | admin                                                               |
| `POST /menu`, `PATCH /menu/:id`, `DELETE /menu/:id` | admin (delete is a soft delete)                                     |
| `PATCH /menu/:id/availability`, `/menu/:id/stock`   | admin, or staff of that item's outlet                               |

### Try the menu

```bash
docker compose up -d --build api-gateway catalog-service   # pick up the Phase 2 services
npm run seed:demo                                          # users and the demo menu (idempotent)
cd apps/frontend && npm run dev                            # then open http://localhost:5173
```

Open the app at `http://localhost:5173`, not `http://127.0.0.1:5173`. The gateway only allows the
origin in `CLIENT_ORIGIN`, and the browser treats those as different origins. Port 5173 is also
published by the Compose `frontend` container, so stop it first (`docker compose stop frontend`) or the
dev server fails with `EACCES`.

## What Phase 1 adds

- **Auth service:** register (students only), login, rotating refresh with reuse detection, logout,
  `/auth/me`, admin user list, staff creation, user blocking. ES256 access tokens, bcrypt cost 12.
- **Gateway:** explicit route allowlist, bearer validation, header sanitising, per-class rate limits,
  fail-closed account-status check on mutations, request-ID propagation. `/internal/*` is never routed.
- **Frontend:** login and register with validation and animated errors, in-memory access token,
  single-flight refresh (Web Locks across tabs, 409 retry), protected role routes, role-specific shells.
- Design record: `docs/adr/0006-authentication-and-sessions.md`.

### Demo accounts

```bash
npm run seed:demo        # idempotent, refuses to run in production
```

| Role    | Email                                                | Notes                          |
| ------- | ---------------------------------------------------- | ------------------------------ |
| admin   | `admin@canteenq.local`                               | all outlets                    |
| staff   | `staff@canteenq.local`                               | bound to outlet `main-canteen` |
| student | `student1@canteenq.local`, `student2@canteenq.local` |                                |

The shared password is generated into your git-ignored `.env` as `DEMO_PASSWORD`. It is not stored in
the repository. Sign in at <http://localhost:5173/login>.

### Campus canteens

With the local Compose stack running and `npm run seed:demo` complete, run
`npm run seed:campus` to set up Tower Mess, D Cafe, and Sketch Cafe. Each outlet
gets a starter menu with food photos and a dedicated staff account. The script
stores unique passwords in `.secrets/campus-staff.json` and reuses them on
subsequent runs. Staff use the same sign-in page as students.

The starter dishes, prices, and 08:00–20:00 hours are sample data. Set the actual
menu and hours through the administrator before using these outlets on campus.

### Auth API (through the gateway, prefix `/api/v1`)

| Route                                                                   | Access                               |
| ----------------------------------------------------------------------- | ------------------------------------ |
| `POST /auth/register`, `/auth/login`                                    | public, rate limited, student only   |
| `POST /auth/refresh`, `/auth/logout`                                    | refresh cookie, allowed-Origin check |
| `GET /auth/me`                                                          | bearer                               |
| `GET /admin/users`, `POST /admin/staff`, `PATCH /admin/users/:id/block` | admin only                           |

Error shape: `{ "success": false, "error": { "code", "message", "details?" }, "requestId" }`. Specific
reasons (for example `ACCOUNT_BLOCKED`, `REFRESH_IN_PROGRESS`, `TOKEN_REUSED`) are in `error.details.reason`.

### Stack tests

`npm run test:stack` drives the real gateway and containers (login for every role, rotation and reuse,
blocking, header spoofing, internal routes unreachable, auth port not published). It needs the full
stack and the seed:

```bash
docker compose up -d --build --wait
npm run seed:demo
npm run test:stack
```

The gateway allows 40 auth requests per minute per IP by default (`RATE_LIMIT_AUTH_LIMIT` in `.env`).

## What exists in Phase 0

- npm workspaces monorepo, strict TypeScript, ESLint (flat config), Prettier, CI.
- Shared packages: `contracts` (Zod message envelope, error codes, service registry), `logger`
  (Pino with redaction), `http-common` (env validation, request IDs, error envelope, health,
  graceful shutdown, startup backoff, Mongo connect), `messaging` (RabbitMQ topology with retry and
  DLQ, confirmed publisher, consumer, outbox relay, inbox).
- Eight service skeletons (`gateway`, `auth`, `catalog`, `slot`, `order`, `payment`, `notification`,
  `analytics`) that expose only `/health/live` and `/health/ready`, plus the gateway's
  `/api/v1/health`. **There are no domain endpoints yet.**
- Docker Compose: authenticated MongoDB replica set `rs0`, six per-service users, RabbitMQ with a
  dedicated vhost and per-service users, persistent volumes.
- Frontend shell: theme tokens, Playfair Display and Inter, dark mode, page transitions. It shows
  platform status only. No product screens exist yet.

## Prerequisites

- Node.js 22 (developed on 22.11.0, see `.nvmrc`) and npm 10.9+. On Windows PowerShell use `npm.cmd`
  if the execution policy blocks `npm`.
- Docker with Compose v2.
- Ports free on loopback: 27017 (MongoDB), 5672 and 15672 (RabbitMQ). Free on all interfaces: 4000
  (gateway) and 5173 (frontend).

`npm` prints `EBADENGINE` warnings on Node 22.11.0 because a few transitive dev dependencies ask for
22.13+. They are warnings only (see ADR 0005).

## Run it

```bash
npm ci
npm run env:init                 # generates .env, Mongo keyfile and RabbitMQ definitions (git-ignored)
docker compose up -d --build     # core profile: mongodb, rabbitmq, gateway, auth, catalog, slot, order, frontend
docker compose ps
curl http://localhost:4000/api/v1/health
```

Open <http://localhost:5173> for the frontend shell. RabbitMQ management is at
<http://localhost:15672> (user and password are `RABBITMQ_ADMIN_*` in `.env`).

Follow logs of one service: `docker compose logs -f order-service`.

Optional profiles (not part of core):

```bash
ANALYTICS_URL=http://analytics-service:4007 docker compose --profile analytics up -d --build
```

Stop everything, keeping data: `docker compose down`.

> **Warning:** `docker compose down -v` deletes the MongoDB and RabbitMQ volumes and all local data.
> Never run it unless you intend to start from scratch. Automation in this repository does not run it
> on your machine.

## Develop on the host

```bash
docker compose up -d mongodb mongo-init rabbitmq   # infrastructure only
npm run dev                                        # gateway, auth, catalog, slot, order + frontend, hot reload
npm run dev -- auth gateway                        # a subset
```

Host connections use `directConnection=true` because the replica set advertises the in-network name
`mongodb:27017`. Example host URI (also in `.env.example` and each `services/*/.env.example`):
`mongodb://<user>:<password>@127.0.0.1:27017/<db>?authSource=<db>&directConnection=true`.
Never use `localhost` for these connections from inside a container.

## Checks

```bash
npm run lint
npm run typecheck
npm test                    # unit tests: all packages, services and the frontend
npm run test:integration    # needs: docker compose up -d --wait mongodb rabbitmq && docker compose run --rm mongo-init
npm run test:concurrency    # same infrastructure: parallel transactions against the slot service
npm run test:persistence    # restarts mongodb and rabbitmq, verifies data survived
npm run test:stack          # live stack: see "Stack tests" above
npm run test:e2e            # live stack, seeded: checkout saga across the real services
npm run test:faults         # in-process fault injection (same infrastructure and container rule)
npm run test:faults:stack   # live stack: kills/stops services and RabbitMQ. Disposable environments only
```

`npm run test:integration` also covers the auth service, the gateway and the catalog service against
the real MongoDB and RabbitMQ (in-process apps, so only `mongodb` and `rabbitmq` need to be running).

Two things to know before running it on a machine where the full stack is up:

- The catalog, slot and order tests start their own consumers and outbox relay on the real
  `catalog.commands.v1`, `slot.commands.v1` and `order.events.v1` queues and the same databases. If
  the Compose `catalog-service`, `slot-service` or `order-service` container is running, it competes
  for those messages and publishes the outbox rows the tests expect to still be pending. Run
  `docker compose stop catalog-service slot-service order-service` first and `docker compose start
catalog-service slot-service order-service` afterwards. CI starts only `mongodb` and `rabbitmq`, so it is not
  affected.
- `catalog-broker-restart.test.ts` stops and starts the real `rabbitmq` container with
  `docker compose` (it always starts it again). Other running services reconnect on their own.

Run the [distributed verification commands](docs/runbooks/distributed-testing.md) against a
disposable Compose project to exercise load, replicas, browser roles, and data recovery.

### Infrastructure bootstrap order

1. `npm run env:init` writes `.env`, `infrastructure/mongodb/keyfile` and
   `infrastructure/rabbitmq/definitions.json`. It is idempotent: existing values are kept. `--force`
   regenerates everything and breaks existing volumes (ADR 0002).
2. `mongodb` starts with `--auth --replSet rs0 --keyFile`. The entrypoint copies the keyfile into the
   container with the required owner and mode, because a Windows bind mount cannot.
3. `mongo-init` runs `infrastructure/mongodb/bootstrap.js`: initiate `rs0` if needed, wait for a
   writable primary, create or update one `readWrite` user per service database.
4. `rabbitmq` imports users, the `canteenq` vhost and permissions from `definitions.json` on every
   start.
5. Services start only after `mongo-init` completed and RabbitMQ is healthy, and also retry both
   connections with backoff at runtime. Compose ordering is not relied on for recovery.

## Repository layout

```text
apps/frontend                 React shell
services/*                    eight service skeletons (generated by scripts/new-service.mjs)
packages/{contracts,logger,http-common,messaging}
infrastructure/{mongodb,rabbitmq}
tests/integration             tests against real MongoDB and RabbitMQ
docs/adr                      architecture decision records
scripts                       env-init, new-service, dev, verify-persistence
```

## Security notes

- Secrets are generated locally into git-ignored files. `.env.example` files hold placeholders only.
- Only the gateway (4000) and frontend (5173) are published on all interfaces. MongoDB and RabbitMQ
  are bound to `127.0.0.1`.
- Containers run as a non-root user with all capabilities dropped and `no-new-privileges`.
- Logs redact authorization headers, cookies, passwords, tokens and pickup codes.

## Known limitations and deviations (Phase 0)

See the Phase 0 report in the project hand-off. Short version: Vite 6 / Vitest 3 / React 18 / TypeScript
5.9 are used because of the Node 22.11 host and typescript-eslint support; `packages/observability`
was deferred to Phase 9; RabbitMQ AMQP is also bound to loopback for host
tests; Docker Compose is not a production HA orchestrator.
