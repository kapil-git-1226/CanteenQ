# Distributed testing and performance

Use a separate local Compose project with no other stack occupying the published ports.
The load override raises rate limits and uses mock payments for this test project.
The load and backup scripts require an explicit disposable-project opt-in.

```bash
export CANTEENQ_TEST_PROJECT=canteenq-phase10
export CANTEENQ_LOAD_DISPOSABLE=1
export COMPOSE_PROJECT_NAME="$CANTEENQ_TEST_PROJECT"
export PAYMENT_PROVIDER=mock

docker compose -f compose.yaml -f infrastructure/testing/compose.load.yaml \
  --profile observability up -d --build --wait
npm run seed:demo
npm run test:load
npm run test:backup
npm run test:e2e
```

While k6 is running, sample CPU and memory with `docker stats --no-stream` for the test project's
containers. In the local Prometheus UI, run these expressions immediately after the workload.

```promql
max(max_over_time(rabbitmq_detailed_queue_messages{queue=~"slot.commands.v1|catalog.commands.v1|order.events.v1"}[4m]))
max(max_over_time(outbox_oldest_pending_age_seconds[4m]))
```

These numbers are queue depth at the scrape points and the oldest pending outbox age, respectively.

Run the replica test with two consumers of each reservation command and saga reply queue.
The test confirms that both replicas of each service processed successful business deliveries
during the checkout suite.

```bash
docker compose -f compose.yaml -f infrastructure/testing/compose.load.yaml up -d --no-deps \
  --scale slot-service=2 --scale catalog-service=2 --scale order-service=2 --wait \
  slot-service catalog-service order-service
npm run test:replicas
npm run test:load
```

For the three-role browser smoke test, install Chromium using `npx playwright install chromium`
or set `E2E_CHROME_EXECUTABLE` to a local Chrome executable. Run `npm run test:browser`
with the frontend, gateway and seeded demo accounts reachable.

Run the live faults with one replica per service. Stop application consumers before running
the in-process suites so they have exclusive access to the test queues.

```bash
docker compose -f compose.yaml -f infrastructure/testing/compose.load.yaml up -d --no-deps \
  --scale slot-service=1 --scale catalog-service=1 --scale order-service=1 --wait \
  slot-service catalog-service order-service
npm run test:faults:stack
docker compose stop frontend api-gateway auth-service catalog-service slot-service order-service \
  payment-service notification-service analytics-service
npm run test:concurrency
npm run test:integration
npm run test:faults
npm run test:persistence
npm run test:coverage
```

Coverage combines service unit tests and integration tests and reports on service and domain
modules. The summary is written to `coverage/coverage-summary.json`.

The MongoDB backup probe dumps one isolated collection and restores it under a different name
before comparing its contents. The restart probe checks a MongoDB document and a durable RabbitMQ
delivery after a container restart. Both probes use the disposable stack.

## Acceptance coverage

| Failure or race                                                                       | Where it is exercised                                                    |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Slot and stock contention, multi-item rollback                                        | Slot concurrency, catalog integration, checkout E2E, and k6              |
| Replayed checkout keys, commands and events                                           | Order checkout, slot and catalog messaging integration, and checkout E2E |
| Order restart, catalog or slot unavailability, broker outage                          | Live-stack faults and catalog broker restart integration                 |
| Backlog admission, replay after publish and before acknowledgement, stale leases      | Outbox faults, pipeline integration, and dead-letter replay integration  |
| Failed confirmation, expired holds, missing compensation acknowledgement              | Saga faults and slot concurrency                                         |
| Payment failure, unpaid expiry, invalid or duplicate webhook, late capture and refund | Payment and online order integration, plus payment E2E                   |
| Release before reserve, cancel versus accept, pickup versus no-show                   | Slot and catalog messaging and order kitchen integration                 |
| Socket room isolation, analytics replay, database isolation, refresh reuse            | Notification, analytics, MongoDB, and auth integration                   |

## Demo the last portion and a catalog restart

From the repo root, with the local Compose images built and demo credentials initialized,
run these PowerShell commands. The failure-demo project publishes its gateway and MongoDB
on separate loopback ports and has its own volumes. Its payment provider is mock.

```powershell
docker compose -p canteenq-failure-demo -f compose.yaml -f infrastructure/testing/compose.failure-demo.yaml up -d --no-build --pull never --wait api-gateway notification-service
$env:DEMO_MONGO_PORT = '37017'
npm run seed:demo
Remove-Item Env:DEMO_MONGO_PORT
npm run --silent demo:failure
docker compose -p canteenq-failure-demo -f compose.yaml -f infrastructure/testing/compose.failure-demo.yaml down
```

The runner checks both port mappings against the named project before submitting orders
or stopping a service. Two separate student accounts submit concurrently for the same
one-portion dish and pickup window. The runner checks the winner's allocation and slot
booking, the loser's stock failure, and the counters after cancelling the winner.

For the restart, the runner stops catalog before submitting a new order so it can
reliably observe the pending checkout holding exactly one pickup place. It restarts
catalog while checkout is pending, verifies the transition to a confirmed booking and
allocation, then cancels to verify both resources return. See the
[recorded run](../failure-demo-results.json) for the exact counter snapshots.
