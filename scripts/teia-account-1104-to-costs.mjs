// Teia Firme: account 1104 "Design and project management" is an INCOME account that has never had a sales invoice, yet it carries
// 291 lines of SUPPLIER bills (the QuickBooks import mapped QuickBooks account 4020, an income account, to it). Each line moves to the
// cost account the owner approved (docs/teia-1104-proposed-moves.md):
//   2201 Subcontractors      Woodgrain, Hamilton Lopes, Alumicom
//   2202 Specialist/design   Carla Sofia Cabrita Alves
//   2205 Other direct costs  Lavandaria da Baixa
//   2101 Materials           every other supplier (incl. Fernando Manuel Carneiro)
// and the one bank receipt of 26.88 (29 May 2023, "MATDIVER", materials refunded) moves to 2107 Purchase returns and discounts.
// THEN (owner's instruction, same run): every sales invoice whose number contains "ID" (Interior Design: FAID0006 ... NCAID0001) that is
// booked to 1103 "Construction Services" moves to 1104 "Interior Design", which is where its income belongs.
// The bills, their totals, their IVA and their payments do not change. Revenue and costs both rise by the net amount: profit is unchanged.
//
//   node teia-account-1104-to-costs.mjs --data-dir <folder>                 (dry run: writes nothing)
//   node teia-account-1104-to-costs.mjs --data-dir <folder> --apply         (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz) to restore in the app
// Runs on a COPY (<folder>\companies\teia-firme\db). Stops unless it finds exactly what is described above.

import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const APPLY = flag("--apply");
const COMPANY = opt("--company", "teia-firme");
const DATA_DIR = opt("--data-dir", null);
if (!DATA_DIR) throw new Error("--data-dir <folder holding companies/" + COMPANY + "/db> is required.");
const DB_DIR = path.join(DATA_DIR, "companies", COMPANY, "db");
if (!fs.existsSync(DB_DIR)) throw new Error(`No database for company "${COMPANY}" at ${DB_DIR}.`);

const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const eur = (x) => Number(x).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const report = [];
const out = (s = "") => { report.push(s); console.log(s); };

