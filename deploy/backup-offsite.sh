#!/usr/bin/env bash
# Copies what is needed to rebuild the server to ANOTHER machine, so a dead server or disk never loses the books.
# The app makes consistent dated backups of every company by itself (data/backups/<company>/*.tar.gz, the first time a
# company is opened each day). This script copies those, plus the administrator file and the company list.
# (The live database folders are NOT copied: copying a database while it is being written can give a broken copy.)
#
# Run it every night from cron, e.g.:   30 2 * * *  /opt/accounts-manager/deploy/backup-offsite.sh
# Set DEST to a place on a DIFFERENT machine or storage:  user@backuphost:/backups/accounts/   (needs ssh keys)
set -euo pipefail

DATA="${DATA:-/opt/accounts-manager/deploy/data}"
DEST="${DEST:?Set DEST, for example DEST=user@backuphost:/backups/accounts/}"

rsync -a --delete-after "$DATA/backups/" "$DEST/backups/"
rsync -a "$DATA/admin.json" "$DATA/companies.json" "$DEST/"
echo "$(date -Is) offsite backup done"
