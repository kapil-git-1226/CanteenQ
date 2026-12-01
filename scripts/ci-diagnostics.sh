#!/usr/bin/env bash
# Prints container state and the tail of each service's log, and also publishes them as GitHub
# annotations. Annotations stay readable through the checks API, which raw job logs are not.
# Container logs never contain credentials (verified by tests), so this is safe to publish.
set -u

docker compose ps -a || true
states=$(docker compose ps -a --format '{{.Service}}: {{.State}} {{.Health}} exit={{.ExitCode}}' 2>&1 | sed 's/%/%25/g' | tr -d '\r' | sed ':a;N;$!ba;s/\n/%0A/g')
echo "::error title=compose state::${states}"

for svc in "$@"; do
  echo "----- ${svc} -----"
  docker compose logs --no-color --tail 40 "${svc}" 2>&1 || true
  body=$(docker compose logs --no-color --tail 25 "${svc}" 2>&1 | cut -c1-400 | sed 's/%/%25/g' | tr -d '\r' | sed ':a;N;$!ba;s/\n/%0A/g')
  echo "::error title=logs ${svc}::${body}"
done