const TO = {
  "Woodgrain, Lda": 2201,
  "Hamilton Lopes Unip. Lda.": 2201,
  "Alumicom, Lda.": 2201,
  "Carla Sofia Cabrita Alves": 2202,
};
const TO_2205 = { "Lavandaria da Baixa": 2205 };
const DEFAULT_TO = 2101;
const BANK_RECEIPT = { date: "2023-05-29", in_amount: 26.88, to: 2107 };
// Whatever is still on 1104 is moved (people may already have moved some lines by hand: 9 of the 291 were). It stops if 1104 holds
// anything but supplier-bill lines and the one 26.88 receipt.
const KNOWN_SUPPLIERS = 47;

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const one = async (sql, p = []) => (await Q(sql, p))[0];

    const acc = await one("SELECT a.account_no, sg.role AS sg_role FROM accounts a JOIN account_subgroups sg ON sg.subgroup_no = a.subgroup_no WHERE a.account_no = 1104");
    if (!acc || acc.sg_role !== "revenue") throw new Error("1104 is not an income account here. Stopping.");
    for (const n of [2101, 2201, 2202, 2205, 2107]) {
      const a = await one("SELECT a.account_no, sg.role FROM accounts a JOIN account_subgroups sg ON sg.subgroup_no = a.subgroup_no WHERE a.account_no = $1", [n]);
      if (!a || !String(a.role).startsWith("cost_")) throw new Error(`Account ${n} is missing or is not a direct cost account. Stopping.`);
    }

    const lines = await Q(
      `SELECT l.id AS line_id, l.purchase_invoice_id, s.name AS supplier, l.amount_inc_vat, l.vat_perc
         FROM purchase_invoice_lines l JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id JOIN suppliers s ON s.id = pi.supplier_id
        WHERE l.account_no = 1104 ORDER BY l.id`
    );
    const net = r2(lines.reduce((s, l) => s + Number(l.amount_inc_vat) / (1 + Number(l.vat_perc)), 0));
    const suppliers = new Set(lines.map((l) => l.supplier));
    if (lines.length === 0) throw new Error("Nothing is left on 1104. Stopping.");
    if ((await one("SELECT COUNT(*)::int AS n FROM sales_invoice_lines WHERE account_no = 1104")).n !== 0) throw new Error("1104 has sales lines. Stopping.");
    if ((await one("SELECT COUNT(*)::int AS n FROM journal_entries WHERE account_no = 1104")).n !== 0) throw new Error("1104 has journal lines. Stopping.");
    if ((await one("SELECT COUNT(*)::int AS n FROM opening_balances WHERE account_no = 1104")).n !== 0) throw new Error("1104 has an opening balance. Stopping.");

    const bank = await Q("SELECT id, payment_date::text AS d, in_amount, out_amount, in_vat, out_vat, purchase_invoice_id, sales_invoice_id, transfer_id FROM bank_transactions WHERE account_no = 1104");
    if (bank.length !== 1 || bank[0].d !== BANK_RECEIPT.date || r2(Number(bank[0].in_amount)) !== BANK_RECEIPT.in_amount || Number(bank[0].out_amount) !== 0)
      throw new Error("The bank entries on 1104 are not the single receipt of 26.88 on 2023-05-29. Stopping.");

    const allLines = async () => r2(Number((await one("SELECT COALESCE(SUM(amount_inc_vat),0) AS v FROM purchase_invoice_lines")).v));
    const costNet = async () => r2(Number((await one("SELECT COALESCE(SUM(amount_inc_vat / (1 + vat_perc)),0) AS v FROM purchase_invoice_lines")).v));
    const onAcc = async (no) => r2(Number((await one("SELECT COALESCE(SUM(amount_inc_vat / (1 + vat_perc)),0) AS v FROM purchase_invoice_lines WHERE account_no = $1", [no])).v));
    const before = { gross: await allLines(), net: await costNet(), a1104: await onAcc(1104) };
    out(`Before: ${lines.length} supplier-bill lines (${suppliers.size} suppliers; ${KNOWN_SUPPLIERS} were there when this was checked) on 1104, ${eur(before.a1104)} net of IVA; all bills together ${eur(before.gross)} gross.`);

    const target = (supplier) => TO[supplier] ?? TO_2205[supplier] ?? DEFAULT_TO;
    const moved = {};
    for (const l of lines) {
      const to = target(l.supplier);
      await Q("UPDATE purchase_invoice_lines SET account_no = $2 WHERE id = $1", [l.line_id, to]);
      moved[to] = (moved[to] ?? 0) + Number(l.amount_inc_vat) / (1 + Number(l.vat_perc));
    }
    await Q("UPDATE bank_transactions SET account_no = $2 WHERE id = $1", [bank[0].id, BANK_RECEIPT.to]);

    const after = { gross: await allLines(), net: await costNet(), a1104: await onAcc(1104) };
    for (const [no, v] of Object.entries(moved)) out(`  moved to ${no}: ${eur(r2(v))} net`);
    out(`  bank receipt of ${eur(BANK_RECEIPT.in_amount)} (${BANK_RECEIPT.date}) moved to ${BANK_RECEIPT.to}`);
    if (after.gross !== before.gross || after.net !== before.net) throw new Error("The total of the bills changed. Stopping.");
    if (after.a1104 !== 0) throw new Error("1104 still carries supplier-bill lines. Stopping.");
    if ((await one("SELECT COUNT(*)::int AS n FROM bank_transactions WHERE account_no = 1104")).n !== 0) throw new Error("1104 still has a bank entry. Stopping.");
    if (Math.abs(Object.values(moved).reduce((s, v) => s + v, 0) - net) > 0.005) throw new Error("The amounts moved do not add up to the amount found. Stopping.");
    out(`\nAfter: nothing left on 1104; every bill total is unchanged (${eur(after.gross)} gross, ${eur(after.net)} net).`);
    out(`Revenue and costs both rise by ${eur(net)}. The 26.88 receipt moves from income to purchase returns (income and costs both fall by 26.88). Profit is unchanged.`);

    // ---- then: sales invoices with ID in the number, from 1103 to 1104 ----
    const SALES_FROM = 1103, SALES_TO = 1104;
    const sales = await Q(
      `SELECT l.id AS line_id, si.id AS inv_id, si.invoice_number, si.doc_type, l.quantity, l.price_ex_vat, l.discount_perc, l.vat_perc
         FROM sales_invoice_lines l JOIN sales_invoices si ON si.id = l.sales_invoice_id
        WHERE l.account_no = $1 AND si.invoice_number LIKE '%ID%' ORDER BY si.date, l.id`,
      [SALES_FROM]
    );
    if (sales.length === 0) throw new Error("No sales lines on 1103 with ID in the invoice number. Stopping.");
    const salesInv = [...new Set(sales.map((x) => x.inv_id))];
    const elsewhere = await one(`SELECT COUNT(*)::int AS n FROM sales_invoice_lines WHERE sales_invoice_id = ANY($1::int[]) AND account_no <> $2`, [salesInv, SALES_FROM]);
    if (elsewhere.n !== 0) throw new Error("A sales invoice with ID in its number also has lines on another account. Stopping.");
    const salesTotals = async () => ({
      gross: r2(Number((await one("SELECT COALESCE(SUM(quantity * price_ex_vat * (1 - discount_perc) * (1 + vat_perc)),0) AS v FROM sales_invoice_lines")).v)),
      net: r2(Number((await one("SELECT COALESCE(SUM(quantity * price_ex_vat * (1 - discount_perc)),0) AS v FROM sales_invoice_lines")).v)),
    });
    const salesBefore = await salesTotals();
    const salesNet = r2(sales.reduce((t, x) => t + Number(x.quantity) * Number(x.price_ex_vat) * (1 - Number(x.discount_perc)), 0));
    out(`\nSales: ${sales.length} lines on ${salesInv.length} invoices with ID in the number are on 1103, ${eur(salesNet)} net:`);
    for (const num of [...new Set(sales.map((x) => x.invoice_number))]) out(`  ${num}`);
    await Q("UPDATE sales_invoice_lines SET account_no = $2 WHERE id = ANY($1::int[])", [sales.map((x) => x.line_id), SALES_TO]);
    const salesAfter = await salesTotals();
    if (salesAfter.gross !== salesBefore.gross || salesAfter.net !== salesBefore.net) throw new Error("The total of the sales invoices changed. Stopping.");
    const left = await one("SELECT COUNT(*)::int AS n FROM sales_invoice_lines l JOIN sales_invoices si ON si.id = l.sales_invoice_id WHERE l.account_no = $1 AND si.invoice_number LIKE '%ID%'", [SALES_FROM]);
    if (left.n !== 0) throw new Error("Sales lines with ID are still on 1103. Stopping.");
    out(`Sales after: moved ${eur(salesNet)} net from 1103 to 1104; every sales invoice total is unchanged (${eur(salesAfter.gross)} gross, ${eur(salesAfter.net)} net). Profit is unchanged.`);

    await Q(
      "INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', $1)",
      [`Teia Firme: ${lines.length} supplier-bill lines (${eur(net)} net) moved from income account 1104 to cost accounts 2101/2201/2202/2205, and the 26.88 receipt of 2023-05-29 to 2107. Bill totals unchanged. Then ${sales.length} sales lines of ${salesInv.length} invoices with ID in the number (${eur(salesNet)} net) moved from 1103 to 1104.`]
    );
    if (!APPLY) throw new DryRun();
  });
} catch (e) {
  if (!(e instanceof DryRun)) { console.error("\nSTOPPED: " + String(e.message).slice(0, 300)); await db.close(); process.exit(1); }
  console.log("\nDry run: nothing written. Add --apply to write.");
}

const outDir = opt("--make-backup", null);
if (APPLY && outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const p = (v) => String(v).padStart(2, "0");
  const t = new Date();
  // letters and dashes only after the time: the app's backup list hides other names
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-account-fix.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "account-1104-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
