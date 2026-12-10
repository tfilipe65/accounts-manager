// Teia Firme: the bank withholds 25% IRC on the interest of the TOTA savings. The four withholding lines of 2026 sit on 1301
// "Interest earned", so the interest shows net of tax. The same withholding on the BCP savings account (51.88 and 72.76) is on
// 6203 "Corporate income tax payable (IRC)", where tax paid on account belongs (it is set against the year's IRC, it is not a cost).
// The four TOTA lines move to 6203 as well, so the interest shows in full and the treatment is the same everywhere:
//   27 Jan 2026  1.51   27 Apr 2026  2.51   27 Jul 2026  2.16   27 Oct 2026  1.83     (8.01 in all)
// Bank balances do not change. 2026 profit goes up by 8.01.
//
//   node scripts\teia-interest-withholding-to-irc.mjs --data-dir <folder>                 (dry run: writes nothing)
//   node scripts\teia-interest-withholding-to-irc.mjs --data-dir <folder> --apply         (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)
// Runs on a COPY. Stops unless it finds exactly the four lines described above.

import fs from "fs";
import path from "path";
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

const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const eur = (x) => Number(x).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const report = [];
const out = (s = "") => { report.push(s); console.log(s); };

// id, date, amount withheld, the interest credited the same day (checked: the withholding must be 25% of it)
const LINES = [
  [25031, "2026-01-27", 1.51, 6.02],
  [25157, "2026-04-27", 2.51, 10.04],
  [25307, "2026-07-27", 2.16, 8.65],
  [25422, "2026-10-27", 1.83, 7.33],
];
const TOTA = 2;
const TOTAL = 8.01;

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const one = async (sql, p = []) => (await Q(sql, p))[0];

    const rows = await Q(`SELECT id, bank_account_id, payment_date::text AS d, description, in_amount, in_vat, out_amount, out_vat, account_no, transfer_id, split_id
      FROM bank_transactions WHERE id = ANY($1::int[]) ORDER BY id`, [LINES.map((l) => l[0])]);
    if (rows.length !== LINES.length) throw new Error(`Found ${rows.length} of the ${LINES.length} lines. Stopping.`);
    for (const [id, d, amt, interest] of LINES) {
      const r = rows.find((x) => x.id === id);
      if (r.bank_account_id !== TOTA || r.d !== d || r2(Number(r.out_amount) + Number(r.out_vat)) !== amt || Number(r.in_amount) !== 0 || Number(r.in_vat) !== 0)
        throw new Error(`Line ${id} is not the withholding of ${eur(amt)} on ${d} out of TOTA. Stopping.`);
      if (r.account_no !== 1301) throw new Error(`Line ${id} is on ${r.account_no}, not 1301 (already moved?). Stopping.`);
      if (r.transfer_id || r.split_id) throw new Error(`Line ${id} is part of a transfer or split. Stopping.`);
      const credit = await one(`SELECT id FROM bank_transactions WHERE bank_account_id = $1 AND payment_date = $2 AND account_no = 1301 AND in_amount = $3 AND description ILIKE 'JUROS CREDORES%'`, [TOTA, d, interest]);
      if (!credit) throw new Error(`The interest of ${eur(interest)} on ${d} is not on 1301 as expected. Stopping.`);
      if (Math.abs(amt - interest * 0.25) > 0.02) throw new Error(`${eur(amt)} is not 25% of ${eur(interest)}. Stopping.`);
    }
    if (r2(rows.reduce((s, r) => s + Number(r.out_amount) + Number(r.out_vat), 0)) !== TOTAL) throw new Error("The four lines do not add up to 8.01. Stopping.");
    if (!(await one("SELECT 1 AS x FROM accounts WHERE account_no = 6203"))) throw new Error("Account 6203 does not exist. Stopping.");

    const net = async (no) => Number((await one(`SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat),0),2) AS v FROM bank_transactions WHERE account_no = $1`, [no])).v);
    const bankBal = async (id) => Number((await one(`SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat),0),2) AS v FROM bank_transactions WHERE bank_account_id = $1`, [id])).v);
    const before = { tota: await bankBal(TOTA), a1301: await net(1301), a6203: await net(6203) };
    out(`Before: TOTA ${eur(before.tota)}; bank entries on 1301 ${eur(before.a1301)}, on 6203 ${eur(before.a6203)} (money in positive)`);
    for (const r of rows) out(`  ${r.d}  ${String(r.id).padStart(6)}  ${eur(Number(r.out_amount) + Number(r.out_vat)).padStart(6)}  ${r.description.replace(/\s+/g, " ").slice(0, 60)}`);

    await Q("UPDATE bank_transactions SET account_no = 6203 WHERE id = ANY($1::int[])", [LINES.map((l) => l[0])]);

    const after = { tota: await bankBal(TOTA), a1301: await net(1301), a6203: await net(6203) };
    out(`\nAfter:  TOTA ${eur(after.tota)}; bank entries on 1301 ${eur(after.a1301)}, on 6203 ${eur(after.a6203)}`);
    if (after.tota !== before.tota) throw new Error("The TOTA balance changed. Stopping.");
    if (r2(after.a1301 - before.a1301) !== TOTAL || r2(before.a6203 - after.a6203) !== TOTAL) throw new Error("The accounts did not move by 8.01. Stopping.");
    out(`\nInterest earned (1301) up by ${eur(TOTAL)}; IRC paid on account (6203) up by ${eur(TOTAL)} (debit); bank balances unchanged; 2026 profit up by ${eur(TOTAL)}.`);
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', 'Teia Firme: 25% IRC withheld on the TOTA savings interest of 2026 (4 lines, 8.01) moved from Interest earned to Corporate income tax payable, as for the BCP savings')");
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
  // letters and dashes only after the time: the app's backup list hides other names
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-irc-withholding.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "irc-withholding-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
