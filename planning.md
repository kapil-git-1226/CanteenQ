# CanteenQ — implementation plan (microservices edition)

> Single source of truth for a new build. Supersedes the modular-monolith plan. This is a specification, not evidence of implemented functionality or measured performance.

## 0. Instructions for the coding agent

Work one phase at a time, starting at Phase 0. Do not proceed until the user explicitly approves. Before each phase inspect the repository, state the goal, files and dependencies; after it report exact commands, actual test output, checklist status, deviations, unresolved risks and suggested conventional commit. Never claim a test passed without running it. Use strict TypeScript, small modules, Zod validation, meaningful errors, no hardcoded secrets, and business logic outside controllers/UI. Write tests with each feature. Preserve the UI specification in section 10. If a dependency or provider is unavailable, document the blocker rather than fabricating results. Keep an ADR for changes to contracts or architecture. Do not commit secrets or automatically push. Use npm workspaces and lockfile; on Windows PowerShell use `npm.cmd` if execution policy blocks npm. Commands below are target scripts to implement, not existing commands.

## 1. Product and scope

CanteenQ enables campus students to preorder food, select a pickup window and track preparation; kitchen staff operate a live slot-grouped board and verify collection; administrators manage menus, outlets, capacity, staff and operational analytics. Start with one outlet, but scope every record and staff permission by outlet. Core guarantees: no slot overbooking, no negative stock, no duplicate checkout effects, recoverable distributed checkout. Pilot with 20–60 consenting users if feasible; measure physical queue wait, adoption, repeat usage and no-shows against a baseline. No invented pilot metrics. Non-goals: delivery, native apps, ML, loyalty, wallet. Walk-in assisted ordering, workload-based capacity and batch optimization beyond simple grouping are future enhancements; MVP capacity covers online orders only, so do not claim total canteen throughput optimization.

| Role | Permissions |
|---|---|
| student | browse, cart, checkout, own history/tracking, cancel before acceptance, own pickup code |
| staff | assigned outlet only: kitchen board, accept/prepare/ready, verify pickup, record counter payment, stock/availability |
| admin | all outlets, menu/outlet/slot configuration, staff provisioning, user blocking, analytics |

Faculty customers may use the student/customer role; staff means kitchen operator, not faculty. Public registration creates students only. Pay-at-counter is the initial MVP; online Razorpay test mode follows. Cancellation allowed only while PLACED (before acceptance); prepared food is never returned to available stock on no-show. No-show policy defaults to warning, admin blocking optional.

## 2. Architecture and stack

Seven independently deployable domain services plus gateway; one React frontend. Monorepo is a source organization choice, not a shared runtime. Node.js supported LTS (pin exact version in Phase 0), Express, TypeScript strict, Mongoose, Zod, Pino, Helmet, CORS, bcrypt, JWT, cookie-parser; React 18+, Vite, Tailwind, Framer Motion, Router, TanStack Query, Zustand, React Hook Form, Lucide, Recharts, Axios, Socket.io. RabbitMQ for durable asynchronous commands/events; REST for immediate reads and payment initiation. MongoDB replica set for local ACID transactions. Docker Compose for local orchestration; Redis optional for multi-instance gateway rate limiting and Socket.io adapter, not a correctness dependency. Agenda or Mongo-backed leased workers for schedules; choose leased workers initially to avoid an extra scheduler dependency. Vitest, Supertest, React Testing Library, Playwright, k6, GitHub Actions. OpenAPI and AsyncAPI contracts. Prometheus, Grafana, OpenTelemetry and Jaeger in optional local profile. No Kubernetes required.

| Service | Port (internal) | Exclusive ownership |
|---|---:|---|
| gateway | 4000 | routing, edge auth, rate limits; no domain DB |
| auth | 4001 | users, sessions, role/outlet assignment |
| catalog | 4002 | outlets, menu, daily inventory, stock reservations |
| slot | 4003 | slot configuration projection, slots, capacity reservations |
| order | 4004 | orders, tokens, kitchen state, checkout/cancellation sagas |
| payment | 4005 | payment attempts, webhooks, refunds, reconciliation |
| notification | 4006 | Socket.io connections; no durable domain DB in MVP |
| analytics | 4007 | event projections and reports |

```mermaid
flowchart TD
 UI[React student / kitchen / admin] --> GW[API Gateway]
 GW --> A[Auth]
 GW --> C[Catalog]
 GW --> S[Slot]
 GW --> O[Order]
 GW --> P[Payment]
 GW --> N[Notification / Socket.io]
 GW --> X[Analytics]
 A --> AD[(auth DB)]
 C --> CD[(catalog DB)]
 S --> SD[(slots DB)]
 O --> OD[(orders DB)]
 P --> PD[(payments DB)]
 X --> XD[(analytics DB)]
 A <--> B[RabbitMQ]
 C <--> B
 S <--> B
 O <--> B
 P <--> B
 B --> N
 B --> X
 P <--> R[Razorpay test mode]
```

Each service owns its schema and migrations/indexes, has separate credentials restricted to its DB, independently starts, builds and deploys. No shared Mongoose models, cross-service population, direct foreign DB access or cross-service transactions. Shared packages only versioned contracts and generic infrastructure. A single local MongoDB replica set with six logical databases is sufficient; it is a shared infrastructure failure domain, not independent HA. Production can split deployments without changing service contracts. No need to manually create databases in Compass.

## 3. Repository and infrastructure

```text
canteenq/
  planning.md README.md package.json package-lock.json .env.example
  apps/frontend/
  services/{api-gateway,auth-service,catalog-service,slot-service,order-service,payment-service,notification-service,analytics-service}/
  packages/{contracts,logger,messaging,observability,http-common}/
  infrastructure/{mongodb,rabbitmq,prometheus,grafana,tracing}/
  tests/{contract,e2e,concurrency,fault-injection,load}/
  docs/{architecture,adr,api,events,performance,runbooks}/
  compose.yaml compose.prod.yaml .github/workflows/ci.yml
```

Every service: `package.json`, `tsconfig.json`, `.env.example`, `Dockerfile`, `src/app.ts`, `src/server.ts`, `src/config/{env,db,logger}.ts` (db only where needed), `routes/`, `controllers/`, `domain/`, `services/`, `repositories/`, `models/`, `middleware/`, `validators/`, `events/{publishers,consumers}/`, `workers/`, `tests/{unit,integration}/`; omit irrelevant directories. Order adds `sagas/`, payment adds `providers/`, notification adds `sockets/`, analytics adds `projections/`. Frontend: `src/{styles,lib,store,hooks,components/{ui,layout,domain},features,pages/{public,student,staff,admin}}`, `main.tsx`, `App.tsx`, `routes.tsx`.

### Local provisioning

Use official pinned MongoDB and RabbitMQ images, custom multi-stage non-root Node service images. Compose private network DNS names `mongodb`, `rabbitmq`, service names above. Expose only frontend 5173 and gateway 4000 by default; bind optional Compass 27017 and RabbitMQ management 15672 to loopback. MongoDB single-node replica set `rs0` with persistent volume, authentication and replica-set keyfile (restricted permissions); bootstrap idempotently initializes replica set, waits for writable primary, provisions six users with readWrite on their own DB only, creates no public root access. Document bootstrap ordering and fresh-volume vs existing-volume behavior; test authenticated startup. Use `mongodb:27017` as advertised replica member inside Compose; for host Compass use a loopback port and `directConnection=true` in local single-node mode or configure resolvable hostname; do not use localhost inside containers. Verify transaction support before starting domain services. RabbitMQ durable storage, dedicated vhost, least-privilege users, health checks. Service startup retries with backoff; Compose health dependencies are not a substitute for runtime recovery. Secrets generated locally into ignored files; example files placeholders only. Seed scripts idempotent, demo data separate from production.

