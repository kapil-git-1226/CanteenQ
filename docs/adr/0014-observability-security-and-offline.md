# 0014. OpenTelemetry, local monitoring and offline access

Status: accepted for Phase 9.

## Traces and monitoring

The gateway starts its own trace at the HTTP boundary and replaces incoming propagation headers
before proxying API requests. Express route templates and validated RabbitMQ message types name
spans. The outbox stores an optional W3C traceparent beside the message. The relay injects the
producer span into RabbitMQ headers, and consumers use it as the parent for processing and new
outbox writes. Retries keep the original headers. Order and user IDs, bodies, query strings,
credentials, and baggage are excluded from span attributes. Structured logs include trace and
span IDs when there is an active span. Recovery from a worker can start a fresh trace.

Prometheus scrapes a separate container port. HTTP histograms use bounded method and status
labels. Readiness gauges use fixed dependency names. RabbitMQ publishes queue metrics inside the
Compose network. Checkout settlement counters count records the relay successfully marks
published, and durations span order creation to the terminal transition. Replay and a process
crash can make operational counters differ from durable business totals. Use analytics for reports.

## Security decisions

- Grafana allows anonymous viewing on loopback for development. Jaeger and Prometheus also bind to
  loopback. Hosted telemetry requires access control, TLS, and a retention policy.
- The gateway rechecks account status before mutations. Only the internal status GET gets one
  bounded retry. Three consecutive unavailable lookups open the circuit for five seconds, then
  one probe can reopen traffic. Requests remain fail-closed while the circuit is open.
- Generated environment files, service keys, MongoDB keyfile, and RabbitMQ definitions are
  excluded from version control. The gateway allowlist and the MongoDB and RabbitMQ service-scoped
  permissions are exercised by the stack and integration tests.
- The production dependency audit was rerun after updating OpenTelemetry, Axios, and compatible
  WebSocket dependencies. It still reported one high and one moderate React Router finding.
  The registry returned 404 for the recommended v7 release during this check.
- The anonymous menu preview contains the first active outlet's display name, dish names, and
  listed prices. The service worker fetches it without credentials. Its cache contains the static
  offline files and the dated preview. Private API requests and mutations bypass the worker.
- An online tab disables checkout submission when it detects disconnection. An interrupted
  checkout can be verified after reconnect using the existing order lookup and idempotency key.
  The offline navigation screen has no ordering or payment controls.
