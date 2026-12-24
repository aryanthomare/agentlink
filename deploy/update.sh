#!/bin/sh
# Installs a new version of the hub when there is one, and goes back to the last one if it doesn't start.
# Runs in the updater container. `sh /deploy/update.sh now` checks once.
set -u
EVERY=300 # seconds between checks
GOOD=agentlink:good # the last version that started. Docker can lose an image that has no name
bad=""

log() { echo "$(date '+%Y-%m-%d %H:%M:%S') $*"; }
compose() { docker compose --project-directory /deploy -f /deploy/compose.yaml "$@"; }
start() { compose up -d --no-deps --pull never --wait --wait-timeout 60 hub >/dev/null 2>&1; }

check() {
  container=$(compose ps -aq hub)
  [ -n "$container" ] || { log "There is no hub to update. Run: docker compose up -d"; return 1; }
  old=$(docker inspect -f '{{.Image}}' "$container") || return 1
  # Name the running version before the pull takes its name away.
  docker image inspect "$GOOD" >/dev/null 2>&1 || docker tag "$old" "$GOOD"
  docker pull -q "$AGENTLINK_IMAGE" >/dev/null || { log "Couldn't check for a new version."; return 1; }
  new=$(docker image inspect -f '{{.Id}}' "$AGENTLINK_IMAGE") || return 1
  [ "$new" = "$old" ] && return 0
  [ "$new" = "$bad" ] && return 1

  log "Installing the new version."
  if start; then
    docker tag "$AGENTLINK_IMAGE" "$GOOD"
    docker rmi "$old" >/dev/null 2>&1 # free its space; it may already be gone
    log "The new version is running."
    return 0
  fi
  bad=$new
  log "The new version didn't start. Its last messages:"
  docker logs --tail 20 "$(compose ps -aq hub)" 2>&1 | sed 's/^/  /'
  if AGENTLINK_IMAGE=$GOOD start; then
    log "Went back to the previous version. A newer one will be tried when it's published."
  else
    log "The previous version didn't start either. See: docker compose logs hub"
  fi
  return 1
}

if [ "${1:-}" = now ]; then
  check
  exit
fi
trap 'exit 0' TERM INT
log "Checking for new versions every $((EVERY / 60)) minutes."
while true; do
  check
  sleep "$EVERY" &
  wait $!
done