Target commands (implement scripts in Phase 0):
```bash
npm ci
npm run env:init
 docker compose up -d --build
 docker compose ps
 docker compose logs -f order-service
npm run seed:demo
npm run lint
npm run typecheck
npm test
npm run test:integration
npm run test:e2e
npm run test:concurrency
npm run test:faults
npm run test:load
 docker compose --profile observability up -d
 docker compose down
```

`docker compose down -v` destroys local data; document explicit warning and never run automatically. Provide `npm run dev` for host frontend and selected services with documented host connection URIs. Profiles: core (gateway/auth/catalog/slot/order/frontend), realtime, payments, analytics, observability; enable progressively, final default demo includes all business services. CI uses real Mongo replica set and RabbitMQ for integration; memory replica set acceptable for isolated tests. Persist Mongo and RabbitMQ volumes; test restart and backup/restore.

## 4. Domain models and invariants

All IDs opaque strings across contracts, ObjectId internally where useful. UTC instants, serviceDate in Asia/Kolkata, integer paise, positive integer quantities, bounded cart size (20 distinct items, 10 each), aggregate duplicate item IDs before reservation. All mutable records timestamps/version where needed. No hard deletes of referenced items. Validate outlet consistency and derive prices server-side. Use unique indexes before accepting traffic; migrations/index creation explicit in production.

| Owner / collection | Fields and indexes |
|---|---|
| auth.users | name, email lowercase unique, passwordHash, role, rollNo?, phone?, outletId?, isBlocked, noShowCount, tokenVersion, timestamps; role/outlet index |
| auth.sessions | userId, familyId, tokenHash unique, expiresAt, consumedAt, revokedAt, userAgent; userId/familyId index; TTL only after reuse detection retention window |
| catalog.outlets | name, location, timezone, openTime, closeTime, active, configVersion |
| catalog.menuItems | outletId, name, description, category, imageUrl, pricePaise, isVeg, isAvailable, dailyStockLimit nullable, prepTimeMins, version; outlet/category/availability index |
| catalog.inventory | outletId, menuItemId, serviceDate, limit nullable, held, allocated, available nullable, version; unique outlet/item/date |
| catalog.stockReservations | orderId unique, outletId, serviceDate, items with qty and price/name snapshots, state, expiresAt, version; state/expiry index |
| slots.slotConfigs | outletId unique, open/close, durationMins, defaultCapacity, timezone, active, version; sourced from catalog outlet lifecycle, slot service owns scheduling fields |
| slots.slots | outletId, serviceDate, startTime, endTime, startsAt, endsAt, capacity, held, booked, status, version; unique outlet/date/start; outlet/date/status index |
| slots.reservations | orderId unique, slotId, outletId, state, expiresAt, version; slotId/state and state/expiry indexes |
| orders.orders | userId, outletId, slotId, serviceDate, slotStart/End snapshots, items snapshots, totalPaise, tokenNumber nullable, pickupCodeHash, encrypted pickupCode or securely retrievable token, status, paymentStatus, paymentMethod, history, checkInAt?, readyAt?, pickedUpAt?, version, idempotencyKey, requestHash; unique userId/key; partial unique outlet/date/token; userId/createdAt and outlet/slot/status indexes |
| orders.counters | unique `_id=outletId:serviceDate`, seq |
| orders.sagas | orderId, kind, state, step, stepVersion, reservation IDs, deadline, attempts, nextAttemptAt, lastError, leaseUntil; unique orderId/kind; state/nextAttemptAt index |
| payments.attempts | orderId, attemptNo, amountPaise, currency INR, providerOrderId, providerPaymentId, status, providerReceipt, version; unique orderId/attemptNo, partial unique provider IDs |
| payments.webhooks | providerEventId unique, payloadHash, receivedAt, status, attempts; store minimal sanitized payload |
| payments.refunds | orderId, paymentId, refundKey unique, providerRefundId, amountPaise, status, attempts, nextAttemptAt |
| analytics.orderFacts | orderId unique, outletId, slotId, date, items snapshots, total, payment status, lifecycle timestamps, status, version; outlet/date/status index |
| analytics.slotFacts | slotId unique, outletId, date, capacity, held, booked, version |
| analytics.paymentFacts | paymentId unique, orderId, amount, captured/refunded amounts, version |

Each durable producer has `outbox` (eventId unique, type, payload, state, attempts, nextAttemptAt, leaseUntil, publishedAt; pending index); each durable consumer has `inbox` unique consumerName/messageId with processing result. Keep dedup records at least as long as replay horizon; initial 30 days for published outbox, 90 days for inbox, no automatic deletion of unresolved records; archival and replay policy documented. Do not TTL-delete active reservations: expiry requires business compensation. Jobs use lease + fencing/version or atomic state guards; lease expiry alone does not guarantee exclusivity.

Inventory invariant for finite stock: available + held + allocated = limit, all nonnegative; allocated includes consumed food, not returned on pickup/no-show. Unlimited stock uses null available but still reservation records. Stock adjustments cannot reduce limit below held+allocated. Slot invariant held+booked <= capacity; booked includes fulfilled/no-show historical occupancy, cancellation before cutoff may decrement booked; after cutoff retain historical booking and record cancellation separately. Capacity reductions below held+booked rejected. Outlet configuration changes apply to future unbooked slots; never silently rewrite booked windows.

### Local concurrency algorithms

Slot reserve transaction: find existing reservation by orderId; if same request return previous result; if different reject. Conditional update `status=open`, `startsAt > now+cutoff`, outlet matches, `$expr: {$lt:[{$add:['$held','$booked']},'$capacity']}`; `$inc:{held:1}`; insert HELD reservation and outbox in same session. No match => business rejection. Confirmation atomically changes HELD to CONFIRMED and moves held to booked. Release/expire changes reservation state once and adjusts counters in same transaction. Catalog similarly reserves all cart items in one local transaction, sequentially in sorted item ID order, conditional available >= qty and menu available, decrement available/increment held; capture authoritative price snapshots. Confirm moves held to allocated; release reverses only eligible holds/allocations. Recheck expiry and state in conditional updates; expired holds cannot be confirmed. Use `session.withTransaction`, bounded transient retries, no external I/O inside transaction callback. Handle duplicate key races by rereading committed result outside aborted transaction. Token increment and order confirmation in same order DB transaction; unique index protects outlet/day/token. All order transitions CAS on expected status/version, append history and outbox atomically. No in-memory mutex for correctness. Reservation IDs and request hashes protect against duplicate commands even if inbox retention expires.

## 5. State machines and distributed checkout

```mermaid
stateDiagram-v2
 [*] --> PENDING_CHECKOUT
 PENDING_CHECKOUT --> PLACED: reservations confirmed / payment eligible
 PENDING_CHECKOUT --> FAILED: compensation complete
 PENDING_CHECKOUT --> COMPENSATING: failure or expiry
 COMPENSATING --> FAILED
 PLACED --> ACCEPTED
 PLACED --> CANCEL_PENDING: student cancellation wins CAS
 CANCEL_PENDING --> CANCELLED: compensation complete
 ACCEPTED --> PREPARING
 PREPARING --> READY
 READY --> PICKED_UP
 READY --> NO_SHOW
```

