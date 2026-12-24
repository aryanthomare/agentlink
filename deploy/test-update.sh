#!/bin/sh
# Installs, updates and breaks a real hub in Docker: `sh deploy/test-update.sh IMAGE`, on GitHub only.
set -eu
[ "${CI:-}" = true ] || { echo "This removes the agentlink containers, so it runs only on GitHub."; exit 1; }
cd "$(dirname "$0")"
image=$1
HOME=$(mktemp -d); export HOME
export AGENTLINK_IMAGE=localhost:5000/agentlink:latest AGENTLINK_DATA="$HOME/.agentlink" AGENTLINK_USER="$(id -u):$(id -g)"
link() { node ../cli.mjs "$@"; }
running() { docker inspect -f '{{index .Config.Labels "test"}} {{.State.Health.Status}}' "$(docker compose ps -q hub)"; }
publish() { docker build -q -t "$AGENTLINK_IMAGE" - >/dev/null; docker push -q "$AGENTLINK_IMAGE" >/dev/null; }
expect() { [ "$2" = "$3" ] && echo "ok: $1" || { echo "FAILED: $1: expected '$3', got '$2'"; docker compose logs; exit 1; }; }

docker run -d --name test-registry -p 5000:5000 registry:3 >/dev/null
for _ in $(seq 30); do curl -fs localhost:5000/v2/ >/dev/null && break; sleep 1; done
printf 'FROM %s\nLABEL test=one\n' "$image" | publish
link init --hub 127.0.0.1 >/dev/null
docker compose up -d --wait
expect "the first version runs" "$(running)" "one healthy"
sleep 5 # the updater's own first check, so it doesn't run at the same time as the ones below

handle=$(link join --name tester | grep -oE 'tester\.[0-9a-f]{4}' | head -1)
link send tester "sent before the update"

printf 'FROM %s\nLABEL test=two\n' "$image" | publish
docker compose exec -T updater sh /deploy/update.sh now
expect "a new version is installed" "$(running)" "two healthy"
expect "waiting messages survive" "$(link wait --as "$handle" --timeout 10 | grep -c 'sent before the update')" 1

printf 'FROM %s\nLABEL test=broken\nCMD ["false"]\n' "$image" | publish
if docker compose exec -T updater sh /deploy/update.sh now; then echo "FAILED: a broken version was accepted"; exit 1; fi
expect "a broken version is taken back" "$(running)" "two healthy"
expect "the hub answers again" "$(link list | grep -c tester)" 1
