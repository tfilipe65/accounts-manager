#!/usr/bin/env bash
# Puts a new version of Accounts Manager live on the office server (cPanel + systemd, user algbuild).
# From Tony's PC, deploy\deploy-server.ps1 uploads the release to ~/accounts-release.tar.gz and this script to
# ~/deploy-accounts.sh, then runs it. Run as the app's own user (no sudo needed).
#
# The new version is unpacked and built NEXT TO the live one; the live site keeps serving while that happens.
# Then the folders are swapped and the app is stopped cleanly (every company database is closed first); systemd
# starts it again from the new folder within seconds. If the new version does not answer, the old one is put back.
# The DATA (~/accounts-data) is never touched, and no database change is made by an update of this kind.
set -euo pipefail
export PATH="/opt/cpanel/ea-nodejs22/bin:$PATH"

APP="$HOME/accounts-manager"
NEW="$HOME/accounts-manager-new"
PREV="$HOME/accounts-manager-prev"
TAR="$HOME/accounts-release.tar.gz"
PORT="${ACCOUNTS_PORT:-3011}"
DOMAIN=accounts.algarvebuilders.net
UNIT=accounts-manager

die() { printf '\nSTOP: %s\n' "$*" >&2; exit 1; }
[ -f "$TAR" ] || die "No release uploaded ($TAR)."
[ -d "$APP/server-bundle/server" ] || die "$APP is not a built Accounts Manager folder."
systemctl is-active --quiet "$UNIT" || die "The $UNIT service is not running: ask Filipe (this script only replaces a running app)."

main_pid() { systemctl show -p MainPID --value "$UNIT"; }
wait_health() { # wait_health <seconds>
  for _ in $(seq 1 "$1"); do
    curl -fsS --max-time 4 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && return 0
    sleep 1
  done
  return 1
}
restart_app() { # stop the app cleanly (SIGTERM: it closes every company database), systemd brings it back by itself
  local old new
  old=$(main_pid)
  [ -n "$old" ] && [ "$old" != "0" ] && kill -TERM "$old"
  for _ in $(seq 1 90); do
    sleep 1
    new=$(main_pid)
    [ "$new" != "$old" ] && [ "$new" != "0" ] && break
  done
  wait_health 60
}

echo "== Unpacking"
rm -rf "$NEW"; mkdir -p "$NEW"
tar -xzf "$TAR" -C "$NEW" --strip-components=1
[ -f "$NEW/package.json" ] || die "The release does not look right (no package.json)."
# files that exist only on this server (the cPanel scripts, the data files Tony sent): carry them over
cp -a "$APP"/deploy/*cpanel* "$APP"/deploy/LEIA-ME-FILIPE.md "$APP"/deploy/fingerprint-*.txt "$NEW/deploy/" 2>/dev/null || true
cp -a "$APP"/accounts-*.tar.gz "$NEW/" 2>/dev/null || true

echo "== Installing and building (the live site keeps running)"
cd "$NEW"
export ACCOUNTS_ALLOWED_ORIGINS="$DOMAIN" NEXT_TELEMETRY_DISABLED=1
npm ci --no-audit --no-fund
node scripts/prepare-server.mjs
[ -f "$NEW/server-bundle/server/server.js" ] || die "The build did not produce server-bundle/server/server.js. The live version is untouched."

# The bundle is renamed in a moment: it must not contain a link to an absolute path (it would break after the swap).
abs_links=$(find "$NEW/server-bundle" -type l -lname '/*' 2>/dev/null | head -3 || true)
[ -z "$abs_links" ] || die "The build contains links to absolute paths (they would break after the swap):
$abs_links
The live version is untouched."

echo "== Swapping in the new version"
cd "$HOME"
rm -rf "$PREV"
mv "$APP" "$PREV"
mv "$NEW" "$APP"

echo "== Restarting (clean stop, then systemd starts the new version)"
# "healthz" alone does not open a database: also open a company's own sign-in page, which does (and fails if the build is broken).
slug=$(ls "$HOME/accounts-data/companies" 2>/dev/null | head -1 || true)
company_page_ok() { [ -z "$slug" ] || curl -fsS --max-time 60 -o /dev/null -H "Cookie: company=$slug" "http://127.0.0.1:$PORT/login"; }
if restart_app && curl -fsS --max-time 10 "http://127.0.0.1:$PORT/manifest.webmanifest" >/dev/null 2>&1 && company_page_ok; then
  echo "Live: $(node -p "require('$APP/package.json').version") answering on 127.0.0.1:$PORT"
  curl -fsS --max-time 20 -o /dev/null -w "Public https://$DOMAIN/healthz -> %{http_code}\n" "https://$DOMAIN/healthz" || echo "(public address did not answer from here; check it in the browser)"
  rm -f "$TAR"
  echo "The previous version is kept in $PREV (for a quick way back); delete it when you are sure."
  exit 0
fi

echo "The new version did not answer: putting the previous one back."
mv "$APP" "$NEW"
mv "$PREV" "$APP"
restart_app || echo "WARNING: the old version has not answered yet either. Check: journalctl -u $UNIT -n 50 (Filipe)"
exit 1