Reservation states: HELD -> CONFIRMED -> RELEASED (only eligible cancellation); HELD -> EXPIRED/RELEASED; terminal tombstones prevent late reserve/confirm resurrecting a released order. If release arrives before reserve, create a terminal tombstone keyed by orderId. Payment states: NOT_REQUIRED/PAY_AT_COUNTER, PENDING, UNKNOWN, CAPTURED, FAILED, REFUND_PENDING, REFUNDED; provider state verified independently. Saga states: RUNNING, WAITING_PAYMENT, CONFIRMING, COMPENSATING, COMPLETED, FAILED, NEEDS_REVIEW. Separate state machines; no kitchen entry until order PLACED. Pay-at-counter order can be PLACED with payment due; staff records payment before pickup. No-show only READY after slot end +15 min, CAS against pickup; retain prepared stock allocation and historical slot utilization; publish no-show event for auth warning count. Staff must resolve overdue non-ready orders separately, not mark them no-show automatically. QR contains random high-entropy opaque code, no PII; manual token scoped to outlet/date and staff authorization; rate limit verification; verify and mark picked up atomically with READY predicate. Record optional check-in separately; no physical wait claim without actual check-in.

### Checkout contract and orchestration

`POST /api/v1/orders` with `Idempotency-Key` UUID and `{outletId,slotId,items:[{menuItemId,qty}],paymentMethod:'PAY_AT_COUNTER'|'ONLINE'}`. Authenticate before idempotency lookup; canonical normalized payload hash. Same user/key/hash returns existing order; changed hash 409. Initial response 202 with `{orderId,status:'PENDING_CHECKOUT',statusUrl}`; poll GET order or receive socket invalidation. A business conflict later appears as FAILED with machine-readable reason, not retroactive HTTP 409. Direct internal slot reserve API/test may return 409; end-to-end async test checks terminal outcomes. Client persists key across retries of same attempt; new deliberate checkout gets new key.

Order service creates pending order + saga + outbox command in one transaction. Saga advances on matching reply events using CAS step/version; duplicate or stale replies ignored or reconciled, never regress state. Commands use stable operation IDs per step. Deadline initially min(now+10min, slot start minus cutoff); reject if too little time to finish (minimum 60s). Slot and stock share deadline; use UTC clocks, synchronized hosts. Confirm reservations only before expiry; once confirmed, they are not auto-expired. Order recovery owns release of confirmed reservations if checkout fails. Do not confirm order until both confirmation replies received and payment condition satisfied. If one confirmation succeeds and other fails, compensate both. A timeout is UNKNOWN, not a definitive failure; retry same command/query authoritative status and reconcile. Persist nextAttemptAt and attempts, recover on restart. After deadline issue idempotent releases, including for unknown outcomes; terminal tombstones prevent delayed commands from resurrecting reservations. If payment is captured after expiry, refund, never silently rebook. A stuck compensation stays COMPENSATING/NEEDS_REVIEW and alerts; never report resources released until confirmed.

```mermaid
sequenceDiagram
 participant U as Student
 participant O as Order/Saga
 participant S as Slot
 participant C as Catalog
 participant P as Payment
 U->>O: POST checkout + idempotency key
 O-->>U: 202 pending
 O->>S: reserve slot command
 S-->>O: slot.reserved
 O->>C: reserve stock command
 C-->>O: inventory.reserved + snapshots
 opt online payment
 O->>P: initiate payment command
 P-->>O: payment.initiated
 U->>P: checkout via gateway/provider
 P-->>O: payment.captured (verified)
 end
 O->>S: confirm reservation
 S-->>O: slot.confirmed
 O->>C: confirm reservation
 C-->>O: inventory.confirmed
 O->>O: local transaction token + PLACED + outbox
 O-->>U: confirmed via poll/socket
```

All inter-service arrows above are RabbitMQ commands/replies except client HTTP/provider interaction. Payment UI gets provider order details from authorized GET payment attempt; provider amount sourced from order snapshot, never client. Counter flow skips payment service until online feature enabled.

```mermaid
sequenceDiagram
 participant O as Order/Saga
 participant S as Slot
 participant C as Catalog
 participant P as Payment
 O->>S: reserve
 S-->>O: reserved
 O->>C: reserve
 C-->>O: rejected or unknown
 O->>O: persist COMPENSATING
 O->>C: release (including tombstone)
 O->>S: release
 C-->>O: released
 S-->>O: released
 opt captured payment exists or arrives late
 O->>P: refund command
 P-->>O: refund confirmed
 end
 O->>O: FAILED only after compensation settled
```

| Step | Failure/recovery |
|---|---|
| Create order | local transaction aborts; retry same key; unknown commit reread |
| Reserve slot | full/closed/cutoff => fail; timeout retry same operation or release tombstone |
| Reserve inventory | insufficient => release slot; unknown => release both after deadline |
| Initiate payment | provider timeout => reconcile by receipt/provider ID; no blind duplicate creation |
| Payment outcome | verify webhook or provider fetch; pending/unknown not failure; deadline release holds and refund any later capture |
| Confirm reservations | one expired/rejected => release both and refund captured payment |
| Final order commit | retry local transaction; if durable confirmation cannot complete, reconcile before compensation; never refund a committed valid order |
| Cancel PLACED | CAS to CANCEL_PENDING wins against acceptance; release eligible resources, refund if paid; finish only on acknowledgements |
| Broker/service crash | durable outbox and saga state resume; no external effects in transaction callback |
| Compensation failure | bounded retries then alert/manual replay; retain pending state and audit |

Payment external side effects cannot be made atomic with MongoDB. Persist intent before provider call; reconcile ambiguous create/refund responses using provider-supported lookup/idempotency features (verify current Razorpay capabilities before implementation; do not assume all endpoints support idempotency). If lookup cannot establish outcome, NEEDS_REVIEW, no blind retry. Verify raw-body HMAC webhook signature before parsing; verify amount, currency, provider order/payment IDs and captured status; unique event IDs plus CAS prevent duplicate effects. Browser callback is not proof of payment. Use test mode only; no real charges. Reconcile pending/unknown/refund states periodically. Refund late captures even after order marked FAILED; track refund pending separately and notify user.

## 6. Messaging and reliability

RabbitMQ topic exchange `canteenq.events.v1`, direct exchange `canteenq.commands.v1`; durable per-service queues (`slot.commands.v1`, `catalog.commands.v1`, `payment.commands.v1`, `order.events.v1`, `auth.events.v1`, `notification.events.v1`, `analytics.events.v1`, `slot.events.v1`), durable retry queues with TTL and dead-letter routing back to original queue, per-queue DLQ. Commands route to one owner; events fan out to independent queues. Persistent messages, publisher confirms and mandatory routing (handle unroutable returns), manual ack after durable processing. Prefetch 10 initially, tune with measurements. Retry transient failures with jitter and bounded delays (1s, 5s, 30s, 2min, 10min); business rejection publishes a result and acks, invalid contract goes DLQ; do not infinite requeue. Retry publishing must be confirmed before ack original. Broker outage leaves outbox pending; readiness reports degraded, new checkout may be accepted as pending only if durable local state available and backlog within configured limits, otherwise 503. At-least-once delivery, not exactly once. Consumer dedup and business update/outbox same local transaction. Notification is best-effort live invalidation, authoritative reads recover lost messages. Analytics uses aggregate version and full snapshots; ignore older versions, reconcile gaps with owner API. Do not assume global event order. Outbox relay leases records, publishes, marks sent only after confirm; crash after publish creates duplicate handled by inbox. Monitor oldest pending age and DLQ. Replay tooling preserves message IDs for failed deliveries; intentional projection rebuild uses isolated consumer namespace and owner snapshots. Never replay payment side effects blindly.

