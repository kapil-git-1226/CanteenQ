# Single-host deployment

## Provision the environment

Use an always-on Linux VM with Docker Compose 2.30 or newer, a public hostname for Caddy, an
external MongoDB replica set or Atlas cluster that supports transactions, and persistent RabbitMQ
over TLS. Permit inbound TCP 80 and 443 for Caddy and restrict operator access. Limit MongoDB
and RabbitMQ network access to trusted clients. Configure distinct MongoDB users with access
only to their service's database. Provision the RabbitMQ vhost and per-service permissions
from the topology in `scripts/env-init.mjs`, using fresh production credentials.
Evaluate region, cost, uptime, backups, and broker limits once a provider and budget are chosen.

Use a dedicated protected deployment runner labeled `canteenq-production`. Restrict the
GitHub `production` environment to main with required reviewers. The host should grant the
runner access to Docker and the deployment files. Use the host's secret manager to place files
outside the checkout. The non-root application user in the container must be able to read its
granted keys. Do not print a resolved production Compose config because it can contain runtime
credentials.

The host environment file contains `SITE_ADDRESS` (the public hostname), `SITE_ORIGIN`
(its exact HTTPS origin), and `DEPLOY_SECRET_DIR` (an absolute directory).
That directory contains these raw `KEY=value` env files.

| Files                                                                                  | Keys                                                                           |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `auth-service.env`, `catalog-service.env`, `slot-service.env`, `analytics-service.env` | `MONGODB_URI`, `RABBITMQ_URL`                                                  |
| `order-service.env`                                                                    | `MONGODB_URI`, `RABBITMQ_URL`, `PICKUP_CODE_SECRET`                            |
| `payment-service.env`                                                                  | `MONGODB_URI`, `RABBITMQ_URL`, `PAYMENT_WEBHOOK_SECRET`, and provider settings |
| `notification-service.env`                                                             | `RABBITMQ_URL`                                                                 |

Use `mongodb+srv://` or another verified TLS MongoDB URI and `amqps://` RabbitMQ URLs.
For the gateway demo use mock payments or Razorpay test-mode settings. Preserve the pickup
secret across deploys and rollbacks. Issue separate ES256 keys for access tokens and service
identities. Under `keys/public/` place `access-public.pem` and public `<service>.pem` files.
Under `keys/private/` place `access-private.pem` and the six service signing keys named in
`compose.prod.yaml`. Keep directory and file permissions scoped to the operator and container
processes.

## Publish and deploy

A successful CI run on main triggers **Publish release images**. Its `release-images` artifact
contains a digest for each of the nine images. Use that publish run ID in **Deploy release**.
Set the protected environment variables `DEPLOY_HOST_ENV`, `DEPLOY_STATE_DIR` (an absolute,
persistent writable directory), and `DEPLOY_ORIGIN`. Select `all` for the first deploy, then a
single service or all changed images for later updates.

For an operator deploy with an approved digest artifact and a registry login on the host, set
the same environment variables plus `DEPLOY_IMAGE_PREFIX=ghcr.io/<owner>/<repository>`.

```bash
node scripts/deploy.mjs deploy /path/to/release.env all
node scripts/deploy.mjs deploy /path/to/later-release.env analytics-service
```

For rollback, pass the desired recorded digest manifest saved under `DEPLOY_STATE_DIR`.
Use `all` to restore the complete prior selection or choose the affected service.

```bash
node scripts/deploy.mjs rollback /path/to/rollback-timestamp.env analytics-service
```

Keep database and event changes backward compatible while neighboring services run different
versions. Add compatible fields and indexes before removing old ones. Confirm all consumers
understand the new shape before removing older fields. For an incompatible change, stop here
and use a dedicated migration and restore plan with backups. Recover persisted writes through
the database recovery procedure. For an interrupted release, inspect the running images and
the last verified manifest before clearing a stale deployment lock.
Retain the recorded rollback digests in the registry.
Apply edge and infrastructure configuration changes as separate operator actions.

## Bootstrap and smoke test

Bootstrap a named administrator from a password file materialized by the host secret manager.
The CLI requires a password of at least 16 characters and an unused email. It does not update
existing users. Use the admin API to create the outlet and a restricted kitchen staff account.
Create a separate student account for verification. Keep the administrator credentials private.

```bash
docker compose --env-file "$DEPLOY_HOST_ENV" --env-file "$DEPLOY_STATE_DIR/current.env" \
  -f compose.prod.yaml exec -T auth-service node dist/seed/bootstrap-admin.js \
  operator@example.org 'Named Operator' < /path/to/one-time-password-file
```

The deploy script checks the frontend and the seven downstream services over HTTPS. In an
isolated demo, also sign in as each role, place a counter order, advance it through the
kitchen, and check analytics. Restart a worker and repeat the checkout. Use local seeded
accounts only with the disposable demo procedure.

## Hosted status

Public deployment is blocked pending an authorized VM or container platform, domain, registry
access, and provider configuration. Live provider pricing, uptime limits, firewall rules, public
TLS issuance, hosted workflow execution, and a hosted smoke test remain unverified.

## Local rehearsal

The production Compose layout ran with a disposable local MongoDB replica set and RabbitMQ
broker, Caddy's trusted local CA, and mock payments. The rehearsal used cached service images
from Phase 9 plus current frontend and auth builds. It verified the HTTPS redirect, seven
downstream health checks, a private administrator bootstrap, Secure refresh cookies, and
Chrome sign-in and menu loading through the HTTPS edge.
The standard frontend and auth Dockerfiles built separately with the release configuration.
Both API documents passed validation against their official schemas, and actionlint passed
on the release, deployment, and CI workflows.

All 19 auth stack checks and 15 end-to-end checks passed through that edge. An analytics image
was independently replaced and rolled back while the order and edge container IDs stayed the
same. The five checkout tests passed again after restarting the order service. The deployment
runner's failure-path test also verified automatic rollback and preservation of the last
successful manifest.
