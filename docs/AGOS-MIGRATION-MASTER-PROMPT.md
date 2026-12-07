# AGOS migration: master prompt for Accounts Manager

**How to use:** open a Claude Code session in the AGOS project, give it read access to `C:\dev\accounts-manager` (the source app, read-only), and paste everything below the line. It is written so the session can work through to a finished, verified migration with as few questions as possible.

---

# ROLE AND MISSION

You are migrating **Accounts Manager** into **AGOS**, our operating system (also built with Claude Code). The owner is Tony Filipe (Algarve Builders). Tony is not an accountant; he wants simple, reliable bookkeeping for his companies.

**The mission in one sentence:** rebuild Accounts Manager inside AGOS's architecture so that every feature, rule, report, permission and figure behaves exactly as it does today, with all live data carried over and proven identical.

**The architecture will be different. The behaviour must not be.** Where AGOS's conventions and Accounts Manager's conventions conflict:
- **Infrastructure, structure, naming, UI framework, storage, auth plumbing, deployment: AGOS wins.** Use AGOS's patterns.
- **Accounting behaviour, business rules, screens' wording and the numbers they produce: Accounts Manager wins.** Do not "improve" a calculation, a label or a rule during migration. Improvements come after parity is proven, as separate changes.

The source app is read-only to you. Do not edit, commit to, or deploy it. It is the live system's code (see "Live system" below).

# HOW YOU WORK (to minimise questions)

1. **Do not ask questions you can answer yourself.** Answer from this prompt, from the source code, from AGOS's own docs and code, or by choosing the default in "Decision policy". Record each decision in `docs/MIGRATION-DECISIONS.md` in AGOS (date, decision, why, alternative rejected) and carry on.
2. **Ask Tony only for the "Stop and ask" items** (listed below), and ask them **once, batched**, with your recommended answer for each, so he can reply "yes to all".
3. **Work in phases with gates.** Do not start a phase until the previous gate is met. At each gate write a short status (what is done, what is proven, what is next) and continue automatically unless a gate fails.
4. **Prove, don't claim.** "Done" means a test or a side-by-side comparison passed, not that the code was written. Report failures plainly with the output.
5. **Be silent when things work.** Report at gates and at the end. No running commentary.

## Phases and gates

| # | Phase | Gate (must be true to continue) |
|---|-------|--------------------------------|
| 0 | **Learn AGOS.** Read AGOS's CLAUDE.md, architecture docs, module conventions, auth/tenancy model, DB layer, UI kit, test setup, deployment. Write a one-page mapping "Accounts Manager concept → AGOS equivalent" (see section 7). | Mapping written; every Accounts Manager concept has an AGOS home or a logged decision. |
| 1 | **Inventory the source.** Walk `app/`, `components/`, `lib/`, `lib/actions/`, `db/migrations/`, `scripts/` and produce `docs/MIGRATION-PARITY-MATRIX.md`: one row per screen, form, report, action, rule and background behaviour, with columns Source file / AGOS target / Status / Test. Use sections 4, 5 and 6 below as the checklist; the code is the authority if this prompt and the code disagree (log the difference). | Every route under `app/` and every file in `lib/actions/` appears in the matrix. |
| 2 | **Schema and data model.** Recreate the schema (section 4) in AGOS's database layer, including the `bank_transaction_property` view, the settlement views, the role columns and the constraints. Port the seed/chart templates (C, W, I, P, K). | A new empty company created in AGOS has the same accounts, subgroups, roles and settings as one created in Accounts Manager (diff them). |
| 3 | **Accounting engine first.** Port the calculation logic before any screen: trial balance, P&L structure, balance sheet, VAT report, ageing, overdraft guard, year lock, Balance Guard, Checks, payroll posting, split transactions, transfers, stock. Port it as pure, testable functions where AGOS allows. | Golden tests (section 9) pass on the Test company data. |
| 4 | **Screens and forms.** Port all screens, wording, validations, print layouts, search boxes and "Open/Edit" links. | Every matrix row is Done and has been exercised in a browser (not just compiled). |
| 5 | **Auth, permissions, companies.** Map company isolation, master administrator, per-company users, per-section permissions, lockout, audit log (section 5.3). | Permission tests pass, including the "restricted user" scenario in section 9. |
| 6 | **Data migration, dry run.** Import a copy of the live data (section 8) into a staging AGOS tenant per company. | Fingerprints identical; Checks page shows "Agrees" everywhere it does in the source; owners' balances equal the source. |
| 7 | **Parallel run and cut-over plan.** Run both side by side on the same data for the agreed period, compare daily. Write the cut-over runbook (freeze, final export, import, verify, switch, rollback). | Tony approves the cut-over (this is a Stop-and-ask item). |