```mermaid
flowchart LR
 T[Local DB transaction] --> D[(Domain record)]
 T --> O[(Outbox)]
 O --> W[Leased relay]
 W --> B[RabbitMQ publisher confirm]
 B --> C[Consumer]
 C --> I[(Inbox + domain update + outbox)]
 I --> A[ACK]
 C --> R[Retry queue]
 R --> C
 R --> L[DLQ after limit]
```

Envelope (Zod discriminated unions in `packages/contracts`, JSON schema/AsyncAPI generated):
```json
{"messageId":"uuid","kind":"command","type":"slot.reserve","version":1,"occurredAt":"2026-12-01T06:00:00Z","producer":"order-service","correlationId":"order-id","causationId":"prior-message-id","aggregateId":"order-id","aggregateVersion":1,"payload":{"orderId":"order-id","outletId":"outlet-id","slotId":"slot-id","expiresAt":"2026-12-01T06:10:00Z","operationId":"order-id:slot-reserve"}}
```
```json
{"messageId":"uuid","kind":"event","type":"slot.reserved","version":1,"occurredAt":"2026-12-01T06:00:01Z","producer":"slot-service","correlationId":"order-id","causationId":"command-id","aggregateId":"reservation-id","aggregateVersion":1,"payload":{"orderId":"order-id","reservationId":"reservation-id","slotId":"slot-id","state":"HELD","expiresAt":"2026-12-01T06:10:00Z","operationId":"order-id:slot-reserve"}}
```

| Command / producer -> owner | Reply events / payload additions |
|---|---|
| slot.reserve/confirm/release; order -> slot | slot.reserved/confirmed/released/reservation_failed/expired; reservationId, slotId, state, reasonCode |
| inventory.reserve/confirm/release; order -> catalog | inventory.reserved/confirmed/released/reservation_failed/expired; reservationId, items snapshots, totalPaise, state, reasonCode |
| payment.initiate/refund; order -> payment | payment.initiated/captured/failed/unknown/refunded/refund_failed; attemptId, provider IDs where necessary, amountPaise, state |
| order lifecycle; order -> events | order.created/confirmed/accepted/preparing/ready/picked_up/cancelled/no_show/failed; sanitized order snapshot, version, timestamps, outletId, userId for authorized routing |
| catalog outlet/menu changes | outlet.updated, menu.availability_changed; ID, version, safe snapshot |
| slot capacity changes | slot.updated; slotId, outletId, date, held, booked, capacity, version |
| auth changes | user.blocked, user.role_changed; userId, tokenVersion, outletId |

All reserve commands include outlet/order/date/deadline and normalized request hash; confirm/release include operationId and reservation identity; failure events include stable reason codes. Order events never contain pickup secrets, passwords or payment credentials. Auth consumes no-show events with dedup. Slot consumes outlet lifecycle events, validates active outlet and reconciles projection on startup. Document compatibility: additive optional fields within v1; breaking changes new version and parallel consumers during rollout.

## 7. HTTP contracts and security

Gateway `/api/v1`; success `{success:true,data,meta?}`, error `{success:false,error:{code,message,details?},requestId}`. 400 invalid, 401 unauthenticated, 403 unauthorized, 404 not found, 409 state/idempotency conflict, 429 rate limit, 503 unavailable, 202 async accepted. Pagination default 20 max 100, stable sort. Zod allowlist filters, never pass user objects into Mongo queries. OpenAPI at `/api/docs`, per-service specs merged at build; internal routes not exposed. Correlation ID generated/validated at gateway, propagated in HTTP and messages. Timeouts default 2s internal reads, bounded retries only safe reads or idempotent operations, circuit breaker on repeated transient errors; no circular synchronous chains.

| Public route (prefix /api/v1) | Owner / authorization / contract |
|---|---|
| POST /auth/register, /auth/login | auth public; name/email/password or email/password; student only; access token + refresh cookie |
| POST /auth/refresh, /auth/logout; GET /auth/me | auth; cookie rotation/logout, bearer me |
| GET /outlets, /outlets/:id | catalog authenticated; outlet metadata |
| POST /outlets; PATCH /outlets/:id | catalog admin; name/location/open/close/active |
| GET /outlets/:id/menu?category=&veg=&q= | catalog authenticated; paginated safe menu |
| POST /menu; PATCH /menu/:id; DELETE /menu/:id | catalog admin; name/category/pricePaise/etc; soft disable |
| PATCH /menu/:id/availability; PATCH /menu/:id/stock | catalog staff scoped/admin; boolean or serviceDate/newLimit; reject below allocated+held |
| GET /outlets/:id/slots?date= | slot authenticated; times/capacity/held/booked/crowd |
| PUT /outlets/:id/slot-config; POST /outlets/:id/slots/generate; PATCH /slots/:id | slot admin; duration/capacity/cutoff/status; safe edits |
| POST /orders | order student; checkout contract section 5; 202 |
| GET /orders/mine; GET /orders/:id | order owner or scoped staff/admin; status, safe snapshots, own pickup code only |
| POST /orders/:id/cancel | order owner; 202 cancellation pending or 409 |
| POST /orders/:id/check-in | order owner or scoped staff; idempotent timestamp, optional physical arrival measurement |
| PATCH /orders/:id/status | order scoped staff/admin; target status, expectedVersion |
| GET /staff/orders?outletId=&slotId=&status= | order scoped staff/admin; kitchen list |
| POST /staff/orders/verify-pickup | order scoped staff/admin; outlet/date/token or QR; preview only, no mutation |
| POST /staff/orders/:id/pickup; POST /staff/orders/:id/counter-payment | order scoped staff/admin; expectedVersion, verify code/token, payment due check |
| GET /payments/orders/:orderId | payment owner/admin; safe attempt state/provider checkout details |
| POST /payments/orders/:orderId/retry | payment owner; only if saga permits, no active ambiguous attempt; 202 |
| POST /payments/webhook | payment provider signature, raw body; no JWT; durable acceptance |
| GET /admin/analytics/{overview,peak-hours,top-items,wait-times,no-shows} | analytics admin; outlet/from/to, bounded range |
| GET /admin/users; POST /admin/staff; PATCH /admin/users/:id/block | auth admin; role filter, staff outlet, block boolean |

Internal REST only where needed: `GET /internal/outlets/:id` catalog; `GET /internal/slots/:id` slot; `GET /internal/orders/:id/access` order for notification room authorization/payment owner verification; `GET /internal/orders/:id/checkout` order for payment authoritative amount/state; `GET /internal/reservations/:orderId` slot/catalog reconciliation; `GET /internal/payments/:orderId` payment reconciliation; paginated versioned owner snapshots for analytics rebuild. Internal calls use short-lived service JWT with audience and allowlisted scopes, separate signing keys/credentials; no trust based solely on network. Public bearer JWT validated at gateway and service (issuer/audience/expiry/algorithm), role and outlet checked at owner. Gateway strips spoofed identity headers. Use asymmetric access signing (auth private key, others public), 15min TTL; refresh opaque random token hashed, 7 days, rotate atomically with reuse detection and family revocation. Frontend single-flight refresh across concurrent requests; coordinate tabs or handle rotation race explicitly. Block/role change revokes refresh and increments tokenVersion; sensitive mutations check current auth status via bounded internal lookup or fail closed, sockets disconnect on revocation event; document short access-token staleness for reads. Password bcrypt cost 12, optional verified college email domain; domain suffix alone is not verification. Secure httpOnly cookie, SameSite Lax for same-site deployment; cross-site requires Secure/None plus CSRF origin/token controls. Local HTTP cookie config explicitly development-only. Rate limit auth, checkout, pickup and webhook separately; Redis-backed distributed limiter if gateway replicas >1. Never log credentials, pickup codes, raw payment payloads or bearer tokens. CORS allowlist, body size limits, TLS in production, dependency scans.

