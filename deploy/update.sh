#!/usr/bin/env bash
# Brings this server to the newest commit on main, but only once CI has passed for it. A version
# that does not come up is rolled back and never tried again.
#
# A systemd timer runs it every two minutes. `update.sh now` also applies changes made to .env.
set -euo pipefail

passed_ci() {
  local repo runs
  repo=$(git remote get-url origin | sed -E 's#^.*github\.com[:/]##; s#\.git$##')
  runs=$(curl -fsS -m 20 "https://api.github.com/repos/$repo/actions/workflows/ci.yml/runs?head_sha=$1&status=success&per_page=1") || return 1
  [[ $runs =~ \"total_count\":\ *[1-9] ]]
}

# Gives the workers a video card if this server has one. Compose reads the choice from .env, so
# commands typed by hand agree with it. Whether the card can encode is up to the worker to test.
choose_hardware() {
  local files=compose.yaml
  if grep -q '^GPU=off' .env; then
    :
  elif [[ -e /dev/dxg && -e /usr/lib/wsl/lib/libnvidia-encode.so.1 ]]; then
    files+=:docker/gpu.dxg.yaml
  elif [[ -e /dev/nvidiactl && $(docker info --format '{{json .Runtimes}}') == *'"nvidia"'* ]]; then
    files+=:docker/gpu.nvidia.yaml
  fi
  if ! grep -qxF "COMPOSE_FILE=$files" .env; then
    sed -i '/^COMPOSE_FILE=/d' .env
    echo "COMPOSE_FILE=$files" >>.env
    echo "Hardware: $files"
    changed=yes
  fi
}

# Tells the editor that an update is going on, so that people can pause. The mark is kept in Redis,
# which an update leaves running and nothing outside can reach; it expires if this script is killed.
# A failure here never stops an update.
announce() {
  announced=yes
  docker compose exec -T redis redis-cli set remppeg:update \
    "{\"phase\":\"$1\",\"since\":\"$(date -u +%FT%TZ)\"}" EX 2700 </dev/null >/dev/null 2>&1 || true
}

# Runs from the EXIT trap, which shellcheck does not follow (the code is SC2317 in old versions).
# shellcheck disable=SC2317,SC2329
forget() {
  [[ -z ${announced:-} ]] || docker compose exec -T redis redis-cli del remppeg:update </dev/null >/dev/null 2>&1 || true
}

start() {
  announce restarting
  # For a few seconds after the api is replaced the gateway still asks its old address and gets 502.
  docker compose up -d --wait --wait-timeout 300 --remove-orphans \
    && curl -fsS -m 20 --retry 15 --retry-delay 2 --retry-connrefused -o /dev/null \
      "http://$(docker compose port gateway 80)/api/health"
}

main() {
  cd "$(dirname "$(readlink -f "$0")")/.."
  exec 9>.git/deploy.lock
  flock -n 9 || { echo "Another update is still running"; exit 0; }
  trap forget EXIT

  local target live bad changed=
  choose_hardware
  git fetch -q origin main
  target=$(git rev-parse origin/main)
  live=$(git rev-parse -q --verify refs/deploy/live || true)
  bad=$(git rev-parse -q --verify refs/deploy/bad || true)

  if [[ $target == "$live" || $target == "$bad" ]]; then
    [[ -n $live && (${1:-} == now || -n $changed) ]] || exit 0
    echo "No newer version, applying the settings of ${live:0:7}"
    start
    exit
  fi
  if ! passed_ci "$target"; then
    [[ ${1:-} != now ]] || echo "CI has not passed for ${target:0:7} yet, the timer will pick it up"
    exit 0
  fi

  echo "Updating ${live:0:7} → ${target:0:7}: $(git log -1 --format=%s "$target")"
  git reset -q --hard "$target"
  # The old version keeps working while the new one is being built.
  announce building
  if ! APP_REVISION="$target" docker compose build --quiet; then
    echo "The build failed, will try again"
    [[ -z $live ]] || git reset -q --hard "$live"
    exit 1
  fi
  if start; then
    git update-ref refs/deploy/live "$target"
    echo "Running ${target:0:7}"
    docker image prune -f --filter label=com.docker.compose.project=remppeg >/dev/null
    docker builder prune -f --max-used-space 6gb >/dev/null
    exit 0
  fi

  echo "${target:0:7} did not come up"
  docker compose logs --no-color --tail 30 || true
  git update-ref refs/deploy/bad "$target"
  if [[ -n $live ]]; then
    echo "Rolling back to ${live:0:7}"
    git reset -q --hard "$live"
    APP_REVISION="$live" docker compose build --quiet && start && echo "Running ${live:0:7} again"
  fi
  exit 1
}

main "$@"
