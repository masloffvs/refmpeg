#!/usr/bin/env bash
# Prepares a server and starts the newest version. Safe to repeat. Runs on the server itself:
# `bun run deploy` sends it over SSH. Needs git, curl and Docker with Compose, but not root.
set -euo pipefail

main() {
  local dir=$HOME/refmpeg units=$HOME/.config/systemd/user
  [[ -d $dir/.git ]] || git clone -q https://github.com/masloffvs/refmpeg.git "$dir"
  cd "$dir"

  if [[ ! -e .env ]]; then
    local threads=$(($(nproc) / 3))
    (
      umask 077
      cat >.env <<ENV
# Created by deploy/install.sh. All options are in .env.example; apply changes with
# deploy/update.sh now. Postgres keeps the password it was first started with.
PUBLIC_BIND=0.0.0.0
PUBLIC_PORT=8090
POSTGRES_PASSWORD=$(openssl rand -hex 24)
MINIO_ROOT_USER=remppeg
MINIO_ROOT_PASSWORD=$(openssl rand -hex 24)
FFMPEG_THREADS=$((threads > 0 ? threads : 1))
ENV
    )
    echo "Created .env with random passwords"
  fi

  mkdir -p "$units"
  ln -sf "$dir"/deploy/refmpeg-update.{service,timer} "$units/"
  systemctl --user daemon-reload
  systemctl --user enable -q --now refmpeg-update.timer
  # Without lingering, user timers run only while the user is logged in.
  if [[ $(loginctl show-user "$USER" -p Linger --value) != yes ]] && ! loginctl --no-ask-password enable-linger 2>/dev/null; then
    echo "Automatic updates need one command with root rights: sudo loginctl enable-linger $USER"
  fi

  deploy/update.sh now
  docker compose ps --format 'table {{.Service}}\t{{.Status}}\t{{.Ports}}'
}

main