## 8. Realtime and scheduled work

Notification consumes sanitized domain events, emits `order:status`, `order:created` (confirmed only), `slot:updated`, `menu:availability` as invalidations with IDs/version. Socket handshake JWT, user room automatically, order room only after owner access check, outlet staff room only assigned outlet/admin; public menu/slot room separate from kitchen room. Token expiry disconnect/re-auth; reconnect refetch via TanStack Query. No secrets or other users' orders in public room. Single instance MVP; multiple instances require Redis adapter and compatible routing/sticky sessions if polling enabled. No notification DB needed unless durable notification history added. Socket delivery not correctness boundary.

Slot worker generates next two days nightly in Asia/Kolkata; unique upsert on outlet/date/start; skip inactive outlets, cutoff default 10 min, no duplicate generation. Slot/catalog workers expire HELD reservations using local transactions and publish expiry events. Order worker resumes sagas, reconciles unknown steps, processes READY no-shows after 15 min grace; auth warning increment idempotent. Payment worker reconciles provider pending/unknown/refunds. Each worker uses indexed due-time queries, lease and CAS, bounded batch, fake clock tests, graceful shutdown. Manual triggers restricted to admin/dev CLI; no public debug endpoints. No-show never restores prepared food. No auto-release of confirmed reservations by generic TTL.

## 9. Analytics and operational metrics

Analytics consumes versioned order/slot/payment snapshots, stores facts and runs Mongo aggregations; never reads foreign DBs. Peak hours group by local slot hour/day; top items unwind snapshots and sum quantities; revenue distinguish captured online + recorded counter payments minus refunds, not gross order value. Lead time = pickup-created; prep duration = ready-preparing; physical wait = pickup-checkIn only for recorded check-ins, show sample count; no-show rate = NO_SHOW/(NO_SHOW+PICKED_UP) for terminal eligible orders. Slot utilization booked/capacity with historical cancellations documented. Demand by item/slot, prepared no-show quantities as waste proxy (not measured actual waste). Use date range/outlet filters, timezone, indexes, 60s local cache optional with staleness label. Seed 30 days synthetic history via domain event fixtures; label demo data. Record explain plans before/after at least two indexes; no invented latency improvements. Historical expected load simple averages, no ML. Admin dashboard shows projection lag and last updated timestamp. Rebuild via owner snapshot APIs, checkpoint and version guards.

## 10. UI/UX design system (classic, polished, animated)

### 10.1 Design direction
A **classic, warm, editorial** look: it should feel like a refined restaurant menu crossed with a clean modern dashboard. Not flashy, not generic template-looking.

**Palette (define as CSS variables and Tailwind theme tokens)**
| Token | Value | Use |
|---|---|---|
| `--cream` | `#FAF6EF` | App background |
| `--paper` | `#FFFFFF` | Cards |
| `--ink` | `#1F1A17` | Primary text |
| `--ink-soft` | `#6B625B` | Secondary text |
| `--maroon` | `#7A1F2B` | Primary brand/action |
| `--maroon-dark` | `#5C1520` | Hover/pressed |
| `--saffron` | `#D98E04` | Accent, highlights, ratings |
| `--olive` | `#4F6F3A` | Success / veg indicator |
| `--terracotta` | `#C4572F` | Warning / non-veg indicator / destructive |
| `--line` | `#E8DFD2` | Borders/dividers |

Support a **dark mode** (deep brown/charcoal background `#17120F`, same accents slightly lightened) via a theme toggle persisted in localStorage.

**Typography**
- Display/headings: **Playfair Display** (serif, classic).
- Body/UI: **Inter**.
- Load via Google Fonts with `display=swap`; always define fallbacks.
- Scale: 12, 14, 16, 18, 24, 32, 48. Generous line height (1.6 body).

**Shape and depth**
- Radius: 12px for cards, 999px for pills and badges, 10px for inputs/buttons.
- Soft layered shadows (`0 1px 2px rgba(31,26,23,.06), 0 8px 24px rgba(31,26,23,.06)`), subtle 1px borders in `--line`.
- Thin decorative dividers and small ornamental details (for example a fine double rule under headings) for the classic feel.
- Veg/non-veg indicator: square outlined icon (green dot / red dot) as per Indian food-labelling convention.

**Layout**
- Mobile-first; students will mostly use phones. Student app uses a **bottom nav on mobile** and a top nav on desktop.
- Staff kitchen board is **tablet/desktop-first**, large touch targets (min 44px).
- Admin uses a left **sidebar** layout.
- Max content width ~1200px, consistent 8px spacing scale.

### 10.2 Framer Motion animation spec

Put reusable variants in `apps/frontend/src/lib/motion.ts`. Respect `prefers-reduced-motion` (use `useReducedMotion()` and disable or simplify transforms).

| Where | Animation |
|---|---|
| **Route changes** | `AnimatePresence mode="wait"` with `PageTransition`: fade + 12px upward slide, 250ms ease-out |
| **Landing hero** | Staggered reveal: headline words/lines, subtext, CTA buttons (stagger 0.08s); subtle floating decorative food shapes with slow infinite y-oscillation |
| **Menu grid** | Staggered fade-up of cards using `variants` and `staggerChildren`; cards lift on hover (`whileHover={{ y: -4 }}`) with shadow transition; `whileTap={{ scale: .98 }}` |
| **Category tabs** | Shared-layout animated underline/pill using `layoutId="category-pill"` |
| **Add to cart** | Button morphs to quantity stepper with spring; cart icon in navbar does a small bounce and the count badge pops (scale spring) |
| **Cart drawer** | Slides in from right (desktop) or bottom sheet (mobile) with spring; backdrop fades; list items use `layout` and `AnimatePresence` so removed items collapse smoothly |
| **Slot picker** | Slots appear in a staggered grid; selected slot gets an animated ring via `layoutId`; full slots are visually dimmed with a shake on tap; capacity bar animates its width; "Quiet / Busy / Crowded" chip color transitions |
| **Order placed** | Success screen with animated SVG checkmark (path draw using `pathLength`), confetti-like subtle particles (optional, lightweight), token number counts in with scale-up |
| **Order tracking** | `OrderStatusStepper`: progress line fills with animated `scaleX`/width, active step pulses softly, completed steps get animated check; status text cross-fades with `AnimatePresence` |
| **Kitchen board** | Columns (Placed / Preparing / Ready); new order cards animate in with `layout` + spring and a brief highlight flash; moving a card between columns uses `layoutId` so it glides; urgent (near slot time) cards have a gentle pulse border |
| **Numbers/stat cards** | Animated count-up on mount (use `animate` from Framer Motion or `useMotionValue` + `useTransform`) |
| **Charts** | Fade/scale in when scrolled into view (`whileInView`, `viewport={{ once: true }}`) |
| **Skeletons** | Shimmer loading placeholders for menu, orders, and tables |
| **Toasts/modals** | Modals scale from .96 + fade; toasts slide in from the top-right |
| **Buttons/inputs** | Micro-interactions: press scale, focus ring transition, animated error text appearance |

