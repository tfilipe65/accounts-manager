// Moves people who were recorded as SUPPLIERS (their salary came in as purchase invoices) over to the Employees list:
//   * each salary invoice is deleted and its payments become employee payments (a bank entry on the invoice's cost account
//     with the employee named, which is how Employees > Pay works in the app),
//   * then the supplier is deleted. Nothing else is touched.
// The employee must already exist (same name). Only fully paid, single-account, no-VAT invoices are converted; anything else
// is listed and the script stops, so no cost is ever lost.
//
//   node scripts\move-suppliers-to-employees.mjs --data-dir <folder> --name "Full Name" [--name "Other Name" ...]          (dry run)
//   node scripts\move-suppliers-to-employees.mjs --data-dir <folder> --name "..." --apply [--make-backup <folder>]
//
// Work on a COPY of the company (a data folder holding companies\<slug>\db): the embedded database allows one process at a time.
// Options: --company <slug> (default casas-algarve).
//
// What changes in the books: the bank and the cost TOTAL stay exactly the same. A salary invoice dated 31 Dec and paid on
// 10 Jan moves its cost from the invoice date to the payment date (employee payments are counted when paid). The report
// lists the cost per year before and after, so any shift across a year end is visible.

import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const all = (n) => args.flatMap((a, i) => (a === n ? [args[i + 1]] : []));
const APPLY = flag("--apply");
const COMPANY = opt("--company", "casas-algarve");
const DATA_DIR = opt("--data-dir", null);
const NAMES = all("--name");
if (!DATA_DIR || NAMES.length === 0) throw new Error('Usage: node scripts/move-suppliers-to-employees.mjs --data-dir <folder> --name "Full Name" [--name ...] [--apply] [--make-backup <folder>]');
const DB_DIR = path.join(DATA_DIR, "companies", COMPANY, "db");
if (!fs.existsSync(DB_DIR)) throw new Error(`No database for company "${COMPANY}" at ${DB_DIR}.`);

const key = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const c2 = (x) => Math.round(Number(x) * 100) / 100;
const eur = (x) => Number(x).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;
const q = async (sql, p = []) => (await db.query(sql, p)).rows;

const problems = [];
const plan = [];
for (const name of NAMES) {
  const sup = (await q("SELECT id, name FROM suppliers")).find((s) => key(s.name) === key(name));
  const emp = (await q("SELECT id, name FROM employees")).find((e) => key(e.name) === key(name));
  if (!sup) { problems.push(`${name}: no supplier with this name (already moved?)`); continue; }
  if (!emp) { problems.push(`${name}: no employee with this name. Add the employee first.`); continue; }
  const invoices = await q(
    `SELECT pi.id, pi.invoice_number, pi.date::text AS date,
            (SELECT COUNT(*) FROM purchase_invoice_lines WHERE purchase_invoice_id = pi.id) AS nlines,
            (SELECT COUNT(DISTINCT account_no) FROM purchase_invoice_lines WHERE purchase_invoice_id = pi.id) AS naccts,
            (SELECT MIN(account_no) FROM purchase_invoice_lines WHERE purchase_invoice_id = pi.id) AS account_no,
            (SELECT COALESCE(SUM(amount_inc_vat), 0) FROM purchase_invoice_lines WHERE purchase_invoice_id = pi.id) AS gross,
            (SELECT COALESCE(SUM(amount_inc_vat / (1 + vat_perc)), 0) FROM purchase_invoice_lines WHERE purchase_invoice_id = pi.id) AS net,
            (SELECT COALESCE(MAX(vat_perc), 0) FROM purchase_invoice_lines WHERE purchase_invoice_id = pi.id) AS vat,
            (SELECT COALESCE(SUM(out_amount + out_vat - in_amount - in_vat), 0) FROM bank_transactions WHERE purchase_invoice_id = pi.id) AS paid,
            (SELECT COUNT(*) FROM bank_transactions WHERE purchase_invoice_id = pi.id AND split_id IS NOT NULL) AS in_split,
            (SELECT COUNT(*) FROM bank_transactions WHERE purchase_invoice_id = pi.id AND reconciled) AS reconciled
     FROM purchase_invoices pi WHERE pi.supplier_id = $1 ORDER BY pi.date, pi.id`,
    [sup.id]
  );
  for (const i of invoices) {
    const ref = `${name}: invoice ${i.invoice_number} (${i.date})`;
    if (Number(i.naccts) !== 1) problems.push(`${ref} has lines on ${i.naccts} different accounts`);
    if (Number(i.vat) !== 0) problems.push(`${ref} carries VAT, so it is not a plain salary`);
    if (Math.abs(c2(i.gross) - c2(i.paid)) > 0.005) problems.push(`${ref}: invoice ${eur(i.gross)}, paid ${eur(i.paid)} (not fully paid or over-paid)`);
    if (Number(i.in_split) > 0) problems.push(`${ref} is part of a split bank entry`);
  }
  plan.push({ name, sup, emp, invoices });
}

