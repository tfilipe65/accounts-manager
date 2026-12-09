// One-time import of the Casas Algarve Lda workbook ("Accounts Manager_Casas Algarve.xlsb", 2022 to 2026) into the
// Casas Algarve company (the property-management company's OWN books: management fees, costs, its one bank account
// and petty cash). The owners' money is a different company (Casas Algarve - Client Account) and is not touched.
//
//   powershell -ExecutionPolicy Bypass -File scripts\export-casas-algarve.ps1   (exports the sheets, from a COPY)
//   node scripts\import-casas-algarve.mjs --data-dir <folder>                   (dry run: parse, check, report, write nothing)
//   node scripts\import-casas-algarve.mjs --data-dir <folder> --apply           (write; refuses if the company holds transactions)
//   node scripts\import-casas-algarve.mjs --data-dir <folder> --apply --replace (wipe the transaction tables first)
//   ... --make-backup <folder>  after a successful import, also write the company as a dated backup file (.tar.gz)
//       that Settings > Backup > Restore can put into the app.
//
// Work on a COPY of the company (a data folder holding companies\casas-algarve\db): the embedded database allows one
// process at a time and must never be copied or opened while the app is using it.
// Options: --company <slug> (default casas-algarve), --data-dir, --export-dir.
//
// How the workbook maps (checked against its own opening balances and totals):
//  * The workbook's Check Account is the company's bank account 1; Petty Cash is the cash box.
//  * Income sheet -> sales documents (one per transaction ID INC-nnn, lines carry the property); Expense sheet ->
//    purchase invoices (one per EXP-nnn); BANK sheet -> bank entries. A payment row that names a Sales ID / Expense ID is
//    linked to that document; transfers between the two accounts (account 1170) become paired transfers; the few other
//    rows (IVA and IRC payments) are direct entries.
//  * Account numbers: the workbook's own chart (2000 General Sales, 2320 Salaries ...) is mapped by NAME and use onto the
//    company's chart (ACCOUNT_MAP below). Two accounts are added where the chart had nothing that fits (commissions
//    earned, owners' reimbursements). Every decision is listed in the report.
//  * Opening balances: only the first set (1 Jan 2022): bank, petty cash, clients and suppliers (the last two worked out
//    from the documents, compared with the workbook), balanced against retained earnings. The yearly opening rows of
//    2023 are used only to CHECK the year-end balances.
// Nothing is guessed silently: every oddity is listed in the report (import-report.txt in the export folder).

import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { PGlite } from "@electric-sql/pglite";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const APPLY = flag("--apply");
const REPLACE = flag("--replace");
const here = path.dirname(fileURLToPath(import.meta.url));
const EXPORT_DIR = opt("--export-dir", path.join(here, "..", "db", "workbook-export", "casas-algarve"));
const DATA_DIR =
  opt("--data-dir", null) ||
  process.env.ACCOUNTS_DATA_DIR ||
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"), "net.algarvebuilders.accounts-manager");
const COMPANY = opt("--company", "casas-algarve");

// ---------- the chart: workbook account -> this company's account ----------
// Accounts the company's chart (template P) lacks. Names keep the workbook's wording so the reports read the same.
const NEW_ACCOUNTS = [
  { no: 1112, name: "Commissions earned (works and services arranged for clients)", subgroup: 11 },
  { no: 2210, name: "Reimbursements to owners (rents and costs paid on their behalf)", subgroup: 22 },
];
const BANK1_ACCT = 4102, PETTY_ACCT = 4101, AR = 4201, AP = 6101, RETAINED = 8202, TRANSFERS = 4106, VAT_SETTLE = 6202, IRC_PAYABLE = 6203;
const ACCOUNT_MAP = {
  // income
  2000: 1109, // General Sales (management fees, pool and garden, cleaning recharged)
  2010: 1113, // Credits/Discounts Allowed
  2040: 1202, // Other Income
  2050: 1112, // Commissions Earned
  // direct costs of the managed properties
  2100: 2204, // Material Purchases (linen, daily-use items)
  2110: 3102, // Field Staff - Wages (3 lines)
  2120: 2207, // Subcontractors (pool and garden maintenance)
  2130: 3401, // Professional Services
  2140: 2204, // Equipment & Consumables
  2160: 2206, // Cleaning & Laundry
  2170: 2204, // Other Job Costs (welcome baskets and the like)
  2180: 2210, // Owners Reembursements
  // operating costs
  2210: 3405, // Marketing & Promotions
  2220: 3407, // Gifts and Samples (welcome packs)
  2240: 3104, // Education & Training
  2250: 3406, // Commissions Paid
  2270: 3502, // Licenses & Permits
  2280: 3402, // Office Supplies
  2290: 3409, // External Services
  2300: 3409, // Postage & Deliveries
  2320: 3102, // Salaries & Wages
  2330: 3403, // Subscriptions
  2340: 3409, // Other Admin Expenses
  2350: 3407, // Food & Beverages (Office)
  2360: 3104, // Payroll Expenses/Benefits
  2500: 3301, // Fuel and Petrol
  2510: 3302, // Auto Inspections - MOT
  2520: 3302, // Auto Maintenance & Repairs
  2530: 3303, // Tolls & Parking
  2540: 3501, // IUC
  2600: 3304, // Automotive Insurance
  2610: 3404, // Office Insurance
  2620: 3104, // Health Insurance (staff)
  2630: 3404, // Public Liability
  2640: 3404, // Alojamento Local (insurance)
  2700: 3401, // Accounting Fees
  2710: 3401, // Legal Fees
  2720: 3401, // Other Professionals
  2810: 3407, // Meals & Restaurants
  2820: 3303, // Travel Expenses
  2830: 3104, // Health & Safety
  2910: 3203, // Telephone & Internet
  2940: 3402, // Hardware
  2950: 3403, // Software
  2960: 3403, // Webservices
  2990: 3103, // IGFSS - Seg. Social (paid as a cost in the workbook, as in the Test data)
  3010: 9201, // Retenção na Fonte (negative lines, offset the tax payments below)
  3020: 9201, // Income Tax Expense (DMR, Ret. IRS, TSU payments to the State, booked as a cost in the workbook)
  3040: 3408, // Bank Fees
  // fixed assets bought on supplier invoices
  720: 5104, // Plant & Machinery
  740: 5104, // Equipment
  760: 5103, // Motor Vehicles
};

