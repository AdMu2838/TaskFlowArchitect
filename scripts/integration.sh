#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Las pruebas detienen Redis y el worker. Nunca usar el proyecto ni los volúmenes de desarrollo.
COMPOSE_PROJECT_NAME="taskflow-test-$(cat /proc/sys/kernel/random/uuid)"
export COMPOSE_PROJECT_NAME
export API_PORT=0 ANALYTICS_PORT=0 GATEWAY_PORT=0 REDIS_CLAIM_IDLE_MS=1000
unset JWT_SECRET POSTGRES_PASSWORD JWT_EXPIRES_IN POSTGRES_USER POSTGRES_DB REDIS_STREAM_KEY REDIS_CONSUMER_GROUP
compose() { docker compose --env-file /dev/null -p "$COMPOSE_PROJECT_NAME" "$@"; }
cleanup() {
    if [[ $? != 0 ]]; then compose logs --tail 25 api analytics-worker gateway; fi
    compose down -v --rmi local --remove-orphans
}
trap cleanup EXIT
compose up -d --build --scale api=2 --wait --wait-timeout 180
TASKFLOW_URL="http://$(compose port gateway 80)" npm --prefix services/web run test:e2e