**Animation rules:** keep durations 150 to 400ms (spring for physical feel), no animation that blocks interaction, no layout jank (prefer `transform` and `opacity`), and keep 60fps on a mid-range phone.

### 10.3 Core UI components to build (in `components/ui`)
`Button` (variants: primary, secondary, ghost, danger; loading state), `Input`/`Select`/`Textarea` with label and error, `Card`, `Badge`, `Modal`, `Drawer`, `Tabs`, `Skeleton`, `EmptyState`, `Stepper`, `Switch`, `Tooltip`, `Avatar`, `Spinner`, `ThemeToggle`. All accessible (labels, focus states, ARIA, keyboard support, color contrast AA).

### 10.4 Page list and key UX details

**Public**
- **Landing:** hero with headline ("Skip the queue. Savour the moment."), how-it-works in 3 steps, live "current rush level" teaser, CTA to login/register.
- **Login/Register:** split layout with illustration/pattern on one side, validated forms, animated errors.

**Student**
- **Menu:** sticky category tabs, search, veg-only toggle, item cards (image, name, price, veg mark, prep time, "Sold out" overlay). Floating cart button on mobile.
- **Checkout:** step 1 cart review, step 2 slot selection (with crowd indicator), step 3 confirm (pay at counter or online). Clear total and pickup time summary.
- **Order tracking:** large token number, QR code (pickupCode), stepper with live updates, estimated ready time, cancel button when allowed.
- **History:** list with status badges, reorder button.
- **Profile:** details, theme toggle, logout.

**Staff**
- **Kitchen board:** real-time columns grouped by slot with counters, big action buttons (Accept, Start preparing, Mark ready, Picked up), sound/visual alert on new orders, filter by slot.
- **Pickup verify:** input token or scan QR (use `html5-qrcode` or similar), shows order details and one-tap "Mark picked up".
- **Stock manager:** quick toggles for availability and stock counts.

