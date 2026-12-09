// Teia Firme: bank items found when the Santander TOTA checking statement was reconciled to the books (9 Dec 2026).
// Runs on a COPY of the company that already has the review fixes (scripts\teia-review-fixes.mjs).
//
//   node scripts\teia-bank-items.mjs --data-dir <folder>                         (dry run: writes nothing)
//   node scripts\teia-bank-items.mjs --data-dir <folder> --apply                 (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)
//
// Only items the owner has explained are booked here; everything else is listed in the report, not guessed:
//  1. 23 Nov 2026: Vitor Manuel Sancho Coelho, 2,460.00 paid for FA0101 (1,414.50) and FA0102 (947.75) = 2,362.25. FA0102 carries a
//     withholding line of 97.75, so the payment was the gross amount: 97.75 was paid that should have been kept back. The two invoices
//     are shown as paid and the 97.75 goes to 4301 (owed back by Vitor, to refund or to offset against his next invoice).
//  2. 16 Nov 2026: advance of 600.00 to Elisa Maria Matias Correia, booked the way her earlier advances are (an employee payment
//     "PAG SAL <month>" on 3102 with the employee named).
//  3. 9 Nov 2026: "Vale Nov Louidson" 150.00 = an advance to the employee Luídson Trindade Ataíde (office), booked like Elisa's.
// Not booked yet (owner is researching or has not answered): Ifthenpay 580.64, TRF COBR DUC 151.57, the card payment 507.53 and small card items.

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
    const TOTA = 2; // bank_accounts.id of Santander Totta checking (ledger 4103)
    const bal = async () => Number((await one("SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat),0),2) AS b FROM bank_transactions WHERE bank_account_id = $1", [TOTA])).b);

    if (await one("SELECT 1 AS x FROM bank_transactions WHERE description LIKE 'Vitor Manuel Sancho Coelho PAG FA0101+FA0102%'")) throw new Error("These bank items are already in this company. Stopping.");
    const before = await bal();
    out(`Santander Totta checking (4103) before: ${eur(before)}`);

    // 1. Vitor Manuel Sancho Coelho
    const sup = await one("SELECT id FROM suppliers WHERE name = 'Vitor Manuel Sancho Coelho'");
    if (!sup) throw new Error("Supplier Vitor Manuel Sancho Coelho not found.");
    const inv = await Q("SELECT pi.id, pi.invoice_number, (SELECT ROUND(SUM(amount_inc_vat),2) FROM purchase_invoice_lines l WHERE l.purchase_invoice_id = pi.id) AS total, (SELECT COALESCE(SUM(out_amount + out_vat),0) FROM bank_transactions b WHERE b.purchase_invoice_id = pi.id) AS paid FROM purchase_invoices pi WHERE pi.supplier_id = $1 AND pi.invoice_number IN ('FA0101','FA0102') ORDER BY pi.invoice_number", [sup.id]);
    if (inv.length !== 2) throw new Error("FA0101 / FA0102 of Vitor not found.");
    for (const i of inv) if (Number(i.paid) !== 0) throw new Error(`${i.invoice_number} already has a payment.`);
    const due = r2(inv.reduce((s, i) => s + Number(i.total), 0));
    const paid = 2460.0;
    const over = r2(paid - due);
    out(`\n1. Vitor Manuel Sancho Coelho: paid ${eur(paid)} on 23 Nov 2026; FA0101 ${eur(inv[0].total)} + FA0102 ${eur(inv[1].total)} = ${eur(due)}; overpaid ${eur(over)}`);
    if (over !== 97.75) throw new Error(`Expected an overpayment of 97.75, got ${over}.`);
    const split = crypto.randomUUID();
    const ins = "INSERT INTO bank_transactions (bank_account_id, payment_date, description, purchase_invoice_id, account_no, in_amount, in_vat, out_amount, out_vat, split_id) VALUES ($1,$2,$3,$4,$5,0,0,$6,0,$7)";
    for (const i of inv) await Q(ins, [TOTA, "2026-11-23", `Vitor Manuel Sancho Coelho PAG FA0101+FA0102 — ${i.invoice_number}`, i.id, null, Number(i.total), split]);
    await Q(ins, [TOTA, "2026-11-23", "Vitor Manuel Sancho Coelho PAG FA0101+FA0102 — overpaid 97.75 (retention not withheld): recover or offset", null, 4301, over, split]);
    out("   FA0101 and FA0102 are now paid; 97.75 sits on 4301 (Advances, deposits and other debtors).");

    // 2. Advance to Elisa
    const el = await one("SELECT id, name FROM employees WHERE name = 'Elisa Maria Matias Correia'");
    if (!el) throw new Error("Employee Elisa Maria Matias Correia not found.");
    const tpl = await one("SELECT account_no FROM bank_transactions WHERE employee_id = $1 AND description LIKE '%PAG SAL%' ORDER BY payment_date DESC LIMIT 1", [el.id]);
    await Q("INSERT INTO bank_transactions (bank_account_id, payment_date, description, account_no, employee_id, in_amount, in_vat, out_amount, out_vat) VALUES ($1,$2,$3,$4,$5,0,0,$6,0)", [TOTA, "2026-11-16", "Elisa Maria Matias Correia PAG SAL 11.2026 — advance (Adiantamento Nov26)", tpl.account_no, el.id, 600]);
    out(`\n2. Elisa Maria Matias Correia: advance 600.00 on 16 Nov 2026 booked as an employee payment on ${tpl.account_no}.`);

    // 3. Advance to Luídson (the statement says "Vale Nov Louidson")
    const lu = await one("SELECT id, name, cost_type FROM employees WHERE name = 'Luídson Trindade Ataíde'");
    if (!lu) throw new Error("Employee Luídson Trindade Ataíde not found (add him under Employees first).");
    const tpl2 = await one("SELECT t.account_no FROM bank_transactions t JOIN employees e ON e.id = t.employee_id WHERE e.cost_type = $1 AND t.description LIKE '%PAG SAL%' ORDER BY t.payment_date DESC LIMIT 1", [lu.cost_type]);
    if (!tpl2) throw new Error("No earlier payment of an employee with the same cost type to copy the cost account from.");
    await Q("INSERT INTO bank_transactions (bank_account_id, payment_date, description, account_no, employee_id, in_amount, in_vat, out_amount, out_vat) VALUES ($1,$2,$3,$4,$5,0,0,$6,0)", [TOTA, "2026-11-09", "Luídson Trindade Ataíde PAG SAL 11.2026 — advance (Vale Nov Louidson)", tpl2.account_no, lu.id, 150]);
    out(`
3. ${lu.name}: advance 150.00 on 9 Nov 2026 booked as an employee payment on ${tpl2.account_no}.`);

    const after = await bal();
    out(`\nSantander Totta checking (4103) after: ${eur(after)} (change ${eur(after - before)}, should be -3,210.00)`);
    if (r2(after - before) !== -3210) throw new Error("Unexpected change in the bank balance.");
    out("Statement on 24 Nov 117,536.19, so the books are now " + eur(117536.19 - after) + " below the statement (was 8,922.64).");
    out("\nStill to settle for 4103: Ifthenpay 580.64 (owner researching), TRF COBR DUC 151.57, card payment 507.53, small card items about 456, the difference of 428.66 that already exists on 9-10 Sep (needs the August statement). The Denilson 400.00 is only a date difference: booked 2 Sep with its refund, received by the bank 10 Sep.");
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', 'Teia Firme: bank items from the Santander statement (Vitor Coelho payment, advances to Elisa and Luídson)')");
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
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-bank-items.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "bank-items-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
