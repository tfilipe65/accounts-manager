// Teia Firme: move the input VAT that each monthly VAT return did NOT deduct from 4302 (VAT recoverable) to 3704 (Other expenses and losses).
// Runs after teia-vat-three-accounts.mjs. For every closing journal "VAT return <period>" it works out
//     not deducted = all input VAT of the period(s) on the documents - input VAT deducted by the return (the 4302 credit of that journal)
// and posts, dated the same day as that closing journal (the last day of the return's last month):
//     Dr 3704 / Cr 4302   (or the reverse when the return deducted MORE than the documents show)
// so 4302 keeps only the input VAT of periods not filed yet, and the cost lands in the month of the return.
// Periods that are not filed yet are not touched.
//
//   node scripts\teia-vat-nondeductible-to-costs.mjs --data-dir <folder>            (dry run)
//   node scripts\teia-vat-nondeductible-to-costs.mjs --data-dir <folder> --apply
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)

import fs from "fs";
import path from "path";
import crypto from "crypto";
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

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const one = async (sql, p = []) => (await Q(sql, p))[0];

    if (Number((await one("SELECT COUNT(*) AS n FROM journal_entries WHERE account_no = 3704 AND description LIKE 'VAT not deducted%'")).n) > 0) throw new Error("The non-deductible VAT entries already exist. Stopping.");
    const closings = await Q(`SELECT entry_id, date::text AS d, MAX(description) AS descr,
        COALESCE(SUM(CASE WHEN account_no = 4302 THEN credit - debit END), 0) AS ded FROM journal_entries
      WHERE description LIKE 'VAT return %' AND account_no IN (6201, 4302, 6202) GROUP BY entry_id, date ORDER BY date`);
    if (closings.length !== 40) throw new Error(`Expected 40 VAT closing journals, found ${closings.length}. Run teia-vat-three-accounts.mjs first. Stopping.`);

    const inM = new Map();
    for (const r of await Q(`SELECT yr, mo, SUM(vat) AS vat FROM (
        SELECT EXTRACT(YEAR FROM pi.date)::int AS yr, EXTRACT(MONTH FROM pi.date)::int AS mo, pil.amount_inc_vat - pil.amount_inc_vat / (1 + pil.vat_perc) AS vat
          FROM purchase_invoice_lines pil JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
        UNION ALL SELECT EXTRACT(YEAR FROM payment_date)::int, EXTRACT(MONTH FROM payment_date)::int, out_vat FROM bank_transactions WHERE account_no IS NOT NULL AND out_vat <> 0) x GROUP BY 1, 2`))
      inM.set(r.yr * 100 + r.mo, Number(r.vat));

    const bal = async (no) => Number((await one(`SELECT ROUND(COALESCE(SUM(debit - credit),0),2) AS v FROM journal_entries WHERE account_no = $1`, [no])).v);
    const bef3704 = await bal(3704), bef4302 = await bal(4302);
    const costBefore = await Q(`SELECT EXTRACT(YEAR FROM date)::int AS y, ROUND(SUM(debit - credit),2) AS v FROM journal_entries WHERE account_no = 3704 GROUP BY 1`);
    if (costBefore.length) throw new Error("There are already journals on 3704. Stopping.");

    out("month of the return      all input VAT   deducted   not deducted -> 3704");
    let total = 0; const byYear = {}; const periodsDone = new Set(); let cumInput = 0, cumDed = 0;
    for (const c of closings) {
      const m = c.descr.match(/^VAT return (\d\d)\.(\d{4})(?:\.\.(\d\d)\.(\d{4}))?:/);
      if (!m) throw new Error(`Cannot read the period of "${c.descr}". Stopping.`);
      const a = Number(m[2]) * 100 + Number(m[1]), b = m[4] ? Number(m[4]) * 100 + Number(m[3]) : a;
      let input = 0;
      for (let y = Math.floor(a / 100); y <= Math.floor(b / 100); y++) for (let mo = 1; mo <= 12; mo++) { const k = y * 100 + mo; if (k >= a && k <= b) { input += inM.get(k) || 0; periodsDone.add(k); } }
      const ded = r2(Number(c.ded));
      cumInput += input; cumDed = r2(cumDed + ded);
      const nd = r2(r2(cumInput - cumDed) - total); // rounded on the running total so the cents add up exactly
      total = r2(total + nd); const y = c.d.slice(0, 4); byYear[y] = r2((byYear[y] || 0) + nd);
      out(`${c.d}  ${(m[4] ? `${m[1]}.${m[2]}..${m[3]}.${m[4]}` : `${m[1]}.${m[2]}`).padEnd(16)} ${eur(input).padStart(12)} ${eur(ded).padStart(11)} ${eur(nd).padStart(14)}`);
      if (nd === 0) continue;
      const id = crypto.randomUUID();
      const desc = `VAT not deducted - return ${m[4] ? `${m[1]}.${m[2]}..${m[3]}.${m[4]}` : `${m[1]}.${m[2]}`}: input VAT moved from recoverable to costs`;
      await Q("INSERT INTO journal_entries (date, account_no, description, vat_perc, debit, credit, entry_id) VALUES ($1,3704,$2,NULL,$3,$4,$5)", [c.d, desc, nd > 0 ? nd : 0, nd < 0 ? -nd : 0, id]);
      await Q("INSERT INTO journal_entries (date, account_no, description, vat_perc, debit, credit, entry_id) VALUES ($1,4302,$2,NULL,$3,$4,$5)", [c.d, desc, nd < 0 ? -nd : 0, nd > 0 ? nd : 0, id]);
    }

    const aft3704 = await bal(3704), aft4302 = await bal(4302);
    const docIn = r2([...inM.entries()].filter(([k]) => k >= 202301).reduce((s, [, v]) => s + v, 0));
    const openIn = r2([...inM.entries()].filter(([k]) => !periodsDone.has(k) && k >= 202301).reduce((s, [, v]) => s + v, 0));
    out(`\nTotal moved to 3704: ${eur(total)}   by year of the return: ${Object.entries(byYear).map(([y, v]) => `${y} ${eur(v)}`).join("; ")}`);
    out(`3704 journals: ${eur(bef3704)} -> ${eur(aft3704)};  4302 journals: ${eur(bef4302)} -> ${eur(aft4302)}`);
    const left4302 = r2(docIn + aft4302); // debit balance: input VAT of the documents less what the journals took away
    out(`Input VAT left on 4302: ${eur(left4302)} (expected: periods not filed yet ${eur(openIn)})`);
    if (r2(aft3704 - bef3704) !== total || r2(bef4302 - aft4302) !== total) throw new Error("The two sides do not agree. Stopping.");
    if (Math.abs(left4302 - openIn) > 0.02) // cents: VAT is summed per line, rounded per month throw new Error("4302 does not equal the unfiled input VAT after the move. Stopping.");
    out("Profit moves down by the amount above (a credit month raises it); the three VAT accounts and the bank are otherwise unchanged.");
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', $1)", [`Teia Firme: input VAT not deducted by the VAT returns (${eur(total)}) moved from 4302 to 3704, one entry per return`]);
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
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-vat-not-deducted.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "vat-not-deducted-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
