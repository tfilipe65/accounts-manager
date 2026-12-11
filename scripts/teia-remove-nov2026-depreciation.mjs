// Teia Firme: depreciation is booked once a year, on 31 December. Remove the entry dated 30 Nov 2026
// "Depreciation 2026 (January to November): ..." (Dr 3601 Depreciation / Cr 5201 Accumulated depreciation, 47,280.68).
// The full-year 2026 entry goes in on 31 Dec 2026 as for 2023, 2024 and 2025. 2026 profit rises by 47,280.68 until then.
//
//   node scripts\teia-remove-nov2026-depreciation.mjs --data-dir <folder>            (dry run)
//   node scripts\teia-remove-nov2026-depreciation.mjs --data-dir <folder> --apply
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)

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

const eur = (x) => Number(x).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const report = [];
const out = (s = "") => { report.push(s); console.log(s); };
const ENTRY = "509b039e-a208-49ab-951f-2d055c8a5f87"; // lines 931 (debit 3601) and 932 (credit 5201)

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const lines = await Q("SELECT id, date::text AS d, account_no, debit, credit, description FROM journal_entries WHERE entry_id = $1 ORDER BY id", [ENTRY]);
    if (lines.length !== 2) throw new Error(`Expected 2 lines in the entry, found ${lines.length}. Stopping.`);
    const dr = lines.find((l) => l.account_no === 3601), cr = lines.find((l) => l.account_no === 5201);
    if (!dr || !cr || lines.some((l) => l.d !== "2026-11-30") || Number(dr.debit) !== 47280.68 || Number(cr.credit) !== 47280.68 || !/^Depreciation 2026 \(January to November\)/.test(dr.description))
      throw new Error("The entry is not the 30 Nov 2026 depreciation of 47,280.68 (debit 3601, credit 5201). Stopping.");

    const bal = async (no) => Number((await Q("SELECT ROUND(COALESCE(SUM(debit - credit), 0), 2) AS v FROM journal_entries WHERE account_no = $1", [no]))[0].v);
    const b5201 = await bal(5201), b3601 = await bal(3601);
    const y26 = Number((await Q("SELECT ROUND(COALESCE(SUM(debit - credit), 0), 2) AS v FROM journal_entries WHERE account_no = 3601 AND date >= '2026-01-01' AND date <= '2026-12-31'"))[0].v);
    await Q("DELETE FROM journal_entries WHERE entry_id = $1", [ENTRY]);
    const a5201 = await bal(5201), a3601 = await bal(3601);
    if (Math.abs(a5201 - b5201 - 47280.68) > 0.005) throw new Error("5201 did not move by 47,280.68. Stopping.");
    const left26 = Number((await Q("SELECT ROUND(COALESCE(SUM(debit - credit), 0), 2) AS v FROM journal_entries WHERE account_no = 3601 AND date >= '2026-01-01' AND date <= '2026-12-31'"))[0].v);
    if (left26 !== 0) throw new Error(`3601 still has ${eur(left26)} dated 2026. Stopping.`);
    const unbalanced = Number((await Q("SELECT ROUND(COALESCE(SUM(debit - credit), 0), 2) AS v FROM journal_entries"))[0].v);
    if (unbalanced !== 0) throw new Error("The journals no longer balance. Stopping.");
    out(`Removed the 30 Nov 2026 depreciation (Dr 3601 / Cr 5201 ${eur(47280.68)}).`);
    out(`5201 Accumulated depreciation: ${eur(-b5201)} -> ${eur(-a5201)} (credit);  3601 Depreciation, all years: ${eur(b3601)} -> ${eur(a3601)};  3601 in 2026: ${eur(y26)} -> 0.00`);
    out("2026 profit rises by 47,280.68 until the full-year entry is booked on 31 Dec 2026.");
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', $1)", ["Teia Firme: removed the 30 Nov 2026 depreciation entry (47,280.68): depreciation is booked on 31 December only"]);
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
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-depreciation.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "depreciation-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
