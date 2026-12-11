// Teia Firme: the TOTA payment of 1,500.00 to Universtandard Unip. Lda on 1 Oct 2025 ("Transferencia Universtandard") was entered
// against 5201 Accumulated depreciation (in QuickBooks, as a bank Transfer into the depreciation account). Universtandard is a Teia
// supplier (ironwork and machine hire, Feb 2023) and there is no bill for this payment: it is a payment on account.
// Move it to 4301 Advances, deposits and other debtors until the invoice arrives (or someone says what it was for).
// 5201 then holds only the depreciation entries. No profit or VAT effect; the bank balance does not change.
//
//   node scripts\teia-universtandard-payment-on-account.mjs --data-dir <folder>            (dry run)
//   node scripts\teia-universtandard-payment-on-account.mjs --data-dir <folder> --apply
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
const ID = 24844;

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const t = (await Q("SELECT id, bank_account_id, payment_date::text AS d, account_no, in_amount, in_vat, out_amount, out_vat, description, transfer_id, split_id, sales_invoice_id, purchase_invoice_id FROM bank_transactions WHERE id = $1", [ID]))[0];
    if (!t || t.bank_account_id !== 2 || t.d !== "2025-10-01" || t.account_no !== 5201 || Number(t.out_amount) !== 1500 || Number(t.in_amount) !== 0 || Number(t.out_vat) !== 0 || Number(t.in_vat) !== 0 || t.description !== "Transferencia Universtandard" || t.transfer_id || t.split_id || t.sales_invoice_id || t.purchase_invoice_id)
      throw new Error("Bank line 24844 is not the 1,500.00 TOTA payment 'Transferencia Universtandard' of 1 Oct 2025 on 5201. Stopping.");
    if (!(await Q("SELECT 1 FROM accounts WHERE account_no = 4301")).length) throw new Error("Account 4301 does not exist. Stopping.");
    const direct = async (no) => Number((await Q("SELECT ROUND(COALESCE(SUM(out_amount + out_vat - in_amount - in_vat), 0), 2) AS v FROM bank_transactions WHERE account_no = $1", [no]))[0].v);
    const tota = async () => Number((await Q("SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat), 0), 2) AS v FROM bank_transactions WHERE bank_account_id = 2"))[0].v);
    const b = { a5201: await direct(5201), a4301: await direct(4301), tota: await tota() };
    await Q("UPDATE bank_transactions SET account_no = 4301 WHERE id = $1", [ID]);
    const a = { a5201: await direct(5201), a4301: await direct(4301), tota: await tota() };
    if (a.a5201 !== b.a5201 - 1500 || a.a4301 !== b.a4301 + 1500 || a.tota !== b.tota) throw new Error("The balances did not move as expected. Stopping.");
    out(`Moved bank line ${ID} (TOTA, 1 Oct 2025, 1,500.00 to Universtandard) from 5201 to 4301.`);
    out(`Bank entries on 5201 (debit): ${eur(b.a5201)} -> ${eur(a.a5201)};  on 4301 (debit): ${eur(b.a4301)} -> ${eur(a.a4301)};  TOTA balance unchanged at ${eur(a.tota)}.`);
    out("5201 now holds only the depreciation entries. No profit or VAT effect.");
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', $1)", ["Teia Firme: TOTA payment of 1,500.00 to Universtandard (1 Oct 2025) moved from 5201 Accumulated depreciation to 4301 as a payment on account"]);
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
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-supplier-advance.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "supplier-advance-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
