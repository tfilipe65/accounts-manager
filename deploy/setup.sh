#!/usr/bin/env bash
# One-time server setup for Accounts Manager. Safe to run again.
#   bash setup.sh          (from the deploy folder)
# It checks Docker, creates the secret settings file (.env) by itself, prepares the data folder and builds the program.
# It does NOT start the app: the company data goes in first (bash migrate.sh).
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOP: %s\n' "$*" >&2; exit 1; }
as_root() { if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi; }

say "1/4  Docker"
command -v docker >/dev/null 2>&1 || die "Docker is not installed. Install Docker Engine and the Compose plugin (https://docs.docker.com/engine/install/), then run this again."
docker compose version >/dev/null 2>&1 || die "The Docker Compose plugin is missing ('docker compose version' fails). Install it (package docker-compose-plugin), then run this again."
docker info >/dev/null 2>&1 || die "Docker is installed but this user cannot use it. Run this with sudo (sudo bash setup.sh), or add the user to the 'docker' group."
echo "Docker is ready."

say "2/4  Secret settings (.env)"
if [ ! -f .env ]; then
  if command -v openssl >/dev/null 2>&1; then secret=$(openssl rand -base64 48 | tr -d '\n'); else secret=$(head -c 48 /dev/urandom | base64 | tr -d '\n'); fi
  sed "s|^AUTH_SECRET=.*|AUTH_SECRET=${secret}|" .env.example > .env
  chmod 600 .env
  echo "Created .env with a new random AUTH_SECRET. Keep this file private (it is not in any package)."
else
  value=$(grep -E '^AUTH_SECRET=' .env | head -1 | cut -d= -f2- || true)
  [ "${#value}" -ge 32 ] || die ".env exists but AUTH_SECRET is missing or shorter than 32 characters. Delete .env and run this again."
  echo ".env already exists and looks right."
fi

say "3/4  Data folder"
mkdir -p data
as_root chown 1000:1000 data
echo "deploy/data is ready (the program runs as user 1000 inside the container)."

say "4/4  Address and build"
if getent hosts accounts.algarvebuilders.net >/dev/null 2>&1; then
  echo "accounts.algarvebuilders.net points to: $(getent hosts accounts.algarvebuilders.net | awk '{print $1}' | head -1)  (it must be THIS server's public address)"
else
  echo "NOTE: accounts.algarvebuilders.net does not resolve yet. Add the DNS record before the first start: the https certificate needs it."
fi
docker compose build
echo
echo "Setup finished. Next:  bash migrate.sh /path/to/accounts-data-....tar.gz"