// the same facts before: totals the move must not change
const before = {
  bank: await q("SELECT bank_account_id, SUM(in_amount + in_vat - out_amount - out_vat) AS bal FROM bank_transactions GROUP BY bank_account_id ORDER BY bank_account_id"),
  bankCount: Number((await q("SELECT COUNT(*) AS c FROM bank_transactions"))[0].c),
};
const costByYear = {};
const addCost = (y, v) => (costByYear[y] ||= { before: 0, after: 0 }, (costByYear[y].before += v));
for (const p of plan) for (const i of p.invoices) addCost(i.date.slice(0, 4), Number(i.net));
for (const p of plan) {
  const pay = await q("SELECT bt.payment_date::text AS d, (bt.out_amount - bt.in_amount) AS v FROM bank_transactions bt JOIN purchase_invoices pi ON pi.id = bt.purchase_invoice_id WHERE pi.supplier_id = $1", [p.sup.id]);
  for (const r of pay) { const y = r.d.slice(0, 4); (costByYear[y] ||= { before: 0, after: 0 }).after += Number(r.v); }
}

console.log(`Company: ${COMPANY}`);
for (const p of plan) {
  const payments = p.invoices.reduce((s, i) => s + Number(i.paid), 0);
  console.log(`  ${p.name}: ${p.invoices.length} salary invoices, paid ${eur(payments)}, employee #${p.emp.id}, supplier #${p.sup.id}`);
}
console.log("\nCost of these salaries per year (counted by invoice date now, by payment date after the move):");
for (const y of Object.keys(costByYear).sort()) console.log(`  ${y}  now ${eur(c2(costByYear[y].before)).padStart(12)}   after ${eur(c2(costByYear[y].after)).padStart(12)}   ${Math.abs(costByYear[y].before - costByYear[y].after) > 0.005 ? "(shifts across the year end)" : ""}`);
if (problems.length) {
  console.log(`\n${problems.length} problem(s), nothing will be changed:`);
  problems.forEach((m) => console.log("  - " + m));
  await db.close();
  process.exit(1);
}
if (!APPLY) {
  console.log("\nDry run: nothing written. Add --apply to move them.");
  await db.close();
  process.exit(0);
}

await db.transaction(async (tx) => {
  const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
  for (const p of plan) {
    for (const i of p.invoices) {
      await Q("UPDATE bank_transactions SET purchase_invoice_id = NULL, account_no = $2, employee_id = $3 WHERE purchase_invoice_id = $1", [i.id, i.account_no, p.emp.id]);
      await Q("DELETE FROM purchase_invoice_lines WHERE purchase_invoice_id = $1", [i.id]);
      await Q("DELETE FROM purchase_invoices WHERE id = $1", [i.id]);
    }
    const left = Number((await Q("SELECT COUNT(*) AS c FROM purchase_invoices WHERE supplier_id = $1", [p.sup.id]))[0].c);
    if (left > 0) throw new Error(`${p.name} still has ${left} invoices`);
    await Q("DELETE FROM suppliers WHERE id = $1", [p.sup.id]);
  }
});

// check
const after = {
  bank: await q("SELECT bank_account_id, SUM(in_amount + in_vat - out_amount - out_vat) AS bal FROM bank_transactions GROUP BY bank_account_id ORDER BY bank_account_id"),
  bankCount: Number((await q("SELECT COUNT(*) AS c FROM bank_transactions"))[0].c),
};
let bad = 0;
if (JSON.stringify(before.bank) !== JSON.stringify(after.bank) || before.bankCount !== after.bankCount) { bad++; console.log("MISMATCH: the bank changed"); }
for (const p of plan) {
  const n = (await q("SELECT COUNT(*) AS c FROM suppliers WHERE id = $1", [p.sup.id]))[0].c;
  const e = (await q("SELECT COUNT(*) AS c, COALESCE(SUM(out_amount - in_amount), 0) AS paid FROM bank_transactions WHERE employee_id = $1", [p.emp.id]))[0];
  const expect = p.invoices.reduce((s, i) => s + Number(i.paid), 0);
  const ok = Number(n) === 0 && Math.abs(Number(e.paid) - expect) < 0.005;
  if (!ok) bad++;
  console.log(`  ${p.name}: supplier gone ${Number(n) === 0 ? "yes" : "NO"}, employee payments ${e.c} totalling ${eur(Number(e.paid))} (expected ${eur(expect)}) ${ok ? "ok" : "<-- MISMATCH"}`);
}
console.log(`\nBank balances and entry count unchanged: ${bad === 0 ? "yes" : "NO"}.`);
if (bad) process.exitCode = 1;

const outDir = opt("--make-backup", null);
if (outDir && !bad) {
  fs.mkdirSync(outDir, { recursive: true });
  const p2 = (v) => String(v).padStart(2, "0");
  const t = new Date();
  const file = `${COMPANY}_${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}_${p2(t.getHours())}${p2(t.getMinutes())}-staff-moved.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
