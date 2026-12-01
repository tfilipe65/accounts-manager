# Accounts Manager on the web server (accounts.algarvebuilders.net)

For whoever runs the server (Filipe). The data move from the desktop is in **MIGRATION.md**; this file is about the server itself.

## What it is

One Node.js program (a Next.js web app) with **embedded databases**: every company is its own small PostgreSQL database
(PGlite) stored as plain files under one data folder. There is **no database server** to install and no other service.

- **Exactly one instance** may run on a data folder. The embedded databases allow one program at a time. Do not scale out,
  do not start a second container on the same folder, do not copy the folder while it runs.
- Everything that matters is in the **data folder** (`deploy/data`, mounted as `/data` in the container):
  `companies/<company>/db` (the books), `admin.json` (the administrator login), `companies.json` (the company list),
  `backups/` (dated backups the app makes by itself).
- The program itself holds no data. Updating it never touches the data folder.

## What you need

- A Linux server with **Docker and the Docker Compose plugin** (the easy way), or Node.js 22 and systemd (see "Without Docker").
- About 2 CPU cores, **4 GB RAM** recommended (each open company keeps its own embedded database in memory; there are six),
  and a few GB of disk (the books are small, tens of MB; the backups grow slowly).
- A DNS record for `accounts.algarvebuilders.net` pointing at the server, and ports **80 and 443** open (needed for the https
  certificate, which Caddy gets and renews by itself).

## Install

```bash
tar -xzf accounts-manager-source-*.tar.gz        # makes the folder accounts-manager/
cd accounts-manager/deploy

cp .env.example .env
openssl rand -base64 48                          # copy the output into .env as AUTH_SECRET=...
nano .env

mkdir -p data && sudo chown 1000:1000 data       # the app runs as user "node" (uid 1000) inside the container
```

Now put the company data in `data/` (see **MIGRATION.md**), then:

```bash
docker compose up -d --build                     # builds the image (a few minutes the first time) and starts everything
docker compose logs -f accounts                  # "Ready" means it is up (Ctrl+C leaves it running)
curl -s https://accounts.algarvebuilders.net/healthz     # prints: ok
```

Open https://accounts.algarvebuilders.net/companies and sign in as the administrator.

## Settings (the `.env` file)

| Setting | Meaning |
|---|---|
| `AUTH_SECRET` | **Required.** Signs the logins; 32+ random characters; keep it secret. If it changes, everybody just signs in again. |
| `ACCOUNTS_SETUP_CODE` | Optional. Only for creating the administrator from the web page of an **empty** server. Normally `admin.json` is copied over with the data and this is not used. Remove it afterwards. |
| `TZ` | Time zone for the log and backup file names. |

Built into the image (do not change): `ACCOUNTS_SERVER=1` (turns on the server protections below), `ACCOUNTS_DATA_DIR=/data`,
`PORT=3000`, `NEXT_MANUAL_SIG_HANDLE=true` (clean shutdown).

## What "server mode" switches on (compared with the desktop app)

- Login cookies are marked **Secure** (sent only over https) and HttpOnly.
- After **8 wrong sign-in attempts** from one address (administrator or any company login) that address is blocked for 15 minutes.
  This needs the real visitor address, which Caddy (and the nginx example) pass on in `X-Forwarded-For`.
- The administrator **cannot be created from the web page** unless `ACCOUNTS_SETUP_CODE` is set (so nobody can claim an empty server).
- The **sample data / "start fresh"** tools are switched off (they delete data).
- **Stopping the server closes every database properly** before it exits (needs a few seconds: `docker compose stop` waits up to 45 s).

## Day to day

```bash
docker compose ps                       # status ("healthy" when /healthz answers)
docker compose logs --tail 100 accounts
docker compose restart accounts         # clean: databases are closed, then reopened
docker compose stop                     # everything off (clean)
docker compose up -d                    # everything on
```

## Updating to a new version

1. Make a backup (below) and note the current fingerprint if you want to be extra careful.
2. Unpack the new source package over a fresh folder (keep your `.env` and `data/` - move them or point the new folder at them).
3. `docker compose up -d --build`. The data is untouched; each company's database is brought up to date by itself the first
   time that company is opened (new tables/columns are added, nothing is removed).
4. Check `/healthz`, sign in, open each company.

Rolling back a program version is only safe **before** a company has been opened with the new version (a new version may add
columns the old one does not know). That is why step 1 matters: restore from the backup if you must go back.

## Backups - this holds the books of several companies and client money

The app writes a consistent dated backup of a company (`data/backups/<company>/<date>.tar.gz`) the first time that company is
opened each day, plus a copy before any big operation. **A backup on the same disk is not enough.** Copy them away every night:

```bash
# /etc/cron.d/accounts-backup
30 2 * * *  root  DATA=/opt/accounts-manager/deploy/data DEST=user@backuphost:/backups/accounts/ /opt/accounts-manager/deploy/backup-offsite.sh
```

`backup-offsite.sh` copies `data/backups/`, `admin.json` and `companies.json` to a **different machine** (rsync over ssh). Also keep
the `.env` file (the `AUTH_SECRET`) somewhere safe; losing it only means everyone signs in again.

To restore a company: sign in as the administrator, open the company, **Settings > Backup > Restore** and choose the dated file
(the app keeps a copy of the current state first). To rebuild a lost server: install as above, put `admin.json`, `companies.json`
back in `data/`, start it, and restore each company from its newest backup.

Do **not** copy `data/companies/*/db` while the app is running; for a cold copy of everything, `docker compose stop` first.

## Security checklist

- https only (Caddy redirects http to https). Never publish port 3000 to the internet; only Caddy talks to the app.
- Restrict who can reach it if you can: the Caddyfile has a commented block to allow only your office/home addresses.
- Firewall: allow 80/443 (and SSH from your own addresses only). Keep the OS and Docker updated.
- The administrator and the company users have strong passwords (the app enforces 8+ characters with letters and numbers; use
  longer). Each person has their own login; see Settings > Logins and the activity log.
- `.env` is secret. It is not in the source package and must not be committed or e-mailed.
- The files in `data/` are the books: give them to nobody, back them up (above).

## Without Docker (systemd + nginx)

```bash
sudo apt install nodejs npm                        # Node 22 or newer
sudo useradd --system --home /var/lib/accounts-manager --create-home accounts
sudo mkdir -p /opt && sudo tar -xzf accounts-manager-source-*.tar.gz -C /opt
cd /opt/accounts-manager && sudo npm ci && sudo node scripts/prepare-server.mjs     # builds /opt/accounts-manager/server-bundle
sudo cp deploy/accounts-manager.env.example /etc/accounts-manager.env              # fill in AUTH_SECRET; chmod 600
sudo cp deploy/accounts-manager.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now accounts-manager
```

Data folder: `/var/lib/accounts-manager` (owned by `accounts`). In front of it use nginx with `deploy/nginx.conf.example`
(it must pass the original `Host` and the visitor address).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| "AUTH_SECRET is not set / too short" in the log | `.env` missing or the value is under 32 characters. |
| Sign-in works but you are signed out on the next click | Page opened over http, or the proxy does not pass `X-Forwarded-Proto`/`Host`. Use https. |
| "Invalid Server Actions request" / forms do nothing | The proxy changed the `Host` header. It must pass the original `accounts.algarvebuilders.net`. |
| "PGlite failed to initialize properly" for a company | The data folder was copied while the app ran, or was copied from a half-written state. Restore that company from backup. |
| Permission errors writing to `/data` | `sudo chown -R 1000:1000 data`. |
| Two containers / a second copy on the same data | Stop the extra one. One instance only. |