**Admin**
- **Dashboard:** stat cards (today's orders, revenue, measured physical wait (if available), no-show rate), live activity.
- **Menu manager:** table with create/edit modal, image URL, stock limits.
- **Slot settings:** outlet timing, slot length, capacity, generate slots, close a slot.
- **Staff management:** create staff, block users.
- **Analytics:** peak-hours heatmap/bar chart, top items, wait-time trend, no-show trend (Recharts, themed to the palette).

### 10.5 Quality bar for every screen
Loading skeleton, empty state, error state with retry, responsive at 360px, 768px, 1280px, keyboard accessible, no console errors.

---


Checkout must show pending/reserving/payment/compensating states, preserve idempotency key on retry, show success animation and token only after PLACED. Disable cancellation after acceptance. Kitchen columns include Accepted; never show pending orders. Display projection staleness and reconnect status. QR only after confirmation.

## 11. Phase-by-phase implementation roadmap

Each phase includes tests, documentation, lint/typecheck/build and a commit checkpoint. Use branch `feat/phase-N-description`. Implement only the current phase; run relevant workspace tests plus root checks. Target commands in section 3 must be added as their functionality becomes available; do not fake empty passing scripts. Each phase must leave runnable services and a demonstrable vertical slice.

### Phase 0 — Architecture, infrastructure and tooling
Goal: reproducible skeleton, not business features. Create root workspace, lockfile, tsconfig, ESLint/Prettier, CI, compose files, infrastructure bootstrap, generic service template, shared contracts/logger/messaging/http-common, frontend shell. Pin supported versions; document ADRs for service boundaries, DB ownership, RabbitMQ, checkout semantics. Implement health `/health/live` and `/health/ready`, gateway `/api/v1/health`, env validation, error envelopes, graceful shutdown, request IDs, basic outbox/inbox utilities and broker topology test. Create all service skeletons but enable only core profile; no placeholder domain endpoints masquerading as implemented. Mongo auth/replica set bootstrap and per-service credentials, RabbitMQ vhost and permissions, persistent volumes. Frontend theme tokens, fonts, dark mode, page transition. CI install/lint/typecheck/test/build from first commit.
Verify: `npm ci`, `npm run env:init`, `docker compose up -d --build`, `docker compose ps`, `curl http://localhost:4000/api/v1/health`, `npm test`.
- [ ] Clean clone boots with documented commands; all enabled services ready.
- [ ] Mongo local transaction commits and aborts correctly; auth user cannot access catalog DB.
- [ ] Broker publish/consume/ack smoke test; restart preserves data.
- [ ] CI and frontend theme smoke tests pass.
Commit: `chore: bootstrap microservices workspace and infrastructure`.

### Phase 1 — Gateway and Auth
Depends on 0. Files: auth models/users/sessions, routes/controllers/services, token utilities, gateway proxy/auth/rate-limit middleware, frontend auth store/forms/routes/AppShell. Implement all auth/admin user routes, rotating hashed refresh, asymmetric access tokens, role/outlet checks, service authentication, seed admin/staff/two students. Add login/register animations, single-flight refresh, protected role routes and role-specific navigation. Validate blocked user and staff scope. Tests: register/login/logout/rotation/reuse, concurrent refresh policy, role escalation rejection, gateway header spoofing, 401/403, invalid JWT and cookie settings. Verify `npm run seed:demo`, `npm run test:integration`, login each role through gateway.
- [ ] All roles land correctly; public registration cannot create staff/admin.
- [ ] Rotation/reuse and revocation tests pass; secrets absent from logs.
- [ ] Internal routes inaccessible externally; role/outlet guards tested.
Commit: `feat: implement gateway and identity service`.

### Phase 2 — Catalog and inventory
Depends on 1. Files: catalog models/outlets/menu/inventory/reservations, CRUD routes, reservation consumers, expiry worker, outbox events; frontend menu/admin menu/stock manager. Seed one outlet, four categories, ~20 Indian food items, integer paise, licensed images/placeholders. Implement daily stock materialization idempotently from menu limit, authoritative snapshots, atomic multi-item reserve/confirm/release, tombstones, availability and stock updates, outlet lifecycle event. UI search, category/veg filters, animated cards, sold-out states, edit modal. Tests: CRUD/RBAC/filter/index, concurrent stock requests, multi-item rollback, duplicate reserve/release, expiration and stock adjustment invariant. Verify catalog workspace tests and `npm run test:integration`.
- [ ] Menu and stock UI works; staff cannot edit other outlet.
- [ ] No negative inventory or duplicate release; rollback proven.
- [ ] Outbox event persists with mutation; broker restart replay tested.
Commit: `feat: add catalog and atomic inventory reservations`.

### Phase 3 — Slot service
Depends on 2. Files: slot config/slot/reservation models, outlet projection consumer, generation/expiry workers, reservation command handlers, admin slot settings and SlotPicker. Generate next two days nightly; cutoff 10min; capacity edits and close rules; crowd levels from held+booked/capacity (quiet <50%, busy 50–79%, crowded >=80%, full 100%). Use timezone-safe generation and unique index. Tests: repeated generation, cutoff boundary, 50 parallel direct reservation attempts at capacity 10, duplicate command, expiry/confirm race, capacity reduction rejection, outlet inactive. Verify `npm run test:concurrency` (slot subset) and admin generate twice.
- [ ] Exactly 10 holds, 40 business conflicts under valid fixture; counters correct.
- [ ] Slot UI disables unavailable windows; stale selection revalidated server-side.
- [ ] Expiry and confirmation cannot both succeed.
Commit: `feat: implement slot scheduling and concurrent reservations`.

### Phase 4 — Order service and pay-at-counter Saga
Depends on 2–3. Files: order/counter/saga models, state machine, checkout/cancel routes, orchestration handlers, recovery worker, cart store, CartDrawer, Checkout, History, pending tracking. Implement section 5 pay-at-counter flow with 202, durable step state, stable command IDs, compensation, token and QR, request hash, status history. No online payment yet. Use actual RabbitMQ and independent DB credentials. Test duplicate checkout, insufficient stock after slot reserve, crash after command commit, stale reply, unknown outcome, compensation retry, token uniqueness, cancellation vs acceptance. Verify `npm run test:e2e`, `npm run test:concurrency`, inspect each DB and queue.
- [ ] Checkout works end to end; token only after both confirmations.
- [ ] 50 distinct checkout requests for capacity 10 produce 10 PLACED, 40 FAILED capacity conflicts after settling, no leaked holds; all initial HTTP responses may be 202.
- [ ] Cart persists and retry reuses key; no duplicate orders.
Commit: `feat: orchestrate distributed checkout with saga compensation`.

### Phase 5 — Reliable messaging and recovery hardening
Depends on 4; core outbox/inbox already implemented earlier. Files: retry/DLQ topology, replay CLI, reconciliation workers, fault-injection fixtures, runbooks. Test kill order service after durable state change, broker down during publish, crash after publish before marking sent, duplicate delivery, out-of-order reply, release before reserve, expired hold, one confirmation fails, compensation failure and recovery. Implement bounded backlog admission, metrics counters, stale saga alerts. Verify `npm run test:faults` and controlled `docker compose stop rabbitmq` / `start rabbitmq` in disposable environment.
- [ ] Recovery resumes without manual DB edits; no duplicate effects.
- [ ] DLQ replay is audited and preserves message IDs; unresolved states visible.
- [ ] Every failure path converges or is explicitly NEEDS_REVIEW with resources accounted for.
Commit: `feat: harden messaging and saga recovery`.

### Phase 6 — Kitchen, realtime and housekeeping
Depends on 4–5. Files: notification service sockets/consumers, order staff routes/state transitions, pickup/check-in/no-show workers, auth no-show consumer; frontend OrderTracking, KitchenBoard, PickupVerify, digital token display (outlet-scoped public token/status only), stock manager. Implement accept/start/ready/pickup, counter payment recording, QR/manual verification, CAS cancellation race, authenticated rooms and reconnect invalidation. Kitchen grouped by slot with batch item counts derived from confirmed orders. Tests: room isolation, expired token, reconnect, status RBAC, duplicate pickup, no-show vs pickup, no-show stock not restored, scheduler restart. Verify `npm run test:e2e`; two browser sessions student/staff. Target live update ~1s locally, measure rather than assert unsupported production SLA.
- [ ] Student sees staff transitions without refresh; reconnect correct.
- [ ] Unauthorized users cannot join private rooms or verify another outlet.
- [ ] No-show increments warning once and retains consumed inventory.
Commit: `feat: deliver realtime kitchen and pickup operations`.

### Phase 7 — Payment service
Depends on 4–6. Files: payment attempts/webhooks/refunds models, provider adapter, raw webhook route, reconciliation worker, saga online branch, frontend payment method and pending/retry/refund states. Razorpay test mode; use mock provider for deterministic CI. Verify provider API capabilities and webhook setup, use sandbox tunnel only when needed, never commit secrets. Test duplicate webhook, invalid signature, amount mismatch, unknown provider result, late capture after expiry, capture then order confirmation failure, refund ambiguity, retry restrictions. Verify `npm run test:integration`, `npm run test:faults`, manual test checkout with test credentials.
- [ ] Only verified captured payment permits online PLACED.
- [ ] Late capture refunded or explicitly tracked for review; no rebooking.
- [ ] Unpaid expiry releases resources; duplicate events no duplicate charges/refunds from app logic.
Commit: `feat: integrate test payments and reconciliation`.

### Phase 8 — Analytics service
Depends on 6; payment facts from 7. Files: projections, fact models, aggregation repositories, rebuild CLI, admin dashboard/analytics charts, synthetic seed generator. Implement section 9 metrics and endpoints, lag display, historical expected load. Tests: fixture totals, refunds, timezone grouping, duplicate/out-of-order events, missing check-in, projection rebuild. Verify `npm run seed:analytics`, `npm run test:integration`; save `docs/performance.md` explain outputs for two queries.
- [ ] Charts show real aggregated fixture data; synthetic data labeled.
- [ ] No false physical wait or revenue metrics; rebuild matches owner facts.
Commit: `feat: add event-driven operational analytics`.

### Phase 9 — Observability, security, UI polish and PWA
Depends on core flows. Files: OTel instrumentation, Prometheus scrape config, Grafana dashboards, tracing profile, security ADR, PWA manifest/service worker, accessibility tests. Instrument HTTP latency/errors, queue depth, oldest outbox, saga duration/failures, compensation, reservation conflicts, DLQ, payment reconciliation, DB readiness; no high-cardinality user/order labels. Propagate trace context over RabbitMQ; correlate logs; dashboards service RED metrics and business reliability. Alerts for stalled saga/DLQ/backlog. Add circuit breakers and bounded retry tests, audit secrets and permissions. Preserve original animation spec, reduced motion, keyboard/focus/contrast, route splitting, lazy images, offline fallback. Cache public menu only with staleness; never cache private orders/tokens or queue offline checkout. Lighthouse target 90+ where feasible, record actual results. Verify `docker compose --profile observability up -d`, trace a checkout, inspect metrics, `npm run test:e2e`.
- [ ] Trace spans gateway/order/slot/catalog; failure visible in dashboard.
- [ ] Accessibility and security review complete; offline UI never claims order confirmed.
Commit: `feat: add observability and production UI polish`.

### Phase 10 — Distributed testing and performance
Depends on 0–9. Files: k6 scripts, contract tests, full fault matrix, performance report. Run section 12 acceptance suite repeatedly with clean fixtures. Load scenarios browse, checkout contention, mixed kitchen updates; record hardware, service replica counts, dataset, duration, p50/p95/p99, throughput, error categories, saturation, queue lag. Business 409/FAILED not infrastructure errors. Test two slot/catalog/order instances using same DB and broker; no correctness dependence on process memory. Test backup/restore and restart. Verify `npm run test:concurrency`, `npm run test:faults`, `npm run test:load`, `npm run test:e2e`.
- [ ] Invariants hold after settling; no unresolved unexpected errors.
- [ ] Results reproducible and actual measurements documented, not estimates.
Commit: `test: validate distributed invariants and performance`.

### Phase 11 — Deployment, documentation and demo
Depends on all required phases. Files: compose.prod.yaml, deployment workflows, README, OpenAPI/AsyncAPI, architecture/ADR/runbooks, demo script. Frontend Vercel or same-origin reverse proxy; backend independently deployed always-on containers on VM or managed container platform; Atlas with per-service credentials, durable managed RabbitMQ or persistent broker, TLS and firewall. Single VM Compose is acceptable demo deployment but shared failure domain; no claim HA. Verify provider costs/limits at deployment; sleeping free tiers unsuitable for workers/consumers. CI builds each service image, tests contracts, tags immutable versions, deploys changed services with backward-compatible migrations; rollback plan and smoke tests. Production secrets via platform secret store. Seed demo only with restricted accounts, no admin credentials publicly exposed without isolated resettable demo. README screenshots, architecture, local commands, API docs, tradeoffs, actual test/performance results, pilot section, known limitations. Verify live login/order/kitchen/analytics, restart workers, CI green.
- [ ] Live deployment verified or clearly marked blocked by budget/provider; local demo remains runnable.
- [ ] Independent service deployment demonstrated; rollback documented.
- [ ] README and demo complete; no unverified resume claims.
Commit: `docs: finalize deployment and distributed architecture demo`.

## 12. Testing and acceptance matrix

Use Vitest unit tests for state machines, slot math, money, token and event validation; Supertest for each service; actual Mongo replica set/RabbitMQ integration; RTL for cart/slot/auth/pending states; Playwright for three-role flows; k6 for load. CI on PR/push: npm ci, lint, typecheck, unit, integration, contracts, build; fault suite on scheduled/manual and before release. Coverage target >70% domain services and all critical state transitions tested (coverage is not proof of correctness). Isolate DB/vhost per run, seed sufficient inventory, valid users, open slots, disable or configure rate limits in test fixture, await terminal saga states with bounded polling; assert database and event effects, not only HTTP status.

| Scenario | Required invariant / acceptance |
|---|---|
| 50 parallel slot holds, capacity 10 | 10 accepted, 40 conflicts, held=10, no overbooking |
| 50 full checkout attempts, capacity 10 | 10 PLACED, 40 FAILED after settling; booked=10, held=0, 10 unique tokens |
| stock 5, concurrent qty 3/2/2 | total reserved <=5; no negative stock; outcome depends on scheduling |
| multi-item stock failure | local transaction rolls back all item changes |
| same checkout key concurrently | one order/saga; same response ID; changed payload 409 |
| duplicate command/event | one business effect, one logical reservation, dedup record |
| order crash after reserve | saga resumes from durable state, no duplicate holds |
| catalog unavailable | pending then recover or compensate; no confirmed order without stock |
| payment definitive failure | release holds, no kitchen order |
| payment captured then confirmation fails | retry/reconcile or refund; never silently lose money |
| broker outage | outbox persists; after recovery events processed; backlog admission works |
| cancellation vs acceptance | exactly one valid transition wins; resources released only if cancellation wins |
| duplicate/invalid webhook | duplicate no side effect; invalid signature rejected |
| expiry vs confirmation | one state wins; counters consistent |
| late payment capture | refund tracked; no resurrected order |
| outbox crash after publish | duplicate delivery safe |
| compensation fails | pending/review, retry eventually releases once |
| out-of-order release before reserve | tombstone prevents resurrection |
| socket room isolation | no other student/outlet private data |
| no-show vs pickup | one terminal state; prepared stock never restored |
| analytics replay | no double counts; latest version wins |
| service DB credentials | foreign DB read/write denied |
| refresh reuse | session family revoked; concurrent refresh behavior documented |

## 13. Environment configuration

Root `.env.example` documents compose variables; each service has Zod-validated `.env.example`. Never use placeholder secrets outside development. Example values below are illustrative, bootstrap generates actual credentials. Inside containers use DNS names, not localhost.

```dotenv
NODE_ENV=development
LOG_LEVEL=info
CLIENT_ORIGIN=http://localhost:5173
JWT_ISSUER=canteenq-auth
JWT_AUDIENCE=canteenq-api
ACCESS_TOKEN_TTL=15m
REFRESH_TOKEN_TTL_DAYS=7
RABBITMQ_URL=amqp://SERVICE_USER:SERVICE_PASSWORD@rabbitmq:5672/canteenq
MONGODB_URI=mongodb://SERVICE_USER:SERVICE_PASSWORD@mongodb:27017/SERVICE_DB?replicaSet=rs0&authSource=SERVICE_DB
OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
```

| Service | Additional configuration |
|---|---|
| gateway | PORT=4000, AUTH_URL, CATALOG_URL, SLOT_URL, ORDER_URL, PAYMENT_URL, NOTIFICATION_URL, ANALYTICS_URL, rate limits, JWT public key, optional REDIS_URL |
| auth | PORT=4001, DB=canteenq_auth, JWT private/public key paths, refresh cookie config, ALLOWED_EMAIL_DOMAIN, optional verification provider |
| catalog | PORT=4002, DB=canteenq_catalog, reservation worker interval |
| slot | PORT=4003, DB=canteenq_slots, SLOT_BOOKING_CUTOFF_MINS=10, timezone Asia/Kolkata |
| order | PORT=4004, DB=canteenq_orders, CHECKOUT_EXPIRY_MINS=10, NO_SHOW_GRACE_MINS=15, pickup encryption key, online payment feature flag |
| payment | PORT=4005, DB=canteenq_payments, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET, reconciliation interval |
| notification | PORT=4006, ORDER_URL, AUTH_URL, JWT public key, optional REDIS_URL |
| analytics | PORT=4007, DB=canteenq_analytics, owner snapshot URLs, cache TTL |

All services requiring internal calls have service identity key/audience/scopes; broker users separate; gateway/notification no Mongo URI. Frontend `VITE_API_URL=http://localhost:4000/api/v1`, `VITE_SOCKET_URL=http://localhost:4000`, `VITE_RAZORPAY_KEY_ID` (public key only). No secret in VITE variables. Gateway proxies Socket.io upgrade and raw webhook without parsing/re-serializing body.

## 14. Git, delivery and global Definition of Done

Branch per phase, conventional commits, PR checklist, merge only green CI. ADRs record alternatives and tradeoffs. Target 8–12 weeks part-time estimate, not commitment: weeks 1–2 foundation/auth, 3–4 catalog/slot, 5–6 saga/reliability, 7 realtime, 8 payments, 9 analytics, 10–12 polish/testing/deployment. Scope gate: working pay-at-counter distributed MVP first; payment/analytics and observability follow, not required to prove initial checkout. Microservices add latency, operational complexity and eventual consistency; justified here as learning goal, not because a single campus requires them. Single Mongo/RabbitMQ/VM are shared failure domains; production HA needs independent replicas, backups and capacity planning. Docker Compose is not a production HA orchestrator.

- [ ] All required phase DoDs complete, actual tests recorded.
- [ ] Three roles work end to end, polished responsive UI and reduced motion.
- [ ] Independent service builds/deployments, strict database ownership.
- [ ] Concurrency, saga, security, idempotency and fault tests green.
- [ ] README with screenshots, setup, contracts, architecture, tradeoffs and actual metrics.
- [ ] Pilot results either measured with consent or explicitly not conducted.
- [ ] Known limitations and deployment blockers documented.

## 15. Coding agent prompts

Start: Read planning.md fully, inspect workspace, confirm architecture and phase rules. Start Phase 0 only. Implement and run its checks, report exact results and stop.

Continue: Phase N is approved. Start Phase N+1 only; verify dependencies and preserve existing contracts.

Fix: Diagnose [bug] against this plan, add regression test, report actual output and deviations.

Review: Audit Phase N against its DoD and distributed invariants, rank gaps by severity; do not mark unverified items complete.

## 16. Future enhancements

Multi-outlet switcher, faculty customer role, walk-in staff-assisted orders consuming same capacity, workload-based dual capacity, smarter slot recommendations, demand-based batch preparation, wallet/subscription, feedback, SMS/WhatsApp, Hindi/English, Redis adapter and distributed rate limiter, independent database deployments, Kubernetes only if justified. No ML or unrelated features in MVP. Revisit capacity model using actual canteen pilot data.
