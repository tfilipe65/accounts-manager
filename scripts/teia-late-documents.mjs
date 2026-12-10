// Teia Firme: bills and sales invoices that were entered in QuickBooks after the app's books were taken (10 Dec 2026).
// Runs on a COPY of the company (any backup taken after scripts\teia-project-links.mjs).
//
//   node scripts\teia-late-documents.mjs --data-dir <folder>                         (dry run: writes nothing)
//   node scripts\teia-late-documents.mjs --data-dir <folder> --apply                 (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)
//
// What it books (amounts, VAT, accounts and projects are those of the QuickBooks "Transaction List (all)"; the supplier and customer
// names are those QuickBooks shows on its A/P and A/R reports and on its invoice list):
//   5 bills   FA3016 (23 Nov), FA0865 (25 Nov), FA2691 (25 Nov), FA0332 (30 Nov), FA0047 (7 Dec)       11,937.99 inc VAT
//   7 invoices FCT0126 to FCT0132 (30 Nov), one line each, VAT 23% (FCT0132: 6%)                         177,595.21 inc VAT
// Not booked here: the bank receipts of FCT0126, FCT0128 and FCT0132 and any other bank item after 24 Nov (they are separate work).
// One app line per QuickBooks item line, the project is set on every line, nothing existing is changed. Stops if FCT0126 is already there.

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

