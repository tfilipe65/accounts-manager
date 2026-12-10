// Teia Firme: two fines from the tax office were entered as bills with the line on 6202 "VAT payable: settlement account":
//   13 Oct 2023  CIVA 07.2023           454.72   (Coima IVA 07.2023)
//   11 Feb 2025  IVA 11.2024 - coima    624.30
// A fine is not VAT paid: on 6202 it reduces the VAT payable and keeps the fine out of the costs. The earlier tax office fines
// (Multa IVA, Coima, ...) are on 3704 "Other expenses and losses"; these two move there too (0% VAT, like the others).
// The bills, their amounts and their payments do not change. Profit goes down by 454.72 in 2023 and by 624.30 in 2025; 2026 is untouched.
//
//   node scripts\teia-vat-fines-to-expense.mjs --data-dir <folder>                 (dry run: writes nothing)
//   node scripts\teia-vat-fines-to-expense.mjs --data-dir <folder> --apply         (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)
// Runs on a COPY. Stops unless it finds exactly the two lines described above.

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

// purchase invoice number, date, amount
const FINES = [
  ["CIVA 07.2023", "2023-10-13", 454.72],
  ["IVA 11.2024 - coima", "2025-02-11", 624.3],
];
const TOTAL = 1079.02;

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const one = async (sql, p = []) => (await Q(sql, p))[0];

    const lines = [];
    for (const [num, date, amt] of FINES) {
      const rows = await Q(`SELECT l.id AS line_id, pi.id AS inv_id, pi.date::text AS d, pi.doc_type, s.name AS supplier, l.account_no, l.amount_inc_vat, l.vat_perc
        FROM purchase_invoices pi JOIN suppliers s ON s.id = pi.supplier_id JOIN purchase_invoice_lines l ON l.purchase_invoice_id = pi.id
        WHERE pi.invoice_number = $1`, [num]);
      if (rows.length !== 1) throw new Error(`Bill "${num}" has ${rows.length} lines (expected 1). Stopping.`);
      const r = rows[0];
      if (!/tribut/i.test(r.supplier) || r.d !== date || r2(Number(r.amount_inc_vat)) !== amt || Number(r.vat_perc) !== 0) throw new Error(`Bill "${num}" is not the ${eur(amt)} fine of ${date} from the tax office. Stopping.`);
      if (r.account_no !== 6202) throw new Error(`Bill "${num}" is on ${r.account_no}, not 6202 (already moved?). Stopping.`);
      lines.push(r);
    }
    if (r2(lines.reduce((s, r) => s + Number(r.amount_inc_vat), 0)) !== TOTAL) throw new Error("The two fines do not add up to 1,079.02. Stopping.");
    if (!(await one("SELECT 1 AS x FROM accounts WHERE account_no = 3704"))) throw new Error("Account 3704 does not exist. Stopping.");

    const bill = async (no) => Number((await one(`SELECT ROUND(COALESCE(SUM(amount_inc_vat),0),2) AS v FROM purchase_invoice_lines WHERE account_no = $1`, [no])).v);
    const ap = async () => Number((await one(`SELECT ROUND(COALESCE(SUM(l.amount_inc_vat),0),2) AS v FROM purchase_invoice_lines l`)).v);
    const before = { a6202: await bill(6202), a3704: await bill(3704), all: await ap() };
    out(`Before: purchase lines on 6202 ${eur(before.a6202)}, on 3704 ${eur(before.a3704)}`);
    for (const r of lines) out(`  ${r.d}  line ${String(r.line_id).padStart(6)}  ${eur(r.amount_inc_vat).padStart(8)}  ${r.supplier}`);

    await Q("UPDATE purchase_invoice_lines SET account_no = 3704 WHERE id = ANY($1::int[])", [lines.map((l) => l.line_id)]);

    const after = { a6202: await bill(6202), a3704: await bill(3704), all: await ap() };
    out(`\nAfter:  purchase lines on 6202 ${eur(after.a6202)}, on 3704 ${eur(after.a3704)}`);
    if (after.all !== before.all) throw new Error("The total of the bills changed. Stopping.");
    if (r2(before.a6202 - after.a6202) !== TOTAL || r2(after.a3704 - before.a3704) !== TOTAL) throw new Error("The accounts did not move by 1,079.02. Stopping.");
    out(`\nVAT settlement (6202) debits down by ${eur(TOTAL)}; Other expenses (3704) up by ${eur(TOTAL)}: 2023 profit down by 454.72, 2025 profit down by 624.30; the bills and their payments are unchanged.`);
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', 'Teia Firme: two tax office fines (CIVA 07.2023 454.72 and IVA 11.2024 coima 624.30) moved from VAT settlement to Other expenses and losses')");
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
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-vat-fines.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "vat-fines-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
