# Accounts Manager on accounts.algarvebuilders.net — what Filipe does

The books of several companies will live on this server, so it matters that it is backed up and kept private.
Three scripts do the work; your job is the **five steps below** (about 30 minutes, then 10 minutes on the final day).

**The program** is one container with embedded databases (no database server to install). **The data** is one folder, `deploy/data`.
Run **one instance only** on that folder, and never copy it while the app runs.

## You need

- A Linux server with **Docker + the Docker Compose plugin**, 4 GB RAM, a few GB of disk.
- The DNS record **accounts.algarvebuilders.net → this server's public IP**, and ports **80 and 443** open (Caddy gets the https certificate by itself).
- From Tony, in one folder: `accounts-manager-source-….tar.gz`, `accounts-data-….tar.gz` and the small `.sha256` / `fingerprint-desktop-….txt` files that go with each. Keep the data files private: they are the books.

## Step 1 — Set up (once)

```bash
tar -xzf accounts-manager-source-*.tar.gz
cd accounts-manager/deploy
bash setup.sh
```
Checks Docker, creates the secret settings file by itself, prepares the data folder, builds the program (a few minutes). If it stops, it says what is missing.

## Step 2 — Put the data on and start the app

```bash
bash migrate.sh /path/to/accounts-data-….tar.gz
```
Checks the file arrived whole, unpacks it, **proves every company is identical to Tony's PC**, then starts the app.
It must end with `IDENTICAL` and `DONE`. If it says `STOP`, do not go on: send Tony the message (and `fingerprint-diff.txt` if it made one).

## Step 3 — Check it

Open **https://accounts.algarvebuilders.net/companies**. It asks for the administrator sign-in (Tony's, same as on his PC). Tell Tony it is up; he checks the figures.

## Step 4 — Nightly copy to another machine (do this before the final day)

The app writes its own dated backups into `deploy/data/backups`. They must also leave this server every night:

```bash
echo '30 2 * * *  root  DATA=/full/path/to/accounts-manager/deploy/data DEST=user@backuphost:/backups/accounts/ /full/path/to/accounts-manager/deploy/backup-offsite.sh' | sudo tee /etc/cron.d/accounts-backup
```
(`DEST` is any other machine you can reach with ssh keys. Also keep a copy of `deploy/.env` somewhere safe.)

## Step 5 — The final move (Tony tells you the day)

The first run is **practice**: it only proves the process while everybody keeps working on the PC. On the final day Tony sends a new
`accounts-data-final-….tar.gz` (with its two small files). Run Step 2 again with it. It asks `Move it aside? Type yes`: answer `yes`
(the practice data is kept in a `data-before-…` folder, not deleted). Same checks, same `IDENTICAL`.

## Afterwards

| Need | Command (in `accounts-manager/deploy`) |
|---|---|
| Status / log | `docker compose ps` / `docker compose logs --tail 100 accounts` |
| Restart (clean) | `docker compose restart accounts` |
| Stop everything (clean, wait up to 45 s) | `docker compose stop` |
| Start again | `docker compose up -d` |

**Updating the program later:** unpack the new source package, copy your `.env` and `data/` into its `deploy/` folder (or move the folder), run `bash setup.sh` and `docker compose up -d`. The data is never touched.
**Restoring a company:** sign in as administrator, open the company, Settings → Backup → Restore.

## If something is wrong

| Symptom | Cause |
|---|---|
| `https://…` does not answer | DNS record missing or still spreading, or 80/443 closed. `docker compose logs caddy` |
| Signed out on every click / forms do nothing | The page is opened over http, or a proxy in front changes the `Host` header. Use https; pass the original `Host` and `X-Forwarded-For`. |
| "Create the administrator" page appears | `admin.json` was not unpacked. Run Step 2 again. |
| Permission errors on `data/` | `sudo chown -R 1000:1000 data` |

More detail (security checklist, running without Docker): `README-DEPLOY.md` in this folder.
