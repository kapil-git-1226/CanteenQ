# 0015. Single-host deployment with immutable service images

Deploy each application service as a separate container on one always-on Linux host. Caddy is
the public HTTPS edge and sends API and Socket.IO traffic to the private gateway. The frontend
uses that same origin for API requests, refresh cookies, sockets, and the offline menu.
The data plane uses an external transaction-capable MongoDB replica set and a persistent
RabbitMQ broker. Only the edge publishes host ports. The application host is a shared failure domain.

CI builds one image per service from the tested commit. Release manifests record digests and
the host can replace a single service with its dependencies still running. The deploy script
checks container readiness and the public HTTPS route before committing release state. If a
replacement fails, it reapplies the previous image selection and checks health again.
Rollbacks change application images. Operators coordinate data migrations and recovery separately.

Production secrets are materialized by the host's secret manager as per-service runtime files,
and signing keys are granted only to the services that use them. The private runner has Docker
access on the deployment host and is reserved for protected main-branch deployments.
Production starts without demo users. An operator creates a named administrator through the
auth-container bootstrap command, then provisions restricted staff and student accounts.

References for platform behavior.

- [Automatic HTTPS in Caddy](https://caddyserver.com/docs/automatic-https)
- [Compose secrets](https://docs.docker.com/compose/how-tos/use-secrets/)
- [GitHub Container registry and digest references](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)
