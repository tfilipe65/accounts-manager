// Teia Firme: register the 40 VAT returns already posted by teia-vat-three-accounts.mjs and teia-vat-nondeductible-to-costs.mjs
// in the new IVA Returns tables (vat_returns, vat_return_items), so the IVA Returns page knows they are done and only shows what is new.
// Creates the tables if the app has not yet (it applies db/migrations/20261211120000_vat_returns.sql the same way), links every payment and
// bill to its return, sets aside the two 2022 bills that settle the opening balance, and sets the cost account for confirmed VAT to 3704.
// Writes no journal: only the register.
//
//   node scripts\teia-vat-returns-register.mjs --data-dir <folder>             (dry run)
//   node scripts\teia-vat-returns-register.mjs --data-dir <folder> --apply
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { PGlite } from "@electric-sql/pglite";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const APPLY = flag("--apply");
const COMPANY = opt("--company", "teia-firme");
const DATA_DIR = opt("--data-dir", null);
if (!DATA_DIR) throw new Error("--data-dir <folder holding companies\\" + COMPANY + "\\db> is required.");
const DB_DIR = path.join(DATA_DIR, "companies", COMPANY, "db");
if (!fs.existsSync(DB_DIR)) throw new Error(`No database for company "${COMPANY}" at ${DB_DIR}.`);
const MIGRATION = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations", "20261211120000_vat_returns.sql");

const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const eur = (x) => Number(x).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const report = [];
const out = (s = "") => { report.push(s); console.log(s); };
const lastDay = (ym) => { const y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };

