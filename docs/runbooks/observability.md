# Local observability

```bash
docker compose --profile observability up -d --build --wait
npm run seed:demo
```

1. Open **Targets** at `http://localhost:9090/targets`. Expect eight application targets and one
   RabbitMQ target after the first scrape. Check `dependency_ready` for database and broker
   readiness, or `rabbitmq_detailed_queue_messages` for backlog by queue.
2. Sign in as a demo student and place an order. In Jaeger at `http://localhost:16686`, search for
   `POST /api/v1/orders` under `api-gateway`. Expand the order, slot, and catalog spans, which
   continue through RabbitMQ publish and consume steps after the gateway returns HTTP 202.
3. Open **CanteenQ operations** at `http://localhost:3000/d/canteenq-operations`. Look for HTTP
   requests, checkout settlements, and dependency readiness. Rates need two samples.
4. For a red target, check the service logs. Prometheus shows pending and firing rules under
   **Alerts**. For saga, dead-letter, and broker problems, see [stuck saga](stuck-saga.md),
   [DLQ replay](dlq-replay.md), or [broker outage](broker-outage.md).

Set `OTEL_EXPORTER_OTLP_ENDPOINT=` to disable span export or `CANTEENQ_PROMETHEUS=0` to disable
the scrape listeners. Compose otherwise attempts to export to the profile's Jaeger hostname.
Applications run without the monitoring profile. Metrics and traces are ephemeral.
