# Moving the books from the desktop app to the server

The desktop app keeps each company as a folder of database files on Tony's PC. The server uses exactly the same files, so the
move is "copy the data folder, then prove it arrived whole". Nothing is converted. The desktop copy is never touched, so you can
always go back.

There are two people and three steps:

1. **Tony** (on the PC): packs the data and a *fingerprint* of it.
2. **Filipe** (on the server): unpacks it, shows that the server's fingerprint is identical, starts the app.
3. **Both**: check a few figures on screen, then switch over (and stop using the desktop copy).

Do a **practice run first** with a copy of the data, while everybody keeps working on the desktop. Only the final run is "the
move". After the final run the desktop copy must not be used for new entries (two copies would drift apart).

---

## 1. Tony: pack the data (on the PC)

1. Close Accounts Manager completely (File > Exit). Wait ten seconds.
2. Open PowerShell in the project folder (`C:\dev\accounts-manager`) and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\make-migration-bundle.ps1
   ```

   It refuses to run if the app is still open. It writes three files to the Desktop folder `accounts-migration`:

   | File | What it is |
   |---|---|
   | `accounts-data-<date>.tar.gz` | every company, the administrator login (`admin.json`) and the company list |
   | `accounts-data-<date>.tar.gz.sha256` | to check the file arrived whole |
   | `fingerprint-desktop-<date>.txt` | one line per company: counts, totals and a hash of every entry |

3. Send Filipe those three files **privately** (his own upload link or an encrypted channel, not plain e-mail): they are the books.
4. Also run `deploy\make-source-package.ps1` once to get the program package for him (no data, no secrets in it).

Not included on purpose: the old login secret (the server has its own `AUTH_SECRET`, so everybody simply signs in again once),
the browser cache and log files, and the old dated backups (the server makes its own).

## 2. Filipe: unpack and prove it (on the server)

Assumes the install in README-DEPLOY.md is done up to the point of "put the company data in `data/`", and the app is **not running**
(`docker compose stop accounts` if it is).

```bash
cd accounts-manager/deploy

sha256sum -c accounts-data-<date>.tar.gz.sha256            # must say: OK

# the data folder must be empty of old databases (a practice run: delete the previous practice data first)
tar -xzf accounts-data-<date>.tar.gz -C data               # makes data/companies/, data/admin.json, data/companies.json
sudo chown -R 1000:1000 data
ls data data/companies                                     # 6 company folders, admin.json, companies.json
```

**Prove it arrived whole.** With the app stopped, the server reads every company and prints its fingerprint:

```bash
docker compose build accounts                              # if not built yet
docker compose run --rm accounts node /app/tools/verify-data.mjs /data > fingerprint-server.txt
diff <(sed 1d fingerprint-desktop-<date>.txt) <(sed 1d fingerprint-server.txt) && echo "IDENTICAL"
```

(The first line of each file is the folder path and differs; everything else must be **identical**: every count, every total and
the hash for every company.) If anything differs, stop and tell Tony: do not start the app. Most likely the archive was cut
short or a different archive was unpacked; re-send it and check the `.sha256`.

Then start it:

```bash
docker compose up -d
docker compose logs -f accounts          # wait for "Ready"
curl -s https://accounts.algarvebuilders.net/healthz     # ok
```

## 3. Both: check on screen

1. Go to https://accounts.algarvebuilders.net/companies. The administrator login is **the same username and password as on the
   desktop** (it travelled in `admin.json`). No "create the administrator" page should appear; if it does, `admin.json` was not
   copied: stop and check `data/`.
2. Open each company (the first open of each company after a new program version updates its database; that can take a few
   seconds). Look at the **Checks** page (all "Agrees"), the **Trial balance** and the **Balance sheet**, and compare a couple of
   figures with the desktop (for example the Casas Algarve - Client Account **Owners' Accounts** page: owners' total should read
   the same, and "Held in banks and cash" should equal it plus the petty cash difference as before).
3. Each company's own users sign in as before with their own passwords (their password hashes are inside the company databases).
4. Check a printout of one report: the logo (Settings > Company logo) and the letterhead print at the top.
5. Make sure a backup appeared: after the first opening of a company, `data/backups/<company>/` has today's file.

## Switch-over rules

- Choose a time when nobody is entering data. Do the final pack (step 1) **after the last entry on the PC**, and move straight on.
- After the server is verified, **stop using the desktop app for entries**. Keep the desktop data folder (and the three files)
  untouched for at least a few weeks as the way back.
- If something is wrong on the server and cannot be fixed quickly: stop the server, go on with the desktop app, nothing is lost
  (as long as no new entries were made on the server; if there were, they exist only on the server, so do not delete its data).

## Going back (or taking a copy to the PC later)

Stop the server (`docker compose stop`), tar `data/companies`, `data/admin.json` and `data/companies.json`, and put them in the
desktop's data folder (`%LOCALAPPDATA%\net.algarvebuilders.accounts-manager`) with the app closed. `verify-data.mjs` works on
either side, so the same fingerprint check proves the copy.

## What is and is not moved

| Moved | Not moved (and why) |
|---|---|
| All companies: entries, invoices, bank registers, chart, settings, logos, users and their passwords, the audit log | The old login secret (the server uses its own; everyone signs in again once) |
| The administrator login (`admin.json`) and the company list (`companies.json`) | Browser cache, log files |
| | Old dated backups (the server starts its own; keep the old ones on the PC) |

The dated backups the app makes are consistent dumps and can be restored through **Settings > Backup > Restore** on the server too,
so a company can also be moved one at a time that way if ever needed.