// supplier, date, number, lines [net amount, VAT rate, ledger account, project, description], total = what QuickBooks owes on the bill
const BILLS = [
  { no: "FA3016", date: "2026-11-23", sup: "Francisco Contreiras Lda.", ap: 18.89, lines: [[15.36, 0.23, 2101, "Casa Margarida", "Obra: Casa Margarida"]] },
  { no: "FA0865", date: "2026-11-25", sup: "Eurotelas - Impermeabilização Lda.", ap: 2218.6, newSupplier: true, lines: [
    [612, 0, 2201, "Alto de São Domingos", "Obra: Alto de São Domingos"], [1398.6, 0, 2201, "Alto de São Domingos", "Obra: Alto de São Domingos"], [208, 0, 2201, "Alto de São Domingos", "Obra: Alto de São Domingos"]] },
  { no: "FA2691", date: "2026-11-25", sup: "Matemativerso Lda", ap: 439.23, lines: [
    [22.81, 0.23, 2101, "Alto de São Domingos", "Obra: Alto de São Domingos"], [187.32, 0.23, 2101, "Alto de São Domingos", "Obra: Alto de São Domingos"], [146.97, 0.23, 2101, "Alto de São Domingos", "Obra: Alto de São Domingos"]] },
  { no: "FA0332", date: "2026-11-30", sup: "Renteci", ap: 4429.27, lines: [[4429.27, 0, 2201, "1054 Vale do Lobo", "Obra: Lote 1054"]] },
  { no: "FA0047", date: "2026-12-07", sup: "Ronei Marcelino - Construções Unipessoal Lda.", ap: 4832, lines: [[4832, 0, 2201, "Casa Margarida", "Obra: Casa Margarida"]] },
];
// customer, date, number, net, VAT rate, project, total = what QuickBooks shows as the invoice amount
const INVOICES = [
  { no: "FCT0126", cust: "Kevin Douglas Beehn", net: 31519.34, vat: 0.23, proj: "Casa Citadel", total: 38768.79 },
  { no: "FCT0127", cust: "John Anderson", net: 17600, vat: 0.23, proj: "Pinhal Velho, Lote 49", total: 21648 },
  { no: "FCT0128", cust: "Maria Manuel Thomas", net: 47176.52, vat: 0.23, proj: "Casa Margarida", total: 58027.12 },
  { no: "FCT0129", cust: "Ronald Joseph Challinor", net: 5805.92, vat: 0.23, proj: "Lote 2017 - Vale do Lobo", total: 7141.28 },
  { no: "FCT0130", cust: "Ronald Joseph Challinor", net: 5805.92, vat: 0.23, proj: "Lote 2017 - Vale do Lobo", total: 7141.28 },
  { no: "FCT0131", cust: "Ronald Joseph Challinor", net: 5805.92, vat: 0.23, proj: "Lote 2017 - Vale do Lobo", total: 7141.28 },
  { no: "FCT0132", cust: "Alina Calin", net: 35591.94, vat: 0.06, proj: "Alto de São Domingos", total: 37727.46 },
].map((i) => ({ ...i, date: "2026-11-30" }));

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const one = async (sql, p = []) => (await Q(sql, p))[0];

    if (await one("SELECT 1 AS x FROM sales_invoices WHERE invoice_number = 'FCT0126'")) throw new Error("FCT0126 is already in this company. Stopping.");
    const projId = new Map((await Q("SELECT id, name FROM projects")).map((r) => [r.name, r.id]));
    const needProj = [...new Set([...BILLS.flatMap((b) => b.lines.map((l) => l[3])), ...INVOICES.map((i) => i.proj)])];
    for (const n of needProj) if (!projId.has(n)) throw new Error(`Project "${n}" is not in the app (run scripts\\teia-project-links.mjs first).`);

    const state = async () => ({
      ap: Number((await one(`SELECT ROUND(COALESCE((SELECT SUM(l.amount_inc_vat) FROM purchase_invoice_lines l),0) - COALESCE((SELECT SUM(s.amount) FROM purchase_invoice_settlements s),0),2) AS v`)).v),
      ar: Number((await one(`SELECT ROUND(COALESCE((SELECT SUM(l.quantity * l.price_ex_vat * (1 - l.discount_perc) * (1 + l.vat_perc)) FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.sales_invoice_id WHERE i.doc_type <> 'Proforma'),0) - COALESCE((SELECT SUM(s.amount) FROM sales_invoice_settlements s),0),2) AS v`)).v),
      rev2026: Number((await one(`SELECT ROUND(COALESCE(SUM(l.quantity * l.price_ex_vat * (1 - l.discount_perc)),0),2) AS v FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.sales_invoice_id WHERE i.doc_type <> 'Proforma' AND i.date >= '2026-01-01'`)).v),
      cost2026: Number((await one(`SELECT ROUND(COALESCE(SUM(l.amount_inc_vat / (1 + l.vat_perc)),0),2) AS v FROM purchase_invoice_lines l JOIN purchase_invoices i ON i.id = l.purchase_invoice_id WHERE i.date >= '2026-01-01'`)).v),
    });
    const before = await state();
    out(`Before: suppliers owed (documents less payments) ${eur(before.ap)}; clients owed ${eur(before.ar)}; 2026 sales ex VAT ${eur(before.rev2026)}; 2026 purchase lines ex VAT ${eur(before.cost2026)}`);

    out("\nBills");
    let billTotal = 0;
    for (const b of BILLS) {
      let sup = await one("SELECT id FROM suppliers WHERE name = $1", [b.sup]);
      if (!sup) {
        if (!b.newSupplier) throw new Error(`Supplier "${b.sup}" not found.`);
        sup = await one("INSERT INTO suppliers (name, country) VALUES ($1, 'Portugal') RETURNING id", [b.sup]);
        out(`  New supplier: ${b.sup}`);
      }
      // the importer keeps a repeated supplier + number as "<number>-2"
      let no = b.no;
      const taken = Number((await one("SELECT COUNT(*) AS n FROM purchase_invoices WHERE supplier_id = $1 AND (invoice_number = $2 OR invoice_number LIKE $3)", [sup.id, b.no, b.no + "-%"])).n);
      if (taken) no = `${b.no}-${taken + 1}`;
      const lines = b.lines.map(([net, vat, acct, proj, desc]) => ({ amount: r2(net * (1 + vat)), vat, acct, proj, desc }));
      const total = r2(lines.reduce((s, l) => s + l.amount, 0));
      if (total !== b.ap) throw new Error(`Bill ${b.no}: lines add up to ${eur(total)}, QuickBooks owes ${eur(b.ap)}.`);
      const inv = await one("INSERT INTO purchase_invoices (invoice_number, date, supplier_id, doc_type) VALUES ($1,$2,$3,'Invoice') RETURNING id", [no, b.date, sup.id]);
      let n = 0;
      for (const l of lines) await Q("INSERT INTO purchase_invoice_lines (purchase_invoice_id, line_no, description, account_no, project_id, vat_perc, amount_inc_vat) VALUES ($1,$2,$3,$4,$5,$6,$7)", [inv.id, ++n, l.desc, l.acct, projId.get(l.proj), l.vat, l.amount]);
      billTotal = r2(billTotal + total);
      out(`  ${b.date}  ${no.padEnd(9)} ${b.sup.slice(0, 44).padEnd(45)} ${String(lines.length).padStart(2)} line(s)  ${eur(total).padStart(11)}  ${[...new Set(lines.map((l) => l.proj))].join(", ")}${no !== b.no ? `  (number kept as ${no}: the supplier already has ${b.no})` : ""}`);
    }
    out(`  Bills total ${eur(billTotal)}`);

    out("\nSales invoices");
    let invTotal = 0, invNet = 0;
    for (const i of INVOICES) {
      const cust = await one("SELECT id FROM customers WHERE name = $1", [i.cust]);
      if (!cust) throw new Error(`Customer "${i.cust}" not found.`);
      const price = i.total / (1 + i.vat); // the importer's way: the ex-VAT price is worked back from the invoice total so the total is exact
      if (Math.abs(r2(price) - i.net) > 0.01) throw new Error(`Invoice ${i.no}: ${eur(i.net)} + VAT does not give ${eur(i.total)}.`);
      const inv = await one("INSERT INTO sales_invoices (invoice_number, date, doc_type, customer_id) VALUES ($1,$2,'Invoice',$3) RETURNING id", [i.no, i.date, cust.id]);
      await Q("INSERT INTO sales_invoice_lines (sales_invoice_id, line_no, subject, quantity, price_ex_vat, vat_perc, discount_perc, account_no, project_id) VALUES ($1,1,$2,1,$3,$4,0,1103,$5)", [inv.id, `Fatura de trabalhos de construção conforme auto do mês (${i.proj})`, price, i.vat, projId.get(i.proj)]);
      invTotal = r2(invTotal + i.total); invNet = r2(invNet + i.net);
      out(`  ${i.date}  ${i.no}  ${i.cust.padEnd(26)} ${i.proj.padEnd(26)} ${eur(i.net).padStart(11)} + VAT ${String(i.vat * 100).padStart(2)}% = ${eur(i.total).padStart(11)}`);
    }
    out(`  Invoices total ${eur(invTotal)} (ex VAT ${eur(invNet)})`);

    const after = await state();
    out(`\nAfter:  suppliers owed ${eur(after.ap)} (change ${eur(after.ap - before.ap)}, should be ${eur(billTotal)}); clients owed ${eur(after.ar)} (change ${eur(after.ar - before.ar)}, should be ${eur(invTotal)})`);
    out(`        2026 sales ex VAT ${eur(after.rev2026)} (change ${eur(after.rev2026 - before.rev2026)}); 2026 purchase lines ex VAT ${eur(after.cost2026)} (change ${eur(after.cost2026 - before.cost2026)})`);
    if (r2(after.ap - before.ap) !== billTotal || r2(after.ar - before.ar) !== invTotal) throw new Error("Unexpected change in what is owed.");
    out("\nNot booked here: the bank receipts of FCT0126 (38,768.79), FCT0128 (58,027.12) and FCT0132 (37,727.46) and the other bank items after 24 Nov: the invoices stay open in the app until those are entered.");
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.late-documents', $1)", [`Teia Firme: ${BILLS.length} bills and ${INVOICES.length} sales invoices entered in QuickBooks after the books were taken (FCT0126-FCT0132, FA3016, FA0865, FA2691, FA0332, FA0047)`]);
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
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-late-documents.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "late-documents-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
