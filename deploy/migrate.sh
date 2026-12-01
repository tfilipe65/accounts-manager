#!/usr/bin/env bash
# Puts Tony's company data on the server, proves it arrived whole, and starts the app.
#   bash migrate.sh /path/to/accounts-data-<name>.tar.gz
# (The fingerprint of Tony's PC is inside the data file.)
# Run it again with a newer data file for the final move: whatever data the server holds is moved aside (never deleted).
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOP: %s\n' "$*" >&2; exit 1; }
as_root() { if [ "$(id -u)" -eq 0 ]; then "$@"; else sudo "$@"; fi; }

[ $# -eq 1 ] || die "Usage: bash migrate.sh /path/to/accounts-data-<name>.tar.gz"
[ -f "$1" ] || die "File not found: $1"
[ -f .env ] || die "Run 'bash setup.sh' first."

file=$(readlink -f "$1")

say "1/5  Is the file intact?"
gzip -t "$file" 2>/dev/null || die "The file is damaged or incomplete. Ask Tony to send it again."
listing=$(tar -tzf "$file" 2>/dev/null || true)
grep -qE '^(\./)?fingerprint-desktop\.txt$' <<< "$listing" || die "This is not one of Tony's data files (no fingerprint inside)."
echo "OK"

say "2/5  Stopping the app and clearing the way"
docker compose stop accounts >/dev/null 2>&1 || true
if [ -e data/companies ] || [ -e data/admin.json ]; then
  echo "This server already holds company data (a practice run, or the real thing)."
  read -r -p "Move it aside and put the new data in its place? Type yes: " answer
  [ "$answer" = "yes" ] || die "Nothing was changed."
  aside="data-before-$(date +%Y%m%d-%H%M%S)"
  as_root mv data "$aside"
  echo "Old data kept in deploy/$aside (delete it yourself when you are sure it is not needed)."
fi
mkdir -p data

say "3/5  Unpacking"
tar -xzf "$file" -C data
finger=fingerprint-desktop.txt
[ -f data/fingerprint-desktop.txt ] || die "The fingerprint is missing from the data file."
as_root mv -f data/fingerprint-desktop.txt "$finger"     # it is not data: keep it next to the scripts
as_root chown -R 1000:1000 data
[ -f data/admin.json ] && [ -f data/companies.json ] && [ -d data/companies ] || die "The archive does not look right (admin.json, companies.json or companies/ missing)."
echo "Companies found: $(ls data/companies | tr '\n' ' ')"

say "4/5  Proving that every company is identical to Tony's PC"
docker compose run --rm -T --no-deps accounts node /app/tools/verify-data.mjs /data > fingerprint-server.txt \
  || die "A company could not be read on the server (see fingerprint-server.txt). Do not start the app. Tell Tony."
# the first line (the folder path) differs by design; Windows line endings and the file-start marker are ignored
norm() { tr -d '\r' < "$1" | sed '1d'; }
if diff <(norm "$finger") <(norm fingerprint-server.txt) > fingerprint-diff.txt; then
  rm -f fingerprint-diff.txt
  echo "IDENTICAL: every count, total and entry hash matches Tony's PC."
else
  echo "---- differences (left = Tony's PC, right = this server) ----"
  cat fingerprint-diff.txt
  die "The data on the server is NOT identical. Do not start the app. Tell Tony (send him fingerprint-diff.txt)."
fi

say "5/5  Starting the app"
docker compose up -d --wait
if curl -fsS --max-time 30 https://accounts.algarvebuilders.net/healthz >/dev/null 2>&1; then
  echo "https://accounts.algarvebuilders.net is up."
else
  echo "The app is running, but https://accounts.algarvebuilders.net did not answer yet."
  echo "Usually the DNS record is missing or still spreading, or ports 80/443 are closed. Check:  docker compose logs caddy"
fi

echo
echo "DONE. Tell Tony: the data is on the server and the fingerprints are IDENTICAL."