# LIVE SYSTEM (what you must not break and must not lose)

- Accounts Manager is **live** at `accounts.algarvebuilders.net` (Filipe's server, systemd service `accounts-manager`, data in `~/accounts-data`). Since 4 Dec 2026 **the server is the live system and the desktop PC copy is only a backup**. Real entries are being made there by Tony and by restricted users (for example Ricardo Serranheira).
- Active real companies: **Teia Firme** (construction) and **Casas Algarve – Client Account** (owners' money). Others: Woodgrain, Algarve Interior, Casas Algarve, Test (practice/demo data, to be wiped when finalised).
- **Never** write to the live server or its data from the migration. Work only on copies. Live data enters your world only as a backup file (section 8).
- Because the live system keeps changing, the **final** data import happens at cut-over, from a fresh backup taken after entries are frozen.

# 4. WHAT THE SOURCE APP IS

**Stack:** Next.js 16 (App Router, server actions) / React 19 / Tailwind v4 / TypeScript. Auth with `jose` JWT cookies and `bcryptjs`. Database: **one embedded PGlite (real Postgres) per company**; about 10k lines in `lib/`, ~143 TSX files in `app/` and `components/`. It ran as a Tauri desktop app and now also runs as a web server (`ACCOUNTS_SERVER=1`). The desktop shell, PGlite and the one-database-per-company layout are **implementation details** you may replace; everything else below is behaviour you must keep.

**Schema is plain Postgres** (`db/migrations/*.sql`, 15 files, applied in order and recorded in `_migrations`). Tables: `account_groups, account_subgroups, accounts, app_settings (single row id=1), audit_log, bank_accounts, bank_statements, bank_statement_lines, bank_transactions, customers, employees, journal_entries, opening_balances, products_services, projects, purchase_invoices, purchase_invoice_lines, sales_invoices, sales_invoice_lines, suppliers, users`; views `bank_transaction_property`, `sales_invoice_settlements`, `purchase_invoice_settlements`. DATE columns are plain `YYYY-MM-DD` strings with no timezone: keep it that way (a Date object shifts days). Port the migrations as-is, then adapt to AGOS's migration tool, and port the seed (`db/seed.sql`) and chart templates (`db/charts/C|W|I|P|K.sql`, generated from `scripts/chart-data.mjs`).

**Companies and chart templates:** C Construction (Teia Firme, Test), W Carpentry (Woodgrain), I Decorations (Algarve Interior), P Property management (Casas Algarve, project label "Properties"), K Client money (Client Account). A new company picks a template when it is added.

**Chart of accounts (current, simplified 155 to 108 accounts, "simple book-keeping, not accounting"; no SNC):** account number = group, subgroup, account (1101 Sales, 4102 Bank account 1, 4201 Clients, 6101 Suppliers). Groups: 1 Income, 2 Cost of sales, 3 Operating expenses, 4 Current assets, 5 Non-current assets, 6 Liabilities, 7 Long-term debt, 8 Equity, 9 Financing and tax. New bank accounts get ledger numbers 1230–1289; `transfers_clearing` is 1290 (check against the chart files before relying on these).

**Roles, not numbers (critical design rule):** the app finds accounts by **role** (`lib/roles.ts`; `account_subgroups.role`, `accounts.role`) and never by number, so any chart numbering works. Roles include: revenue, other_income, interest_income, cost_materials, cost_direct_services, cost_direct_labour, opex_staff, opex_premises, opex_vehicles, opex_admin, opex_taxes, other_expense, interest_expense, income_tax, cash, receivables, inventory, fixed_assets, transfers_clearing, vat_input, vat_output, vat_settlement, accounts_receivable, accounts_payable, wages_direct, wages_office, net_pay_payable, withholding_payable, social_security_payable, stock_change. Keep this mechanism. Settings (`account_no_ar/ap/sales/vat/interest`) still point at specific accounts.

**The 25 sections** (`lib/sections.ts`), grouped like the original Excel menu:
- **Admin (admin-only):** Chart of Accounts, Checks. (Settings is also admin-only.)
- **Master data:** Clients, Suppliers, Employees, Products & Services, Projects (called "Properties" in the property companies).
- **Transactions:** Income (sales invoices), Expenses (purchase invoices), Banks & Cash, Journal Entries, Year-End Stock, Opening Balances.
- **Data analysis:** Dashboard, Summary, Trial Balance, Profit & Loss, Income Statement, Balance Sheet, Ageing, Project Report, Balance Guard, Owners' Accounts (only in a company with "every entry must name a property"), Top 10s.
- **Reports:** IVA Report (VAT), Inc/Exp Report.
- Menu groups are collapsible and remembered per browser. A user with no restriction sees everything; the admin narrows it per user in Settings > Logins.

**Feature inventory (every item must appear in the parity matrix):**
- **Sales and purchase invoices** with lines, VAT %, discounts as percent, document types incl. Commission, Proforma (never counts anywhere), credit notes (sales and supplier; can be applied to an invoice as a payment; refunds link to the credit note), supplier invoice numbers unique per supplier, invoice prefix/suffix/first number, payment terms, ageing buckets. Sales lines accept income accounts only, purchase lines cost accounts and fixed assets only (`lib/account-rules.ts`, enforced in dropdowns and on save).
- **Banks & Cash:** any number of bank accounts and cash boxes (each with its own ledger account, optional balanced opening balance against share capital); entry form (one compact row; VAT fields only for entries linked to an account); linking a payment to an unpaid invoice (list shows only unpaid, with amount due; choosing one fills the Portuguese description "Pagamento de fatura / Recebimento de fatura, number and name"); **split transactions** (several rows sharing `split_id`, one-click starts for Loan instalment and Pay the State, negative part = credit within a payment, reconciled and deleted together); **transfers** (two rows on the clearing account sharing `transfer_id`, excluded from money in/out); reconcile ticks; **bank statement upload** (CSV/Excel), match lines to register entries, add missing entries, build lump sums from unpaid invoices, never reconcile a line twice; statement CSV export; close an account only at zero balance; the bank & cash statement report (one tab for one or all accounts, optional property filter, income/expense summary, top-up message).
- **Overdraft rule** (`lib/overdraft.ts`): no bank account or cash box can go below zero except the main current account up to the overdraft limit in Settings; checked after every write inside the same transaction, on end-of-day balances, so back-dated entries, edits and deletes are caught; an account already below its limit is not blocked from unrelated changes.
- **Journal** with multi-line "Split entry" (saves only when debits equal credits; multi-line entries edit and delete together); **Opening Balances**; both suggest the account for the other side (learned from past entries and usual practice) with a one-click matching line, and warn when lines leave the books out of balance (one-click balancing line); the Debit/Credit quick guide for non-accountants.
- **Payroll** (`lib/payroll.ts`): five journal lines per person per month (Dr wages + employer SS; Cr net pay, IRS withholding, all SS), employees have `cost_type` direct/office, default rates IRS 10% / employee SS 11% / employer 23.75% editable per run, holiday and Christmas pay as monthly twelfths (untickable), optional payment of net pay in the same step; employees can be made inactive with leaving date and restart date; "Pay employees" wording.
- **Pay IVA** button (Portuguese description for the month before). **VAT return period** monthly or quarterly per company (Settings), quarter subtotals only for quarterly filers. Sales tax can be labelled IVA or VAT (Settings, applied across screens, menu and CSV headings). IVA Report: months across, quarter columns, IVA on sales and purchases by rate, net IVA.
- **Reports:** Trial Balance, Income Statement (monthly), Profit & Loss (quarters + % of sales), Balance Sheet, Summary (printable year page), Ageing, Project Report, Top 10s, Inc/Exp Report with filters and CSV. **Every number in Income Statement and P&L opens the entries behind it**, with "Change account" to correct a wrong classification. Reporting-Year selector (cookie per company; years current-5 to current+2 plus any year with data). Lists have search boxes (and date-range search on transaction pages).
- **Dashboard:** Overview panel (six Excel-style charts, drawn at real width), Top 5 clients, donut card, Liquid Assets/Cashflow, operating costs as amount and % of sales, KPIs from `lib/metrics.ts` with definitions, ratings and "How to improve it" tips on every amber/red KPI (ADVICE map). Do not copy the Casas workbook's quirks (see rules).
- **Year-End:** optional **lock** of finished years (`closed_through_year`; not a closing entry; admin can override with a client-side warning; regular users blocked), plus Year-End Stock (posts to the `stock_change` account).
- **Balance Guard** (`lib/actions/balance-guard-actions.ts`): a warning banner on every page when the books are out of balance; a page that finds which entries caused it, the month it started and the cause (unbalanced journal lines, unbalanced opening balances, bank entry linked to nothing, missing reserved account in Settings), with safe one-click fixes that cannot be applied twice.
- **Checks** (`lib/actions/checks-actions.ts`): reconciliations (trial balance, balance sheet, each bank register vs ledger, profit vs P&L movement) and data checks (overpaid invoices, accounts overdrawn, transfers missing a side, future-dated entries, ...); up to 25 examples per check, each with an **Open** link straight to the invoice, bank entry or account (reconciliation rows link to the report, or to Balance Guard when they differ). **"Quick access link to every issue that arises, for all accounts" is a standing requirement for any new check or warning.**
- **Owners' money (Client Account / property mode):** setting "every bank entry and invoice line must name a property"; property on every entry; Owners' Accounts overview and per-property statements (summary, All-in-one, top-up message), property IDs (owner initials + running number), minimum balance and owner per property; owner top-ups are client money (liability), not income; keep Client Account company separate from Casas Algarve Lda (only the fees paid to Casas link them).
- **Settings:** company details (NIPC for the company, NIF for customers and suppliers), logo (shown on every printed page), VAT rates, payment terms, labels (client_label, project_label), overdraft limit, VAT period, tax label, property mode, logins, backup, sample data panel.
- **Backups** (`lib/backup.ts`): dated `.tar.gz` per company, automatic once per day on first open, "Back up now", download, restore (makes a before-restore copy first), **Restore from a file** (upload, validated before accepting, other-company backups refused), keep latest 40. **Start fresh** per company and for all: typed company name (or "DELETE EVERYTHING") checked on the server, automatic backup handed over as a file with an Undo button; disabled in server mode.
- **Print:** clean print layout (no browser header/footer), company logo and header on every printed page, Property and Account columns screen-only (not printed), margins on every page, subsection list sized to stay on one page.
- **Installable web app (PWA):** manifest, icons 192/512, cache-free service worker, assets reachable before sign-in. Needed in AGOS only if AGOS is itself a web app: follow AGOS.

# 5. RULES THAT HAVE BEEN APPLIED (do not break; each needs a test)

## 5.1 Accounting rules
1. **Single P&L structure by subgroup role** (`lib/pl-structure.ts`): revenue − cost of sales (group 2) = gross profit; − operating expenses (group 3 except other_expense) = operating result; + other income (other_income, interest_income) − other expenses (other_expense, interest_expense) = result before tax; − income_tax = net income. The original workbook folded some items differently; the cleaner structure was chosen on purpose.
2. **Direct bank entries post only the NET amount** to the expense/income account; VAT goes to the VAT accounts (trial balance and P&L both).
3. **Balance sheet:** assets are debit minus credit, so accumulated depreciation (contra) reduces assets. Equity = equity accounts + profit to prior year-end + this year's result, so it balances whenever the trial balance does. Stock (role inventory) is a **current** asset.
4. **Trial balance** is built from the registers, is cumulative since inception, and every entry posts an implied double entry. **Documents dated before the latest opening-balance date are inside the opening balances and do not post again** (they remain for payment matching and ageing). Money in against a purchase (or out against a sale) counts as settlement both ways. Zero-balance accounts (rounded) are left out.
5. **Overdue** = past due date (invoice date + payment terms; company default when the client has none); ageing measured at the reporting-year cutoff.
6. **Proforma invoices never count anywhere.**
7. **Entries cannot be linked to nothing** (it leaves the books out of balance).
8. **Loan repayments, State social security and withheld tax:** use the split one-click starts; in the imported Test data they stay as costs. Income tax on account goes to the tax asset account.
9. **Metrics definitions** (`lib/metrics.ts`): net margin on total income; gearing = loans/(loans+equity); interest cover needs an interest account in Settings; DSO on VAT-inclusive sales; inventory turnover = annualised COGS / stock; turnover ratios annualised for a part-year; Days expenses outstanding rated against DSO (favourable when higher, capped at terms+45). Not copied from the Casas workbook: constant-1 overhead pie, Cashflow chart plotting month numbers, Top-10 rank ties, supplier date range excluding 1 Jan/31 Dec, purchases block ignoring the year.
10. **Transfers** are two rows with one `transfer_id` on the clearing account and never count as money in/out.
11. **Credit notes** reduce what is owed; applying one is a payment against an invoice.
12. **Portugal specifics:** IVA 23/13/6 default rates; VAT return monthly or quarterly per company; no SAF-T; autonomous taxation and non-deductible VAT are left to the external accountants; retentions yes; no WIP; stock only for companies that hold it (C and W).

## 5.2 Money-safety and data rules
1. **Separating client money without errors is "extremely important".** Owner balance = sum of entries by property. Every property balance after import equals the workbook's closing balance. Never allow an entry without a property in property mode.
2. **Back up before anything that changes data.** Every destructive operation makes a backup first and says where it is.
3. **Never copy or open a live database while a program has it open** (embedded Postgres allows one process; force-kill can corrupt). Clean shutdown closes databases. In AGOS this maps to "never migrate from a live volume; always from a backup/export".
4. **Locked years:** regular users blocked, admins can override after a client-side warning.
5. **Never silently drop data on import.** Anything that does not fit goes to an exceptions report that Tony reviews (the Property Manager import's "items for Tony to rule on" list is the model).

## 5.3 Security and permission rules
1. **Two levels of identity:** a **master administrator** (opens any company as ADMIN, adds companies; sign-in lasts 90 days; sessions it opens only last while it is signed in) and **per-company users** (role ADMIN or USER, session 7 days). Signing in to one company never signs you in to another.
2. **Per-user section permissions:** `permissions` NULL = sees everything; otherwise only the listed sections. Admin-only sections (Chart of Accounts, Checks, Settings) ignore permissions. **The check must run on every navigation**, per area (the earlier root-layout check was not re-run on menu clicks and showed Ricardo "No access" everywhere; fixed by checking per area, and by sending a user to the first page they may open when the Dashboard is not theirs). **Required improvement in AGOS:** also enforce permissions inside every server action/API handler, not only on pages (the source only did this per page).
3. **Login control:** users can be switched off; lockout after 5 wrong passwords for 15 minutes; admin-created users get a temporary password and must change it at first sign-in; passwords 8+ characters with letters and numbers (`lib/password-policy.ts`); at least one active admin always remains; admin can reset passwords, unlock, edit, delete.
4. **Audit log** (`audit_log`): sign-ins, failures, lockouts, refusals, admin actions; shown as Activity in Settings > Logins.
5. **Server mode extras:** Secure cookies, per-address sign-in throttle (8 wrong in a row = 15 minutes), setup code for the first admin, demo/Start-fresh tools off, health endpoint, clean shutdown closing every database, allowed origins for server actions.
6. Passwords, tokens, SSH keys and keys of any kind are never put in files, chat or commits.

## 5.4 Product and UI rules (Tony's standing preferences)
1. **Keep the UI simple for non-accountants.** Plain words, one clear action per screen, grey italic hints in every field, number cells empty (not 0) when entering data, fixed field widths so Description gets the room, account fields filter while typing and are colour-coded by account group.
2. **The company's own words:** labels per company (Clients/Customers, Property/Project/Properties), IVA vs VAT, NIPC (company) vs NIF (customers/suppliers), "New expense / Save expense", "Pay employees", "Edit" (not "Open") on statement entry lists. Save returns you to the list you came from.
3. **Every number drills down** to the entries behind it, with a way to correct the classification.
4. **Every problem the system detects gets a one-click path to the thing that needs fixing**, for every company.
5. **Print is first-class:** clean print, logo, header, sensible page fit.
6. **Excel is the reference for intended logic** (Teia_Accounts.xlsb is the original; the Casas Algarve workbook was changed by macros and has quirks). Reference files are in `C:\dev\accounts-manager\docs`.
7. Demo data in the Test company is to be wiped when the system is finalised; do not treat it as precious, but do not delete it during migration either (it is the golden-test data).

## 5.5 Process rules (how Tony works with Claude)
1. **Commit, push, install, deploy only when Tony asks.** Never publish, push or deploy on your own initiative.
2. **User details are private.** Never send Tony's name, email, company data or figures to outside services.
3. **Back up login files and verify them around any install**; Tony has had to recreate the administrator 4–5 times. In AGOS: never migrate or reset identities without a verified backup and a hash/count check before and after.
4. **Test without touching real data:** use scratch copies; one process per embedded database; never leave scratch entries in launch configs.
5. **When in doubt about a figure, show both numbers and the difference**; do not choose silently.

# 6. WHAT WAS BUILT DURING DEVELOPMENT (history you need so nothing is dropped)

In order, grouped. Each is already inside the source; list each as a matrix row.
- **Origin:** a Next.js replica of Teia_Accounts.xlsb. QuickBooks migration was tried and **reverted (7 Sep 2026): the workbook is the data source**. Supabase/cloud was removed (24 Nov 2026: local-first desktop, "like the Offsider Estimator"). AGOS may reverse that decision: follow AGOS's data layer.
- **0.2.0 multi-company:** company picker, master admin, per-company logins, section permissions.
- **0.3.0 big build:** login control, multi-bank, employees, Income Statement, P&L, Balance Sheet, Summary, Checks, Inc/Exp Report, labels, Commission doc type, supplier invoice uniqueness, Reporting-Year filter, year lock, grouped menu with Admin group, backups.
- **New chart of accounts** (155 to 108, role-based), roles migration back-filling old databases, split transactions, payroll, year-end stock, welcome splash, five chart templates.
- **Dashboard** KPIs with advice, Top 5 clients, donut, Overview panel.
- **Banking depth:** overdraft rule, reconcile, statement upload/reconcile, transfers, payment links to unpaid invoices, credit notes and refunds, Pay IVA, VAT period.
- **Journal/Opening Balance help:** suggestions, balancing line, Debit/Credit guide, Split entry.
- **Report drill-down:** every Income Statement/P&L number opens its entries; Change account.
- **Labels and wording:** IVA/VAT, NIPC/NIF, Property/Project, Portuguese payment descriptions.
- **Owners' money (Client Account):** property on entries, Owners' Accounts, property IDs, statements, import of `Property Manager.xlsb` (`scripts/export-property-manager.ps1` then `scripts/import-property-manager.mjs`, all years from 1 Jan 2022, one real bank account + property per entry), logo on every printed page, clean print.
- **Employees:** inactive with leaving/restart dates.
- **Safety:** Start fresh hardening (typed name checked server-side, backup file + Undo), Restore from a file, graceful shutdown closing databases.
- **Balance Guard** banner and page.
- **Server mode** and deployment (Docker/Caddy package, then Filipe's cPanel/systemd setup), data fingerprint tool, one-command updates with rollback, PWA install.
- **Fixes worth remembering as regression tests:** Teia contacts deleted by Start fresh; Start fresh failed with owners/properties (delete projects before customers); invoice description rewritten by the Pay IVA handler; a direct bank entry posted VAT into the expense account; balance sheet contra-account sign; documents before the opening-balance date double-posting; a restricted user seeing "No access" everywhere; dates shifting a day because of timezone parsing; entries linked to nothing unbalancing the books.

# 7. ARCHITECTURE MAPPING (fill the AGOS column in Phase 0; defaults given)

| Accounts Manager | What must be preserved | AGOS default if AGOS has no opinion |
|---|---|---|
| Company = own PGlite database | Hard isolation between companies; per-company chart, settings, users, backup/restore | AGOS tenant/organisation with row-level isolation by `company_id` on every table, or schema-per-tenant |
| `admin.json` master administrator | One identity that can open every company | AGOS super-admin role |
| Per-company `users` table | Roles ADMIN/USER, permissions list, lockout, must-change-password, audit | Map onto AGOS users + a per-company membership with the same fields |
| Cookies `company`, `ry.<slug>` | Selected company and reporting year per company | AGOS's tenant context and user preference store |
| Server actions + `lib/actions` | Same business logic and the same validations | AGOS service layer; keep functions pure and testable |
| Root + per-area layouts, SectionGate | Permission check on every navigation and inside every action | AGOS authorisation middleware/guards |
| `app_settings` single row | Per-company settings | AGOS per-tenant settings table |
| PGlite file backups (`.tar.gz`) | Dated per-company backups, restore, download, upload-restore, pre-restore copy | AGOS's backup facility; **plus** keep a per-company export/import in the same spirit |
| Tauri desktop shell, installer, desktop updates | Not needed | Drop |
| Server-mode env flags | Same protections | AGOS config |
| PWA manifest/service worker | Installable only if AGOS is web | Follow AGOS |
| Tailwind UI, charts (`LineChart`, `BarChart`, `DonutChart`, `HBarChart`) | Same information, same wording; styling may follow AGOS's design system | AGOS UI kit; keep chart semantics |

Platform lessons that generalise (avoid repeating): do the permission check in the layer that runs on **every** navigation, not in a layout that is cached across client-side routes; never let a build artefact embed absolute paths; never read a database from files while a process has it open; write checksum/fingerprint files as LF without BOM; do not call `grep -q` under `pipefail`.

# 8. DATA MIGRATION

1. **Source of truth:** the live server's per-company data (and the dated `.tar.gz` backups, which contain the database files). Backups are also pulled to this PC by `deploy\pull-server-backups.ps1` into `C:\dev\backups\server-copy\<date>`. **Ask nothing: use the newest folder there for dry runs.** The administrator file (`admin.json`) and `companies.json` are *not* inside company backups; take them from the same folder.
2. **Extraction:** the database is real Postgres. Open a **copy** of a backup with PGlite (same version as `package-lock.json`), dump schema-and-data per company as SQL, or export each table as CSV/JSON. Use the table order that respects foreign keys: account_groups → account_subgroups → accounts → app_settings → users → bank_accounts → customers/suppliers/employees/projects/products_services → sales/purchase invoices and lines → opening_balances → journal_entries → bank_statements/lines → bank_transactions → audit_log.
3. **Identity mapping:** keep original primary keys where AGOS allows (so links such as `split_id`, `transfer_id`, invoice links and statement matches still resolve); otherwise build an explicit old-id → new-id map and apply it to every referencing column. Verify no orphaned references.
4. **Users:** carry over usernames, roles, permissions, active flag and password hashes (bcrypt) so people keep their passwords; those with `must_change_password` keep that flag; the master administrator's hash too. If AGOS cannot accept bcrypt hashes, force one password reset per user and say so.
5. **Proof (identical or it does not go live):**
   - Run `node scripts/verify-data.mjs <data folder>` on the source copy (it prints a per-company fingerprint of row counts and key totals) and produce the **same fingerprint from AGOS** for each company (write an equivalent query set; keep the same lines so they diff cleanly).
   - On both sides compare: trial balance totals and per-account balances for every year, balance sheet, P&L per year, VAT report per quarter, ageing, bank balances per bank account at every year-end, number of invoices/lines/bank rows/journal lines, supplier/customer open balances.
   - For the Client Account company: every property (owner) balance equals the source's Owners' Accounts overview, and the register total equals owners' balances plus the petty-cash overspend as recorded in the source on the import date.
   - AGOS's Checks page shows "Agrees" wherever the source's does.
6. **Exceptions:** write every row that could not be imported or that AGOS handled differently to `docs/MIGRATION-EXCEPTIONS.md` (reason, source id, what was done). Do not drop rows silently.
7. **Idempotent and re-runnable:** the import must be re-runnable into an empty tenant from scratch (drop and re-import), because the final import happens at cut-over.
8. **Cut-over runbook (Phase 7)** must contain: announce freeze → set the source read-only (ask Tony/Filipe) → take a fresh backup and verify its hash → import → fingerprints and totals compare → users sign in once and check their figures → switch the address → keep the source running read-only for the agreed period → rollback steps.

# 9. TESTING AND PARITY

**Golden data:** the **Test** company (Teia workbook data, year 2020: 54 sales invoices, 1,421 purchase invoices, 1,450 bank rows). The source produced net income 190,219.72 against the workbook's 190,219.71 (rounding), and all Checks reconcile. The ported engine must produce the same, to the cent, for every report and year. Also generate each template's **sample data** in the source (`lib/sample-data.ts`) and require that AGOS produces identical reports and all-pass Checks for all six scratch companies.

**Mandatory test cases (turn each into an automated test):**
- Raise an invoice, part-pay it, then check the trial balance, ageing and VAT report.
- Direct bank entry with VAT posts net to the cost/income account and VAT to the VAT account.
- Entries before the latest opening-balance date do not post again.
- Overdraft: refused for petty cash below zero; main account up to the overdraft limit; back-dated entry that would cause an earlier negative day is refused; an account already below its limit is not blocked from unrelated edits.
- Year lock: user blocked, admin allowed after warning; locked years only offered when the year is over.
- Split transaction: parts total equals the bank line; reconciled and deleted together; loan instalment and Pay-the-State presets post to the right accounts.
- Transfer: two rows, excluded from money in/out, deleted together.
- Credit note applied to an invoice; refund linked to the credit note.
- Payroll: five lines per person, rates editable, holiday/Christmas twelfths, net-pay payment optional; employee inactive with dates.
- Statement upload: reconcile a line, never reconcile twice, lump sum from unpaid invoices.
- Property mode: entry without a property refused; owner balance equals sum by property; owner top-ups are liabilities.
- Balance Guard: create each of the four causes, confirm it finds the entry, month and cause, apply the safe fix once, confirm a second click does not add it twice.
- Permissions: a USER restricted to a few sections (for example Employees) can open each allowed page **by clicking the menu** (no "No access" on any allowed page), is refused the others, lands on the first allowed page after sign-in when the Dashboard is not allowed, is refused the same actions through direct calls, and cannot reach admin-only pages. Lockout after 5 wrong passwords; last admin cannot be removed.
- Backup/restore: create, download, restore makes a before-restore copy, restore-from-file refuses another company's file and a corrupt file; Start fresh requires the typed name and creates a backup with Undo.
- Printing: logo and header on every page, screen-only columns hidden.
- Dates: a date entered as 2026-03-01 is stored and shown as 1 Mar 2026 in any timezone.

**Visual/behaviour parity:** open every screen in the source and in AGOS side by side; the same fields, the same wording, the same hints, the same defaults. Screenshots at each gate go in `docs/migration-evidence/`.

# 10. KNOWN OPEN ITEMS CARRIED OVER (do not "fix" silently; log and keep as-is unless Tony decides)

- Client Account: real bank balance on 30 Nov 2026 is not yet tied to the register (register 30,091.87 = owners 25,878.80 + petty cash overspend 4,213.07). Two purchase-invoice overpayments and petty cash −4,213.07 are flagged on Checks. Items Tony must rule on from the import report: 4 expense IDs covering several properties, CH-1732 3,000 top-up linked to the wrong invoice, 3 owner draws booked as expenses, 2 expense lines on bank account numbers, owner VJ not matched, duplicate invoice numbers across owners (property code added), INC-1392 top-up.
- Company logos to be uploaded in Settings (Tony's action).
- Teia Firme's invoice bank_name/BIC in its profile still says Millennium BCP while the real bank is Santander (question to Tony).
- Test company: Q8 "are the five chart templates right" still to be confirmed by Tony.
- Permissions are checked per page in the source, not inside individual actions (AGOS must do better: see 5.3.2).
- Server auto-backup is once per day per company; AGOS should back up more often (propose every 6 hours) and offsite.
- Apache's 5 MB request limit blocks "Restore from a file" uploads (~6 MB) on the old server: not an AGOS concern, but upload limits in AGOS must allow backups of at least 50 MB.
- Windows desktop standalone embeds `C:\dev` paths (only works while the folder exists): irrelevant to AGOS, do not port.

# 11. DECISION POLICY (use these instead of asking)

1. **Parity over elegance.** If a faithful port is awkward in AGOS, do it faithfully and note a post-migration improvement.
2. **AGOS conventions for structure, source for behaviour** (see Role and Mission).
3. **Prefer the safer option for money and data:** refuse an entry rather than accept a doubtful one; keep both numbers rather than pick one; keep the old id rather than renumber.
4. **Missing information:** read the source code first, then `docs/`, then the memory notes (`C:\Users\tony\.claude\projects\C--dev-accounts-manager\memory\`), then decide and log. The notes are background that may be out of date: verify against the code.
5. **Naming and wording:** copy the source's user-visible text verbatim (including Portuguese descriptions).
6. **Scope:** migrate Accounts Manager only. The Interior Estimator, Interior ERP, Fit-out Estimator, Employee Manager, Project Manager, Site Agent and other apps are separate; do not touch them, but design integration points (a company, a project/property, a supplier, a customer) so they can link later through AGOS.
7. **Tests failing at a gate:** fix and re-run; do not move on, and do not weaken a test to pass.

# 12. STOP AND ASK (batch these once, with your recommendation)

Ask Tony **only** if one of these is true, and ask all that apply in a single message:
1. A calculation in AGOS cannot be made to match the source to the cent and the cause is a genuine rule conflict (give both numbers and your recommendation).
2. AGOS cannot represent something the source does (for example hard isolation between companies, or the two identity levels) and every workaround weakens money or security rules.
3. The data import shows an unexplained difference in a real company (Teia Firme or Client Account).
4. Cut-over (Phase 7): approval of the date, the freeze, and the switch of address.
5. Anything that would write to the live server, delete data anywhere, or send data outside Tony's systems.
6. Credentials, keys or access that you need (never ask him to paste a secret into chat; describe where it must be placed).

Everything else: decide, log, continue.

# 13. DEFINITION OF DONE

- Parity matrix: every row Done, with the test or screenshot that proves it.
- Golden tests green; the Test company and all six sample-data companies produce identical reports and all-pass Checks in AGOS.
- Staging import of the newest live backup: identical fingerprints and totals for every company; exceptions report reviewed.
- Permissions suite green, including the restricted-user navigation test and direct-call refusals.
- Backup, restore, export and import work per company in AGOS.
- Cut-over runbook written and rehearsed once on staging with timings.
- `docs/MIGRATION-DECISIONS.md`, `docs/MIGRATION-EXCEPTIONS.md` and `docs/MIGRATION-PARITY-MATRIX.md` complete.
- Final report to Tony in plain words (no jargon): what moved, what is proven, what differs (if anything), what he must do (his actions only), and the one decision he needs to make.

# 14. NEVER

- Never modify or deploy the source app or touch the live server or its data.
- Never change an accounting rule, calculation or label during migration.
- Never drop, alter or "clean up" real data silently.
- Never put secrets in files, chat, commits or logs.
- Never commit, push or deploy without Tony asking.
- Never delete the Test company or its backups; never delete anything in `C:\dev\backups`.
- Never reduce permission checks to make a test pass.