// payments whose period is not the one in the bank text (the same ones the closing script used)
const FIXES = {
  24306: { period: "2024-08" }, 24826: { period: "2025-06" }, 24831: { period: "2025-07" }, 23191: { period: "2023-02" },
};

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const one = async (sql, p = []) => (await Q(sql, p))[0];

    const has = await one("SELECT to_regclass('public.vat_returns') AS t");
    if (!has.t) {
      await tx.exec(fs.readFileSync(MIGRATION, "utf8")); // the same file the app applies; recorded so the app does not apply it again
      await tx.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
      await Q("INSERT INTO _migrations (name) VALUES ($1) ON CONFLICT DO NOTHING", [path.basename(MIGRATION)]);
      out("Created the VAT returns tables.");
    }
    if (Number((await one("SELECT COUNT(*) AS n FROM vat_returns")).n) > 0) throw new Error("vat_returns already has rows. Stopping.");

    const settlement = (await one("SELECT account_no FROM accounts WHERE role = 'vat_settlement' ORDER BY account_no LIMIT 1")).account_no;
    const closings = await Q(`SELECT entry_id, date::text AS d, MAX(description) AS descr,
        SUM(CASE WHEN account_no = 6201 THEN debit - credit ELSE 0 END) AS output,
        SUM(CASE WHEN account_no = 4302 THEN credit - debit ELSE 0 END) AS deducted,
        SUM(CASE WHEN account_no = $1 THEN credit - debit ELSE 0 END) AS paid
      FROM journal_entries WHERE description LIKE 'VAT return %' AND account_no IN (6201, 4302, $1) GROUP BY entry_id, date ORDER BY date`, [settlement]);
    if (closings.length !== 40) throw new Error(`Expected 40 closing journals, found ${closings.length}. Stopping.`);

    // the cost entries: "VAT not deducted - return <label>: ..." debit 3704
    const costs = new Map();
    for (const r of await Q(`SELECT entry_id, date::text AS d, description, SUM(debit - credit) AS v FROM journal_entries WHERE account_no = 3704 AND description LIKE 'VAT not deducted - return %' GROUP BY entry_id, date, description`)) {
      const label = r.description.match(/^VAT not deducted - return ([\d.]+):/)[1];
      costs.set(label, { entry: r.entry_id, v: r2(Number(r.v)) });
    }

    const returns = [];
    for (const c of closings) {
      const m = c.descr.match(/^VAT return (\d\d)\.(\d{4})(?:\.\.(\d\d)\.(\d{4}))?:/);
      if (!m) throw new Error(`Cannot read "${c.descr}". Stopping.`);
      const a = `${m[2]}-${m[1]}`, b = m[4] ? `${m[4]}-${m[3]}` : a;
      const label = m[4] ? `${m[1]}.${m[2]}..${m[3]}.${m[4]}` : `${m[1]}.${m[2]}`;
      const cost = costs.get(label);
      if (!cost && costs.size) { /* a return with exactly nothing not deducted has no cost entry */ }
      const nd = cost ? cost.v : 0;
      const deducted = r2(Number(c.deducted)), paid = r2(Number(c.paid)), output = r2(Number(c.output));
      if (c.d !== lastDay(b)) throw new Error(`Return ${label} is dated ${c.d}, not ${lastDay(b)}. Stopping.`);
      if (r2(output - deducted - paid) !== 0) throw new Error(`Return ${label} does not balance. Stopping.`);
      returns.push({ a, b, label, date: c.d, output, deducted, paid, nd, input: r2(deducted + nd), closing: c.entry_id, id: null });
    }
    const costTotal = r2([...costs.values()].reduce((s, x) => s + x.v, 0));
    if (r2(returns.reduce((s, r) => s + r.nd, 0)) !== costTotal) throw new Error("Some 'VAT not deducted' entries do not belong to a return. Stopping.");

    for (const r of returns) {
      r.id = (await one(
        `INSERT INTO vat_returns (period_from, period_to, output_vat, input_vat, paid, deducted, not_deducted, confirmed_amount, status, closing_entry_id, review_entry_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7,'confirmed',$8,NULL) RETURNING id`, [`${r.a}-01`, r.date, r.output, r.input, r.paid, r.deducted, r.nd, r.closing]
      )).id;
    }
    const returnFor = (period) => returns.find((r) => period >= r.a && period <= r.b);

    // items: bank payments on the settlement account, and the tax office's bills on it
    let linked = 0, aside = 0;
    for (const r of await Q(`SELECT id, payment_date::text AS d, out_amount + out_vat - in_amount - in_vat AS amt, COALESCE(description, '') AS descr FROM bank_transactions WHERE account_no = $1 ORDER BY payment_date, id`, [settlement])) {
      let period = FIXES[r.id]?.period;
      if (!period) { const m = r.descr.match(/\bIVA (\d\d)\.(\d{4})\b/); if (!m) throw new Error(`Payment ${r.id} has no period. Stopping.`); period = `${m[2]}-${m[1]}`; }
      const ret = returnFor(period);
      if (!ret) throw new Error(`Payment ${r.id} (${r.d}) belongs to ${period}, which no return covers. Stopping.`);
      await Q("INSERT INTO vat_return_items (return_id, kind, ref_id, amount) VALUES ($1,'bank',$2,$3)", [ret.id, r.id, r2(Number(r.amt))]); linked++;
    }
    for (const r of await Q(`SELECT l.id, pi.invoice_number AS num, l.amount_inc_vat AS amt FROM purchase_invoice_lines l JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id WHERE l.account_no = $1 ORDER BY pi.date, l.id`, [settlement])) {
      const m = r.num.match(/^IVA (\d\d)\.(\d{4})$/);
      if (!m) throw new Error(`A bill on the settlement account ("${r.num}") is not an IVA return bill. Stopping.`);
      const period = `${m[2]}-${m[1]}`;
      if (period < "2023-01") {
        await Q("INSERT INTO vat_return_items (return_id, kind, ref_id, amount, note) VALUES (NULL,'bill',$1,$2,$3)", [r.id, r2(Number(r.amt)), `${r.num}: settles the opening balance (VAT owed on 1 Jan 2023)`]); aside++;
        continue;
      }
      const ret = returnFor(period);
      if (!ret) throw new Error(`Bill ${r.num} belongs to ${period}, which no return covers. Stopping.`);
      await Q("INSERT INTO vat_return_items (return_id, kind, ref_id, amount) VALUES ($1,'bill',$2,$3)", [ret.id, r.id, r2(Number(r.amt))]); linked++;
    }
    for (const r of returns) {
      const s = r2(Number((await one("SELECT COALESCE(SUM(amount), 0) AS s FROM vat_return_items WHERE return_id = $1", [r.id])).s));
      if (s !== r.paid) throw new Error(`Return ${r.label}: its payments add up to ${eur(s)}, the closing journal says ${eur(r.paid)}. Stopping.`);
    }
    const cost = await one("SELECT account_no FROM accounts WHERE account_no = 3704");
    if (!cost) throw new Error("Account 3704 does not exist. Stopping.");
    await Q("UPDATE app_settings SET account_no_vat_cost = 3704 WHERE id = 1");

    out(`Registered ${returns.length} returns (${eur(returns.reduce((s, r) => s + r.paid, 0))} paid, ${eur(costTotal)} not deducted, all confirmed), ${linked} payments/bills linked, ${aside} set aside, cost account 3704.`);
    out("Every payment and bill on the settlement account is now accounted for: the IVA Returns page starts with nothing waiting.");
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', $1)", [`Teia Firme: ${returns.length} VAT returns registered in the IVA Returns tables`]);
    if (!APPLY) throw new DryRun();
  });
} catch (e) {
  if (!(e instanceof DryRun)) { console.error("\nSTOPPED: " + e.message); await db.close(); process.exit(1); }
  console.log("\nDry run: nothing written. Add --apply to write.");
}

const outDir = opt("--make-backup", null);
if (APPLY && outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const p = (v) => String(v).padStart(2, "0");
  const t = new Date();
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-vat-returns.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "vat-returns-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