// ---------- reading the exported sheets (each line: Excel row number, then columns from A) ----------
const sheet = (name) => fs.readFileSync(path.join(EXPORT_DIR, name + ".tsv"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => l.split("\t"));
const isNum = (v) => v !== undefined && v !== "" && !Number.isNaN(Number(v));
const n = (v, d = 0) => (isNum(v) ? Number(v) : d);
const txt = (v) => (v === undefined || String(v).trim() === "" ? null : String(v).trim());
const iso = (serial) => {
  const t = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(String(serial).trim());
  if (t) return `${t[3]}-${t[2].padStart(2, "0")}-${t[1].padStart(2, "0")}`;
  return new Date(Math.round((Number(serial) - 25569) * 86400000)).toISOString().slice(0, 10);
};
const c2 = (x) => Math.round(x * 100) / 100;
const cents = (x) => Math.round(x * 100);
const eur = (x) => x.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const key = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

const problems = []; // stops an import
const flagged = []; // listed for Tony to look at, does not stop the import
const warn = (m) => problems.push(m);
const note = (group, m) => flagged.push({ group, m });
const FIRST_OPENING = "2022-01-01";

// ---------- master data ----------
const props = sheet("Properties")
  .filter((r) => txt(r[3]) && txt(r[4]) && r[3] !== "Property Code" && r[3] !== "Properties")
  .map((r) => ({ code: txt(r[3]), name: txt(r[4]) }));
const propByKey = new Map(props.map((p) => [key(p.code), p]));
const propOf = (code, ctx) => {
  if (!txt(code)) return null;
  const p = propByKey.get(key(code));
  if (!p) { note("Property codes that are not in the property list (the line was imported without a property)", `${ctx}: "${code}"`); return null; }
  return p.code;
};

const contactRows = (name) => sheet(name).filter((r) => isNum(r[3]) && txt(r[4]) && r[3] !== "Client ID" && r[3] !== "Supplier ID");
const clean = (v) => (v && v !== "." ? v : null);
const contactOf = (r) => ({
  name: txt(r[4]), address: clean(txt(r[5])), zip: clean(txt(r[6])), city: clean(txt(r[7])), country: clean(txt(r[8])), contact: clean(txt(r[9])),
  payment_term_days: isNum(r[10]) && r[10] !== "" ? Number(r[10]) : null, telephone: clean(txt(r[11])), email: clean(txt(r[12])), vat_number: clean(txt(r[13])),
});
const customers = new Map();
for (const r of contactRows("Customer_Data")) { const c = contactOf(r); customers.set(key(c.name), c); }
const suppliers = new Map();
for (const r of contactRows("Supplier_Data")) { const c = contactOf(r); suppliers.set(key(c.name), c); }
const customerName = (name, ctx) => {
  const k = key(name);
  if (!customers.has(k)) { customers.set(k, { name: String(name).trim() }); note("Clients added that were not in the client list", `${name} (${ctx})`); }
  return customers.get(k).name;
};
const supplierName = (name, ctx) => {
  const k = key(name);
  if (!suppliers.has(k)) { suppliers.set(k, { name: String(name).trim() }); note("Suppliers added that were not in the supplier list", `${name} (${ctx})`); }
  return suppliers.get(k).name;
};
const mapAccount = (no, ctx) => {
  const to = ACCOUNT_MAP[Number(no)];
  if (to === undefined) warn(`${ctx}: account ${no} has no place in the chart`);
  return to;
};

// ---------- income ----------
const DOC_TYPE = { "invoice": "Invoice", "credit note": "Credit Note", "commissions earned": "Commission", "other": "Other", "proforma invoice": "Proforma", "interest earned": "Interest" };
const incomeRows = sheet("Income").filter((r) => /^INC-/.test(r[3]));
const salesDocs = new Map(); // INC id -> sales document
let blankRows = 0;
for (const r of incomeRows) {
  const tid = r[3];
  if (!txt(r[4]) || (txt(r[13]) || "").toUpperCase().includes("DEIXAR EM BRANCO")) { blankRows++; continue; }
  if (!salesDocs.has(tid)) {
    const docText = String(r[7] || "").trim();
    const docType = DOC_TYPE[docText.toLowerCase()];
    if (!docType) warn(`income ${r[4]}: unknown document type "${docText}"`);
    salesDocs.set(tid, { key: tid, tid, number: txt(r[4]), date: iso(r[5]), docType, customer: customerName(r[10], `income ${r[4]}`), lines: [] });
  }
  const d = salesDocs.get(tid);
  const rate = n(r[12]);
  const net = n(r[17]);
  const gross = n(r[19]) || net * (1 + rate);
  d.lines.push({
    subject: txt(r[13]), vat_perc: rate, account_no: mapAccount(r[14], `income ${r[4]}`),
    quantity: gross < 0 ? -1 : 1, price_ex_vat: Math.abs(rate > 0 ? gross / (1 + rate) : net), project: propOf(r[16], `income ${r[4]}`), gross, net,
  });
  if (rate > 0 && Math.abs(c2(Math.abs(net) * (1 + rate)) - c2(Math.abs(gross))) > 0.02) note("Income lines where the amount and the IVA do not agree", `${r[3]} ${r[4]}: ${eur(net)} + ${rate * 100}% is not ${eur(gross)}`);
}
// the app needs every invoice number to be unique
{
  const seen = new Set();
  for (const d of [...salesDocs.values()].sort((a, b) => Number(a.tid.slice(4)) - Number(b.tid.slice(4)))) {
    const base = d.number;
    let no = base;
    for (let i = 2; seen.has(no.toLowerCase()); i++) no = `${base}-${i}`;
    if (no !== base) note("Sales invoice numbers that appear twice in the workbook (made unique)", `${base} -> ${no} (${d.tid})`);
    seen.add(no.toLowerCase());
    d.number = no;
  }
}

// ---------- expenses ----------
const expenseRows = sheet("Expense").filter((r) => /^EXP-/.test(r[3]));
const purchDocs = new Map(); // EXP id -> purchase invoice
for (const r of expenseRows) {
  const tid = r[3];
  if (!txt(r[4]) && n(r[14]) === 0) continue;
  if (!purchDocs.has(tid)) purchDocs.set(tid, { key: tid, tid, numbers: [], date: iso(r[5]), payDate: isNum(r[6]) ? iso(r[6]) : null, supplier: supplierName(r[8], `expense ${r[4]}`), lines: [] });
  const d = purchDocs.get(tid);
  const no = txt(r[4]) || tid;
  if (!d.numbers.includes(no)) d.numbers.push(no);
  const acct = Number(r[10]);
  if (!ACCOUNT_MAP[acct]) warn(`expense ${r[4]}: account ${acct} ${r[11]} has no place in the chart`);
  d.lines.push({ description: txt(r[9]), account_no: mapAccount(acct, `expense ${r[4]}`), project: propOf(r[12], `expense ${r[4]}`), vat_perc: n(r[13]), amount_inc_vat: c2(n(r[14])), net: n(r[16]) });
}
{
  const seen = new Set();
  for (const d of [...purchDocs.values()].sort((a, b) => Number(a.tid.slice(4)) - Number(b.tid.slice(4)))) {
    const base = d.numbers.join(" + ");
    let no = base;
    for (let i = 2; seen.has(`${key(d.supplier)}|${no.toLowerCase()}`); i++) no = `${base}-${i}`;
    if (no !== base) note("Purchase invoice numbers made unique for the supplier", `${base} -> ${no} (${d.tid} ${d.supplier})`);
    seen.add(`${key(d.supplier)}|${no.toLowerCase()}`);
    d.number = no;
  }
}

// ---------- bank ----------
const bankRows = sheet("BANK").filter((r) => /^CH-/i.test(r[3]));
const bank = [];
const transferLegs = [];
const hasPayment = new Set(bankRows.map((r) => txt(r[7])).filter(Boolean));
const grossOfDoc = (d) => d.lines.reduce((s, l) => s + l.amount_inc_vat, 0);
// a payment row with no Expense ID that matches, to the cent and the day, an expense the workbook marks as paid that day
const matchUnlinked = (date, out) => [...purchDocs.values()].filter((d) => d.payDate === date && !hasPayment.has(d.tid) && cents(grossOfDoc(d)) === cents(out));
for (const r of bankRows) {
  const id = r[3];
  const date = iso(r[10]);
  const inn = n(r[14]);
  const out = n(r[15]);
  const kindBank = String(r[5]).startsWith("Petty") ? "CASH" : "BANK1";
  const desc = txt(r[13]);
  const base = { ref: id, bank: kindBank, date, description: desc, in: inn, out };
  const sid = txt(r[6]);
  const eid = txt(r[7]);
  if (eid && purchDocs.has(eid)) bank.push({ ...base, purchase_key: eid, kind: "purchase" });
  else if (sid && salesDocs.has(sid)) bank.push({ ...base, sales_key: sid, kind: "sales" });
  else if (eid || sid) { warn(`${id} ${date}: the ${eid ? "expense " + eid : "sales document " + sid} it points to is not in the ${eid ? "Expense" : "Income"} sheet`); }
  else if (Number(r[11]) === 1170) transferLegs.push({ ...base });
  else if (out > 0 && matchUnlinked(date, out).length === 1) {
    const d = matchUnlinked(date, out)[0];
    hasPayment.add(d.tid);
    note("Payment rows with no Expense ID, linked to the expense the workbook marks as paid that day for the same amount", `${id} ${date} ${desc} ${eur(out)} -> ${d.tid} ${d.numbers.join(" + ")} (${d.supplier})`);
    bank.push({ ...base, purchase_key: d.tid, kind: "purchase" });
  }
  else if (/\bIVA\b/i.test(desc || "")) { note("Direct bank entries (no invoice behind them)", `${id} ${date}: ${desc} ${eur(inn - out)} -> IVA payable (settlement)`); bank.push({ ...base, account_no: VAT_SETTLE, kind: "direct" }); }
  else if (/\bIRC\b/i.test(desc || "")) { note("Direct bank entries (no invoice behind them)", `${id} ${date}: ${desc} ${eur(inn - out)} -> Corporate income tax payable`); bank.push({ ...base, account_no: IRC_PAYABLE, kind: "direct" }); }
  else warn(`${id} ${date}: a bank entry with no document and no known account (${desc}, ${eur(inn - out)})`);
  if (String(r[17]) !== date.slice(0, 4)) note("Rows whose Year column differs from the date (the date itself was used)", `${id}: year column says ${r[17]}, date is ${date}`);
}
// transfers: pair an out leg with an in leg of the same day and amount
{
  const outs = transferLegs.filter((t) => t.out > 0);
  const ins = transferLegs.filter((t) => t.in > 0);
  for (const o of outs) {
    const i = ins.findIndex((x) => !x.used && x.date === o.date && cents(x.in) === cents(o.out) && x.bank !== o.bank);
    if (i < 0) { note("Transfer legs with no other side in the workbook (kept as an entry on the transfers clearing account, so Checks will show it)", `${o.ref} ${o.date} ${o.description}: out ${eur(o.out)}`); bank.push({ ...o, account_no: TRANSFERS, kind: "direct" }); continue; }
    ins[i].used = true;
    const tid = crypto.randomUUID();
    bank.push({ ...o, account_no: TRANSFERS, kind: "transfer", transfer: tid });
    bank.push({ ...ins[i], account_no: TRANSFERS, kind: "transfer", transfer: tid });
  }
  for (const i of ins) if (!i.used) { note("Transfer legs with no other side in the workbook (kept as an entry on the transfers clearing account, so Checks will show it)", `${i.ref} ${i.date} ${i.description}: in ${eur(i.in)}`); bank.push({ ...i, account_no: TRANSFERS, kind: "direct" }); }
}
for (const d of salesDocs.values()) if (d.date < "2015-01-01") warn(`sales document ${d.number} (${d.tid}) has no valid date`);
for (const d of purchDocs.values()) if (d.date < "2015-01-01") warn(`purchase invoice ${d.number} (${d.tid}) has no valid date`);
for (const b of bank) if (b.date < "2015-01-01") warn(`${b.ref} has no valid date`);

// ---------- opening balances (the first set only) ----------
const openAll = sheet("Opening").filter((r) => /^Opn-/.test(r[3])).map((r) => ({ date: iso(r[4]), acct: Number(r[5]), total: n(r[10]) }));
const first = openAll.filter((o) => o.date === FIRST_OPENING);
const wbOpen = (acct, set = first) => c2(set.filter((o) => o.acct === acct).reduce((s, o) => s + o.total, 0));
const grossS = (d) => d.lines.reduce((s, l) => s + l.quantity * l.price_ex_vat * (1 + l.vat_perc), 0);
const grossP = (d) => d.lines.reduce((s, l) => s + l.amount_inc_vat, 0);
const paidSales = (k, before) => bank.filter((b) => b.sales_key === k && b.date < before).reduce((s, b) => s + b.in - b.out, 0);
const paidPurch = (k, before) => bank.filter((b) => b.purchase_key === k && b.date < before).reduce((s, b) => s + b.out - b.in, 0);
const arAt = (before) => c2([...salesDocs.values()].filter((d) => d.date < before).reduce((s, d) => s + grossS(d) - paidSales(d.key, before), 0));
const apAt = (before) => c2([...purchDocs.values()].filter((d) => d.date < before).reduce((s, d) => s + grossP(d) - paidPurch(d.key, before), 0));
const arOpen = arAt(FIRST_OPENING);
const apOpen = apAt(FIRST_OPENING);
const bankOpen = wbOpen(100), pettyOpen = wbOpen(130);

// year-end check against the workbook's own yearly opening rows (1 Jan 2023). The workbook's bank and petty-cash openings for
// 2023 are not exactly what its own 2022 entries add up to; from 2023 on the workbook counts from ITS opening, which is the
// figure Tony has been reconciling with the bank. So the difference is booked as one visible line dated 31 Dec 2022 (against
// retained earnings, no effect on profit) that can be deleted once the cause is found.
const yearChecks = [];
const lines = [];
const out = (s = "") => { console.log(s); lines.push(s); };
const bankBalance = (which, before) => c2((which === "BANK1" ? bankOpen : pettyOpen) + bank.filter((b) => b.bank === which && b.date < before).reduce((s, b) => s + b.in - b.out, 0));
const at23 = openAll.filter((o) => o.date === "2023-01-01");
const rawBank = bankBalance("BANK1", "2023-01-01"), rawPetty = bankBalance("CASH", "2023-01-01");
const adjustments = [
  ["BANK1", c2(wbOpen(100, at23) - rawBank)],
  ["CASH", c2(wbOpen(130, at23) - rawPetty)],
];
for (const [which, amount] of adjustments) {
  if (Math.abs(amount) < 0.005) continue;
  note("Differences between the workbook's 1 Jan 2023 opening and its own 2022 entries (booked as one dated adjustment line each, against retained earnings; delete the line if the cause is found)", `${which === "BANK1" ? "Bank account 1" : "Petty cash"}: ${eur(amount)}`);
  bank.push({ ref: "Adjustment", bank: which, date: "2022-12-31", description: "Difference between the workbook's opening balance of 1 Jan 2023 and its 2022 entries (to be explained)", in: amount > 0 ? amount : 0, out: amount < 0 ? -amount : 0, account_no: RETAINED, kind: "adjust" });
}
const checkRows = [
  ["Bank account 1 (Check Account)", bankBalance("BANK1", "2023-01-01"), wbOpen(100, at23)],
  ["Petty cash", bankBalance("CASH", "2023-01-01"), wbOpen(130, at23)],
  ["Clients owe", arAt("2023-01-01"), wbOpen(300, at23)],
  ["Suppliers owed", apAt("2023-01-01"), -wbOpen(1000, at23)],
];
for (const [label, mine, wb] of checkRows.slice(0, 2)) if (Math.abs(mine - wb) > 0.05) yearChecks.push(`${label} at 1 Jan 2023: ${eur(mine)} against the workbook's ${eur(wb)}`);
for (const [label, mine, wb] of checkRows.slice(2)) if (Math.abs(mine - wb) > 0.05) note("Clients and suppliers at 1 Jan 2023 worked out from the documents differ from the workbook's own opening (the documents are used)", `${label}: documents ${eur(mine)}, workbook ${eur(wb)}`);

// yearly profit by invoice date (net of IVA), for the report and for checking the app afterwards
const profitByYear = {};
for (const d of salesDocs.values()) for (const l of d.lines) { const y = d.date.slice(0, 4); (profitByYear[y] ||= { income: 0, cost: 0 }).income += l.quantity * l.price_ex_vat; }
for (const d of purchDocs.values()) for (const l of d.lines) { const y = d.date.slice(0, 4); (profitByYear[y] ||= { income: 0, cost: 0 }).cost += l.amount_inc_vat / (1 + l.vat_perc); }

// ---------- report ----------
out(`Company: ${COMPANY}`);
out(`Properties        ${props.length}`);
out(`Clients           ${customers.size}   Suppliers ${suppliers.size}`);
out(`Sales documents   ${salesDocs.size} (${incomeRows.length} workbook lines; ${blankRows} blank rows skipped)`);
out(`Purchase invoices ${purchDocs.size} (${expenseRows.length} workbook lines)`);
const kinds = {};
for (const b of bank) kinds[b.kind] = (kinds[b.kind] || 0) + 1;
out(`Bank entries      ${bank.length}  ${JSON.stringify(kinds)}  (workbook BANK rows: ${bankRows.length}; each transfer is two rows)`);
out("");
out(`Opening 1 Jan 2022: bank ${eur(bankOpen)}, petty cash ${eur(pettyOpen)}, Clients ${eur(arOpen)} (workbook ${eur(wbOpen(300))}), Suppliers ${eur(apOpen)} (workbook ${eur(-wbOpen(1000))})`);
if (Math.abs(arOpen - wbOpen(300)) > 0.05) note("Opening Clients worked out from the documents differs from the workbook's opening", `documents ${eur(arOpen)}, workbook ${eur(wbOpen(300))}`);
if (Math.abs(apOpen + wbOpen(1000)) > 0.05) note("Opening Suppliers worked out from the documents differs from the workbook's opening", `documents ${eur(apOpen)}, workbook ${eur(-wbOpen(1000))}`);
out("");
out(`Year-end check, 1 Jan 2023: the import against the workbook's own opening balances. Before the adjustment lines the 2022 entries gave bank ${eur(rawBank)} and petty cash ${eur(rawPetty)}.`);
for (const [label, mine, wb] of checkRows) out(`  ${label.padEnd(34)} ${eur(mine).padStart(12)} ${eur(wb).padStart(12)} ${Math.abs(mine - wb) > 0.05 ? "  <-- DIFFERENT" : ""}`);
out("");
out("Result by year (net of IVA, by document date): the app's Profit & Loss should show the same");
for (const y of Object.keys(profitByYear).sort()) out(`  ${y}  income ${eur(c2(profitByYear[y].income)).padStart(13)}  costs ${eur(c2(profitByYear[y].cost)).padStart(13)}  result ${eur(c2(profitByYear[y].income - profitByYear[y].cost)).padStart(13)}`);
const closing = { BANK1: bankBalance("BANK1", "2100-01-01"), CASH: bankBalance("CASH", "2100-01-01") };
out(`\nBalances after the last entry (${bank.map((b) => b.date).sort().slice(-1)[0]}): bank account 1 ${eur(closing.BANK1)}, petty cash ${eur(closing.CASH)}`);
out(`Still owed on the last day (documents less payments): clients ${eur(arAt("2100-01-01"))} (the workbook's Outstanding column adds up to ${eur(c2(incomeRows.reduce((s, r) => s + n(r[21]), 0)))}), suppliers ${eur(apAt("2100-01-01"))} (workbook ${eur(c2(expenseRows.reduce((s, r) => s + n(r[18]), 0)))})`);
const groups = {};
for (const f of flagged) (groups[f.group] ||= []).push(f.m);
out("");
out("Things to look at (the import does not hide or guess any of them):");
for (const [g, items] of Object.entries(groups)) {
  out(`\n* ${g}: ${items.length}`);
  for (const m of items.slice(0, 25)) out("    " + m);
  if (items.length > 25) out(`    ... and ${items.length - 25} more (all are in import-report.txt)`);
}
// invoices whose payments do not equal what they are worth
{
  const paid = new Map();
  for (const b of bank) {
    if (b.purchase_key) paid.set(b.purchase_key, (paid.get(b.purchase_key) || 0) + b.out - b.in);
    if (b.sales_key) paid.set(b.sales_key, (paid.get(b.sales_key) || 0) + b.in - b.out);
  }
  let np = 0, ns = 0;
  for (const d of purchDocs.values()) { const g = c2(grossP(d)), p = c2(paid.get(d.key) || 0); if (Math.abs(g - p) > 0.02) { np++; note(p === 0 ? "Purchase invoices with no payment yet" : "Purchase invoices whose payments differ from their amount", `${d.tid} ${d.number} (${d.supplier}) ${d.date}: invoice ${eur(g)}, paid ${eur(p)}`); } }
  for (const d of salesDocs.values()) { const g = c2(grossS(d)), p = c2(paid.get(d.key) || 0); if (Math.abs(g - p) > 0.02) { ns++; note(p === 0 ? "Sales invoices with no payment yet" : "Sales invoices whose payments differ from their amount", `${d.tid} ${d.number} (${d.customer}) ${d.date}: invoice ${eur(g)}, paid ${eur(p)}`); } }
  out(`\nInvoices not settled by their payments: purchases ${np}, sales ${ns} (listed in import-report.txt)`);
}
if (yearChecks.length) warn(`${yearChecks.length} year-end check(s) failed`);
if (problems.length) {
  out(`\n${problems.length} problem(s) that stop the import:`);
  for (const p of problems.slice(0, 40)) out("  - " + p);
}
fs.mkdirSync(EXPORT_DIR, { recursive: true });
const full = [...lines];
for (const [g, items] of Object.entries(groups)) { full.push(`\n* ${g}: ${items.length}`); for (const m of items) full.push("    " + m); }
fs.writeFileSync(path.join(EXPORT_DIR, "import-report.txt"), full.join("\n") + "\n");

if (!APPLY) {
  console.log("\nDry run: nothing written. Add --apply to import.");
  process.exit(problems.length ? 1 : 0);
}
if (problems.length) {
  console.log("\nNot importing while there are problems.");
  process.exit(1);
}

// ---------- write ----------
const DB_DIR = path.join(DATA_DIR, "companies", COMPANY, "db");
if (!fs.existsSync(DB_DIR)) throw new Error(`No database for company "${COMPANY}" at ${DB_DIR}.`);
const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const existing = Number((await q("SELECT (SELECT COUNT(*) FROM sales_invoices) + (SELECT COUNT(*) FROM purchase_invoices) + (SELECT COUNT(*) FROM bank_transactions) + (SELECT COUNT(*) FROM journal_entries) + (SELECT COUNT(*) FROM opening_balances) AS c"))[0].c);
if (existing > 0 && !REPLACE) throw new Error(`There are already ${existing} transaction rows. Use --replace to wipe them first.`);

await db.transaction(async (tx) => {
  const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
  if (REPLACE) {
    for (const t of ["bank_transactions", "sales_invoice_lines", "sales_invoices", "purchase_invoice_lines", "purchase_invoices", "journal_entries", "opening_balances", "projects", "customers", "suppliers"]) await Q(`DELETE FROM ${t}`);
  }
  for (const a of NEW_ACCOUNTS) await Q("INSERT INTO accounts (account_no, name, subgroup_no) VALUES ($1,$2,$3) ON CONFLICT (account_no) DO NOTHING", [a.no, a.name, a.subgroup]);
  const known = new Set((await Q("SELECT account_no FROM accounts")).map((r) => r.account_no));
  for (const need of [...new Set([...Object.values(ACCOUNT_MAP), BANK1_ACCT, PETTY_ACCT, AR, AP, RETAINED, TRANSFERS, VAT_SETTLE, IRC_PAYABLE])]) if (!known.has(need)) throw new Error(`Account ${need} is missing from the chart.`);
  await Q("UPDATE bank_accounts SET name = 'Check Account' WHERE key = 'BANK1'");
  const bankId = Object.fromEntries((await Q("SELECT id, key FROM bank_accounts")).map((r) => [r.key, r.id]));
  if (!bankId.BANK1 || !bankId.CASH) throw new Error("The company needs bank account 1 and petty cash.");
  const custId = new Map(), suppId = new Map(), projId = new Map();
  for (const c of customers.values()) custId.set(key(c.name), (await Q("INSERT INTO customers (name, address, zip, city, country, contact, payment_term_days, telephone, email, vat_number) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", [c.name, c.address ?? null, c.zip ?? null, c.city ?? null, c.country ?? null, c.contact ?? null, c.payment_term_days ?? null, c.telephone ?? null, c.email ?? null, c.vat_number ?? null]))[0].id);
  for (const c of suppliers.values()) suppId.set(key(c.name), (await Q("INSERT INTO suppliers (name, address, zip, city, country, contact, payment_term_days, telephone, email, vat_number) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", [c.name, c.address ?? null, c.zip ?? null, c.city ?? null, c.country ?? null, c.contact ?? null, c.payment_term_days ?? null, c.telephone ?? null, c.email ?? null, c.vat_number ?? null]))[0].id);
  for (const p of props) projId.set(p.code, (await Q("INSERT INTO projects (code, name) VALUES ($1,$2) RETURNING id", [p.code, p.name]))[0].id);
  const salesId = new Map(), purchId = new Map();
  for (const d of salesDocs.values()) {
    const id = (await Q("INSERT INTO sales_invoices (invoice_number, date, doc_type, customer_id, sales_id) VALUES ($1,$2,$3,$4,$5) RETURNING id", [d.number, d.date, d.docType, custId.get(key(d.customer)), d.tid]))[0].id;
    salesId.set(d.key, id);
    let ln = 1;
    for (const l of d.lines) await Q("INSERT INTO sales_invoice_lines (sales_invoice_id, line_no, subject, quantity, price_ex_vat, vat_perc, discount_perc, account_no, project_id) VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8)", [id, ln++, l.subject, l.quantity, l.price_ex_vat, l.vat_perc, l.account_no, l.project ? projId.get(l.project) : null]);
  }
  for (const d of purchDocs.values()) {
    const id = (await Q("INSERT INTO purchase_invoices (invoice_number, date, supplier_id) VALUES ($1,$2,$3) RETURNING id", [d.number, d.date, suppId.get(key(d.supplier))]))[0].id;
    purchId.set(d.key, id);
    let ln = 1;
    for (const l of d.lines) await Q("INSERT INTO purchase_invoice_lines (purchase_invoice_id, line_no, description, account_no, project_id, vat_perc, amount_inc_vat) VALUES ($1,$2,$3,$4,$5,$6,$7)", [id, ln++, l.description, l.account_no, l.project ? projId.get(l.project) : null, l.vat_perc, l.amount_inc_vat]);
  }
  for (const b of bank)
    await Q(
      "INSERT INTO bank_transactions (bank_account_id, payment_date, description, sales_invoice_id, purchase_invoice_id, account_no, in_amount, out_amount, transfer_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [bankId[b.bank], b.date, b.description, b.sales_key ? salesId.get(b.sales_key) : null, b.purchase_key ? purchId.get(b.purchase_key) : null, b.account_no ?? null, b.in, b.out, b.transfer ?? null]
    );
  // opening balances at 1 Jan 2022, balanced against retained earnings
  const open = (acct, debit, credit, label) => Q("INSERT INTO opening_balances (date, account_no, description, debit, credit) VALUES ($1,$2,$3,$4,$5)", [FIRST_OPENING, acct, label, debit, credit]);
  let dr = 0, cr = 0;
  const add = async (acct, amount, label) => { if (Math.abs(amount) < 0.005) return; const d = amount > 0 ? amount : 0, c = amount < 0 ? -amount : 0; dr += d; cr += c; await open(acct, d, c, label); };
  await add(BANK1_ACCT, bankOpen, "Opening balance 2022");
  await add(PETTY_ACCT, pettyOpen, "Opening balance 2022");
  await add(AR, arOpen, "Opening balance 2022");
  await add(AP, -apOpen, "Opening balance 2022");
  const bal = c2(dr - cr);
  if (Math.abs(bal) > 0.004) await Q("INSERT INTO opening_balances (date, account_no, description, debit, credit) VALUES ($1,$2,'Opening balance 2022: balancing figure',$3,$4)", [FIRST_OPENING, RETAINED, bal < 0 ? -bal : 0, bal > 0 ? bal : 0]);
});

// ---------- check what was written ----------
const cnt = (await q("SELECT (SELECT COUNT(*) FROM bank_transactions) AS bank, (SELECT COUNT(*) FROM sales_invoices) AS sales, (SELECT COUNT(*) FROM purchase_invoices) AS purch, (SELECT COUNT(*) FROM customers) AS cust, (SELECT COUNT(*) FROM suppliers) AS supp"))[0];
console.log(`\nImported: ${cnt.bank} bank entries, ${cnt.sales} sales documents, ${cnt.purch} purchase invoices, ${cnt.cust} clients, ${cnt.supp} suppliers.`);
const balances = await q(
  `SELECT ba.key, COALESCE((SELECT SUM(debit - credit) FROM opening_balances ob WHERE ob.account_no = ba.account_no), 0)
        + COALESCE((SELECT SUM(in_amount + in_vat - out_amount - out_vat) FROM bank_transactions bt WHERE bt.bank_account_id = ba.id), 0) AS bal
   FROM bank_accounts ba WHERE ba.key IN ('BANK1','CASH') ORDER BY ba.key`
);
let bad = 0;
for (const r of balances) {
  const exp = closing[r.key];
  const ok = Math.abs(Number(r.bal) - exp) <= 0.005;
  if (!ok) bad++;
  console.log(`  ${r.key.padEnd(6)} read back ${eur(Number(r.bal)).padStart(12)}  expected ${eur(exp).padStart(12)} ${ok ? "ok" : "  <-- MISMATCH"}`);
}
if (bad) { console.log("Balances do not agree: do not use this import."); process.exitCode = 1; }

// ---------- optional: a dated backup file the app can restore ----------
const outDir = opt("--make-backup", null);
if (outDir && !bad) {
  fs.mkdirSync(outDir, { recursive: true });
  const p = (v) => String(v).padStart(2, "0");
  const t = new Date();
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-casas-import.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
