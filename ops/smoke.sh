#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# The last test needs this package, so its absence must not show only after several minutes.
python3 -c 'import mcp_types' 2>/dev/null || {
    echo "Install the packages of the MCP server first, in a virtual environment: python3 -m pip install --require-hashes -r cli/requirements-mcp.txt" >&2
    exit 1
}

export APP_BIND_ADDRESS=127.0.0.1
export APP_PORT="${SMOKE_PORT:-18080}"
export APP_ORIGIN="http://127.0.0.1:$APP_PORT"
export SMOKE_ORIGIN="$APP_ORIGIN"
export DATABASE_PASSWORD="$(openssl rand -hex 24)"
export SMOKE_HOUSEHOLD="Smoke household"
unset SMOKE_RESTART_CHECK SMOKE_WEEK_START_CHECK SMOKE_ORDER_CHECK

project="nutrition-smoke-$(openssl rand -hex 8)"
export SMOKE_PLANNER_RUN="$project"
export SMOKE_BATCH_RUN="$project"
export SMOKE_SHOPPING_RUN="$project"
export SMOKE_RECIPE_NAME="Spaghetti bolognese ($project)"
compose=(docker compose -p "$project")

cleanup() {
    "${compose[@]}" down --volumes --remove-orphans
}

backend_address() {
    docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$("${compose[@]}" ps --all --quiet backend)"
}

wait_for_app() {
    for ((attempt = 0; attempt < 40; attempt++)); do
        if curl --fail --silent "$APP_ORIGIN/api/health" >/dev/null; then
            return
        fi
        sleep 1
    done
    "${compose[@]}" logs --tail 50 >&2
    return 1
}

"${compose[@]}" config --quiet
docker info --format '{{.ServerVersion}}' >/dev/null
trap cleanup EXIT
"${compose[@]}" up --build --detach
wait_for_app
link="$("${compose[@]}" exec -T backend /app/bin/nutrition-scheduler provision "$SMOKE_HOUSEHOLD" | grep '#pair/')"
export SMOKE_MANAGER_TOKEN="$(curl --fail --silent --show-error --output /dev/null --cookie-jar - \
    --header "Origin: $APP_ORIGIN" --json "{\"key\":\"${link##*/}\"}" "$APP_ORIGIN/api/pair" | awk '$6 == "nutrition_device" { print $7 }')"
[[ -n "$SMOKE_MANAGER_TOKEN" ]] || { echo "The managing device was not paired." >&2; exit 1; }

npm --prefix frontend run smoke -- --reporter=line
old_address="$(backend_address)"
"${compose[@]}" stop backend
"${compose[@]}" restart db
for ((attempt = 0; attempt < 40; attempt++)); do
    if "${compose[@]}" exec -T db pg_isready -U nutrition -d nutrition >/dev/null; then
        break
    fi
    sleep 1
done
"${compose[@]}" exec -T db pg_isready -U nutrition -d nutrition
# Another container takes the free address, so the backend gets a new one and nginx must look it up again.
"${compose[@]}" run --detach --no-deps --entrypoint sleep frontend 600
"${compose[@]}" start backend
new_address="$(backend_address)"
if [[ -z "$old_address" || -z "$new_address" || "$old_address" == "$new_address" ]]; then
    echo "The backend must restart on another address: '$old_address' -> '$new_address'." >&2
    exit 1
fi
wait_for_app
SMOKE_RESTART_CHECK=1 npm --prefix frontend run smoke -- --reporter=line -g 'survives a restart'
SMOKE_WEEK_START_CHECK=1 npm --prefix frontend run smoke -- --reporter=line week-start.spec.ts
SMOKE_ORDER_CHECK=1 npm --prefix frontend run smoke -- --reporter=line shopping-order.spec.ts

# The program connects over HTTP while the origin is HTTPS, as in production. Only the backend reads the new origin.
APP_ORIGIN=https://meals.example.com "${compose[@]}" up --detach --no-deps backend
wait_for_app
link="$("${compose[@]}" exec -T backend /app/bin/nutrition-scheduler manager-key | grep '#pair/')"
SMOKE_MANAGER_KEY="${link##*/}" SMOKE_PUBLIC_ORIGIN=https://meals.example.com python3 cli/tests/integration.py
