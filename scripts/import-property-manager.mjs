// One-time import of the Client Account workbook ("Property Manager.xlsb") into the Casas Algarve - Client Account
// company (owners' money), all years from 2022.
//
//   powershell -ExecutionPolicy Bypass -File scripts\export-property-manager.ps1   (exports the sheets, from a COPY)
//   node scripts\import-property-manager.mjs                    (dry run: parse, check, report, write nothing)
//   node scripts\import-property-manager.mjs --apply            (write; refuses if the company already holds transactions)
//   node scripts\import-property-manager.mjs --apply --replace  (wipe the transaction tables first)
//
// Close the app first: the embedded database allows one process at a time. Back the company up first.
// Options: --company <slug> (default casas-algarve-clients), --data-dir <folder>, --export-dir <folder>.
//
// How the workbook maps (checked against its own Statement of Account):
//  * ONE real bank account. The workbook kept a "Client Account-<property>" ledger per property; here the property is a
//    field of every entry instead, so the property can never disagree with a ledger name. Petty cash stays a cash box.
//  * An owner's money = the sum of the movements whose PROPERTY is theirs (the workbook's Property column).
//  * Income lines on account 2010 "Account Top UP" are owners' top-ups: money held for the owner (account 6402 Client
//    money held for owners), NOT income. They become direct bank entries, one per payment received.
//  * Other income (rentals, credits) -> sales invoices. All expense lines -> purchase invoices. A payment of an invoice
//    carries no property of its own: it follows the invoice's lines.
//  * Opening balances: only the first (1 Jan 2022). Each property's opening ledger balance becomes an owner-money entry;
//    open invoices from before 2022 become opening Clients / Suppliers. The later yearly openings are carry-forwards and
//    are only used to CHECK that each property's balance at every year end agrees with the workbook.
// Nothing is guessed silently: every oddity is listed in the report (import-report.txt in the export folder).

import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { PGlite } from "@electric-sql/pglite";
import { NEW_ACCOUNTS, ACCOUNT_MAP, CLIENT_MONEY, TRANSFERS, PETTY_CASH, AP, RETAINED } from "./client-account-chart.mjs";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const APPLY = flag("--apply");
const REPLACE = flag("--replace");
const here = path.dirname(fileURLToPath(import.meta.url));
const EXPORT_DIR = opt("--export-dir", path.join(here, "..", "db", "workbook-export", "property-manager"));
const DATA_DIR =
  opt("--data-dir", null) ||
  process.env.ACCOUNTS_DATA_DIR ||
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"), "net.algarvebuilders.accounts-manager");
const COMPANY = opt("--company", "casas-algarve-clients");

// ---------- reading the exported sheets (each line: Excel row number, then columns from A) ----------
const sheet = (name) => fs.readFileSync(path.join(EXPORT_DIR, name + ".tsv"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => l.split("\t"));
const isNum = (v) => v !== undefined && v !== "" && !Number.isNaN(Number(v));
const n = (v, d = 0) => (isNum(v) ? Number(v) : d);
const txt = (v) => (v === undefined || String(v).trim() === "" ? null : String(v).trim());
const iso = (serial) => {
  // a date typed as text in the workbook ("30.04.2023") is read as day.month.year
  const t = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(String(serial).trim());
  if (t) return `${t[3]}-${t[2].padStart(2, "0")}-${t[1].padStart(2, "0")}`;
  return new Date(Math.round((Number(serial) - 25569) * 86400000)).toISOString().slice(0, 10);
};
const c2 = (x) => Math.round(x * 100) / 100;
const cents = (x) => Math.round(x * 100);
const eur = (x) => x.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const key = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

const problems = []; // stops an import
const flagged = []; // listed for the owner to look at, does not stop the import
const warn = (m) => problems.push(m);
const note = (group, m) => flagged.push({ group, m });

const FIRST_OPENING = "2022-01-01";

// ---------- master data ----------
const props = sheet("Properties")
  .filter((r) => txt(r[3]) && txt(r[4]) && r[3] !== "Property Code" && r[3] !== "PROPERTIES")
  .map((r) => ({ code: txt(r[3]), name: txt(r[4]), minimum: isNum(r[5]) && r[5] !== "" ? Number(r[5]) : null, ownerName: txt(r[8]) || txt(r[7]) || txt(r[6]) }));
const propByKey = new Map(props.map((p) => [key(p.code), p]));
const needProp = (code, ctx) => {
  const p = propByKey.get(key(code));
  if (!p) warn(`${ctx}: unknown property "${code}"`);
  return p?.code ?? null;
};

const contactRows = (name) => sheet(name).filter((r) => isNum(r[3]) && txt(r[4]) && r[3] !== "Client ID" && r[3] !== "Supplier ID");
const contactOf = (r) => ({
  name: txt(r[4]), address: txt(r[5]), zip: txt(r[6]), city: txt(r[7]), country: txt(r[8]), contact: txt(r[9]),
  payment_term_days: isNum(r[10]) && r[10] !== "" ? Number(r[10]) : null, telephone: txt(r[11]), email: txt(r[12]), vat_number: txt(r[13]),
});
const clean = (v) => (v && v !== "." ? v : null);
const customers = new Map();
for (const r of contactRows("Customer_Data")) {
  const c = contactOf(r);
  for (const k of ["address", "zip", "city", "country", "contact", "telephone", "email", "vat_number"]) c[k] = clean(c[k]);
  customers.set(key(c.name), c);
}
const suppliers = new Map();
for (const r of contactRows("Supplier_Data")) {
  const c = contactOf(r);
  for (const k of ["address", "zip", "city", "country", "contact", "telephone", "email", "vat_number"]) c[k] = clean(c[k]);
  suppliers.set(key(c.name), c);
}
const customerName = (name, ctx) => {
  const k = key(name);
  if (!customers.has(k)) {
    customers.set(k, { name: String(name).trim() });
    note("Clients added that were not in the client list", `${name} (${ctx})`);
  }
  return customers.get(k).name;
};
const supplierName = (name, ctx) => {
  const k = key(name);
  if (!suppliers.has(k)) {
    suppliers.set(k, { name: String(name).trim() });
    note("Suppliers added that were not in the supplier list", `${name} (${ctx})`);
  }
  return suppliers.get(k).name;
};

// ---------- accounts ----------
const mapAccount = (no, ctx) => {
  const to = ACCOUNT_MAP[Number(no)];
  if (to === undefined) warn(`${ctx}: account ${no} has no place in the new chart`);
  return to;
};

// ---------- income ----------
// A document is one transaction ID AND one property: some IDs in the workbook cover documents for different properties,
// and a payment must land on exactly one owner. Lines on account 2010 "Account Top UP" are owners' top-ups (client money).
const TOPUP_ACCOUNT = 2010;
const incomeRows = sheet("Income").filter((r) => /^INC-/.test(r[3]));
const salesDocs = new Map(); // group key -> sales document (rentals, credits)
const topUps = new Map(); // group key -> { key, tid, prop, number } (owners' top-ups)
const incomeByTid = new Map(); // INC id -> [groups]
let blankRows = 0;
for (const r of incomeRows) {
  const tid = r[3];
  const acct = Number(r[14]);
  const net = n(r[17]);
  if (!txt(r[4]) || (txt(r[13]) || "").toUpperCase().includes("DEIXAR EM BRANCO")) { blankRows++; continue; }
  const prop = needProp(r[16], `income ${r[4]}`);
  const top = acct === TOPUP_ACCOUNT;
  const gk = `${tid}|${prop}|${top ? 1 : 0}`;
  if (!incomeByTid.has(tid)) incomeByTid.set(tid, []);
  const list = incomeByTid.get(tid);
  if (!list.some((g) => g.key === gk)) {
    list.push({ key: gk, prop, top, number: txt(r[4]) });
    if (list.length > 1) note("Transaction IDs that cover more than one document (kept as separate documents)", `${tid}: ${list.map((g) => `${g.number} (${g.prop}${g.top ? ", top-up" : ""})`).join(" and ")}`);
  }
  if (top) { if (!topUps.has(gk)) topUps.set(gk, { key: gk, tid, prop, number: txt(r[4]) }); continue; }
  if (!salesDocs.has(gk)) {
    const doc = String(r[7] || "");
    salesDocs.set(gk, { key: gk, tid, number: txt(r[4]), date: iso(r[5]), credit: /credit/i.test(doc), customer: customerName(r[10], `income ${r[4]}`), prop, lines: [] });
  }
  const d = salesDocs.get(gk);
  const rate = n(r[12]);
  const gross = n(r[19]) || net * (1 + rate);
  d.lines.push({
    subject: txt(r[13]), vat_perc: rate, account_no: mapAccount(acct, `income ${r[4]}`),
    quantity: gross < 0 ? -1 : 1, price_ex_vat: Math.abs(rate > 0 ? gross / (1 + rate) : net), project: prop,
  });
  if (rate > 0 && Math.abs(c2(Math.abs(net) * (1 + rate)) - c2(Math.abs(gross))) > 0.02) note("Income lines where the amount and the IVA do not agree", `${r[3]} ${r[4]}: ${eur(net)} + ${rate * 100}% is not ${eur(gross)}`);
}
// invoice numbers must be unique in the app
// (the workbook numbers invoices per owner, so the same number appears for several owners: the property is added)
const seenSales = new Map();
const countNo = new Map();
for (const d of salesDocs.values()) countNo.set(d.number.toLowerCase(), (countNo.get(d.number.toLowerCase()) || 0) + 1);
for (const d of salesDocs.values()) {
  const base = d.number;
  let no = countNo.get(base.toLowerCase()) > 1 ? `${base} ${d.prop}` : base;
  for (let i = 2; seenSales.has(no.toLowerCase()); i++) no = `${base} ${d.prop}-${i}`;
  if (no !== base) note("Sales invoice numbers that repeat across owners (the property was added to the number)", `${base} -> ${no} (${d.tid})`);
  seenSales.set(no.toLowerCase(), true);
  d.number = no;
}

// ---------- expenses ----------
const expenseRows = sheet("Expense").filter((r) => /^EXP-/.test(r[3]));
const purchDocs = new Map(); // group key (transaction ID + property) -> purchase invoice
const purchByTid = new Map();
// An owner draw / client withdrawal is the owner taking money out of their own account (client money), not a cost of the
// property, so it is not imported as an invoice: its payment becomes an owner withdrawal.
const DRAW = /owner draw|client withdraw/i;
const drawByTid = new Map(); // expense ID -> [properties]
for (const r of expenseRows) {
  const tid = r[3];
  if (!txt(r[4]) && n(r[14]) === 0) continue;
  const prop = needProp(r[12], `expense ${r[4]}`);
  const gk = `${tid}|${prop}`;
  if (DRAW.test(r[9] || "")) {
    if (!drawByTid.has(tid)) drawByTid.set(tid, []);
    if (!drawByTid.get(tid).includes(prop)) drawByTid.get(tid).push(prop);
    note("Owner draws and withdrawals imported as the owner taking money out (client money), not as expenses", `${r[3]} ${iso(r[5])} ${r[12]}: ${txt(r[9])} ${eur(n(r[14]))}`);
    continue;
  }
  if (!purchDocs.has(gk)) {
    purchDocs.set(gk, { key: gk, tid, prop, numbers: [], date: iso(r[5]), supplier: supplierName(r[8], `expense ${r[4]}`), lines: [] });
    if (!purchByTid.has(tid)) purchByTid.set(tid, []);
    purchByTid.get(tid).push(purchDocs.get(gk));
    if (purchByTid.get(tid).length > 1) note("Expense transaction IDs that cover several properties (kept as one invoice per property)", `${tid}: ${purchByTid.get(tid).map((g) => g.prop).join(" / ")}`);
  }
  const d = purchDocs.get(gk);
  const no = txt(r[4]) || tid;
  if (!d.numbers.includes(no)) d.numbers.push(no);
  const acct = Number(r[10]);
  if (acct === 103) note("Expense lines on a bank account number, put under Maintenance and repairs as decided", `${r[3]} ${iso(r[5])} ${r[12]}: ${txt(r[9])} ${eur(n(r[14]))}`);
  if (!ACCOUNT_MAP[acct] || acct === 119) note("Expense lines booked to a bank account number or an unusual account (put in 'Uncategorized expenses')", `${r[3]} ${iso(r[5])} ${r[12]} account ${acct} ${r[11]}: ${txt(r[9])} ${eur(n(r[14]))}`);
  d.lines.push({ description: txt(r[9]), account_no: mapAccount(acct, `expense ${r[4]}`), project: prop, vat_perc: n(r[13]), amount_inc_vat: c2(n(r[14])) });
}
const seenPurch = new Set();
for (const d of [...purchDocs.values()].sort((a, b) => Number(a.tid.slice(4)) - Number(b.tid.slice(4)))) {
  const base = d.numbers.join(" + ");
  let no = base;
  for (let i = 2; seenPurch.has(`${key(d.supplier)}|${no.toLowerCase()}`); i++) no = `${base}-${i}`;
  if (no !== base) note("Purchase invoice numbers made unique for the supplier", `${base} -> ${no} (${d.tid} ${d.supplier})`);
  seenPurch.add(`${key(d.supplier)}|${no.toLowerCase()}`);
  d.number = no;
}

// ---------- bank ----------
const bankRows = sheet("BANK").filter((r) => /^CH-/.test(r[3]));
const bank = []; // what gets written
const workbookByProp = new Map(); // the workbook's own answer: sum of (in - out) per Property column
const addWb = (p, v) => workbookByProp.set(p, (workbookByProp.get(p) || 0) + v);
const transferLegs = [];
const docProps = (d) => new Set(d.lines.map((l) => l.project));
const RELINK = "Payments linked to a document of another property in the workbook (the row's own property wins)";
for (const r of bankRows) {
  const id = r[3];
  const date = iso(r[10]);
  const inn = n(r[14]);
  const out = n(r[15]);
  const bankKind = String(r[5]).startsWith("Petty") ? "CASH" : "BANK1";
  const prop = txt(r[22]);
  const desc = txt(r[13]);
  if (prop) addWb(prop, inn - out);
  if (String(r[17]).length > 4 || Number(r[17]) !== Number(date.slice(0, 4))) note("Dates typed wrongly in the workbook (the date itself was used)", `${id}: year column says ${r[17]}, date is ${date}`);
  const base = { ref: id, bank: bankKind, date, description: desc, in: inn, out };
  const sid = txt(r[6]);
  const eid = txt(r[7]);
  if (sid) {
    const groups = incomeByTid.get(sid) || [];
    const g = groups.length === 1 ? groups[0] : groups.filter((x) => x.prop === prop)[0];
    if (!g) { warn(`${id}: sales document ${sid} not found${groups.length > 1 ? " (several documents, none for " + prop + ")" : ""}`); continue; }
    if (prop && g.prop !== prop) {
      // the workbook linked this payment to a document of another property: a top-up recorded against the wrong invoice
      if (inn > 0 && /top ?up|refor/i.test(String(desc))) {
        note(RELINK, `${id} ${date}: ${desc} ${eur(inn)} was linked to ${sid} (${g.prop}); imported as a top-up for ${prop}`);
        bank.push({ ...base, account_no: CLIENT_MONEY, project: needProp(prop, id), kind: "topup" });
        continue;
      }
      warn(`${id}: payment for ${prop} is linked to ${sid} which belongs to ${g.prop}`);
      continue;
    }
    if (g.top) bank.push({ ...base, account_no: CLIENT_MONEY, project: needProp(prop, id), kind: "topup" });
    else bank.push({ ...base, sales_key: g.key, kind: "sales" });
  } else if (eid && (drawByTid.get(eid) || []).includes(prop) && !purchDocs.has(`${eid}|${prop}`)) {
    bank.push({ ...base, account_no: CLIENT_MONEY, project: needProp(prop, id), kind: "withdrawal" });
  } else if (eid) {
    const groups = purchByTid.get(eid) || [];
    const g = groups.length === 1 ? groups[0] : groups.filter((x) => x.prop === prop)[0];
    if (!g) {
      if (groups.length === 0) {
        note("Payments pointing to an expense that is not in the Expense sheet (imported as a direct entry to Uncategorized expenses)", `${id} ${date} ${prop}: ${desc} ${eur(out - inn)} (expense ${eid})`);
        bank.push({ ...base, account_no: 3419, project: needProp(prop, id), kind: "direct" });
      } else warn(`${id}: expense ${eid} has several properties and none is ${prop}`);
      continue;
    }
    if (prop && g.prop !== prop) note(RELINK, `${id} ${date}: row says ${prop}, expense ${eid} says ${g.prop} (the invoice's property is used)`);
    bank.push({ ...base, purchase_key: g.key, kind: "purchase" });
  } else if (Number(r[11]) === 1170) {
    transferLegs.push({ ...base });
  } else {
    note("Entries with no document behind them (imported as client money in/out)", `${id} ${date} ${prop}: ${desc} ${eur(inn - out)}`);
    bank.push({ ...base, account_no: CLIENT_MONEY, project: needProp(prop, id), kind: "direct" });
  }
}
// transfers: pair an out leg with an in leg of the same day and amount
const outs = transferLegs.filter((t) => t.out > 0);
const ins = transferLegs.filter((t) => t.in > 0);
for (const o of outs) {
  const i = ins.findIndex((x) => !x.used && x.date === o.date && cents(x.in) === cents(o.out));
  if (i < 0) { warn(`${o.ref}: transfer ${o.date} ${eur(o.out)} has no other side`); continue; }
  ins[i].used = true;
  const tid = crypto.randomUUID();
  bank.push({ ...o, account_no: TRANSFERS, kind: "transfer", transfer: tid });
  bank.push({ ...ins[i], account_no: TRANSFERS, kind: "transfer", transfer: tid });
}
for (const i of ins) if (!i.used) warn(`${i.ref}: transfer ${i.date} ${eur(i.in)} has no other side`);

// the owner (a client) of every property: the name in the property list, else the client its top-ups came from most often
const norm = (v) => key(v).replace(/[^a-z0-9\u00c0-\u024f ]/gi, " ").replace(/\s+/g, " ").trim();
const findCustomer = (name) => {
  if (!name) return null;
  const all = [...customers.values()];
  const nn = norm(name);
  let hit = all.filter((c) => norm(c.name) === nn);
  if (hit.length === 1) return hit[0].name;
  const toks = nn.split(" ").filter((t) => t.length >= 3);
  if (toks.length) {
    hit = all.filter((c) => toks.every((t) => norm(c.name).includes(t)));
    if (hit.length === 1) return hit[0].name;
  }
  return null;
};
const topUpClient = new Map();
for (const r of incomeRows) if (Number(r[14]) === TOPUP_ACCOUNT && txt(r[16]) && txt(r[10])) { const k = `${r[16]}|${r[10]}`; topUpClient.set(k, (topUpClient.get(k) || 0) + 1); }
const ownerOf = new Map();
for (const p of props) {
  let owner = findCustomer(p.ownerName);
  if (!owner) {
    const best = [...topUpClient.entries()].filter(([k]) => k.startsWith(p.code + "|")).sort((a, b) => b[1] - a[1])[0];
    if (best) owner = findCustomer(best[0].split("|")[1]);
  }
  ownerOf.set(p.code, owner);
  if (!owner) note("Properties whose owner could not be matched to a client (choose the owner on the property afterwards)", `${p.code}: the list says "${p.ownerName ?? "nobody"}"`);
}

// a document or payment with no date would end up in 1899
for (const d of salesDocs.values()) if (d.date < "2015-01-01") warn(`sales document ${d.number} (${d.tid}) has no valid date`);
for (const d of purchDocs.values()) if (d.date < "2015-01-01") warn(`purchase invoice ${d.number} (${d.tid}) has no valid date`);
for (const b of bank) if (b.date < "2015-01-01") warn(`${b.ref} has no valid date`);

// ---------- opening balances (the first set only) ----------
const opening = sheet("Opening").filter((r) => /^Opn-/.test(r[3]));
const openAll = opening.map((r) => ({ date: iso(r[4]), acct: Number(r[5]), prop: txt(r[11]), total: n(r[10]) }));
const first = openAll.filter((o) => o.date === FIRST_OPENING);
const openProp = new Map(); // workbook opening per property
for (const o of first) {
  if (!o.prop) continue;
  openProp.set(o.prop, (openProp.get(o.prop) || 0) + o.total);
  addWb(o.prop, o.total);
  if (Math.abs(o.total) < 0.005) continue;
  bank.push({ ref: "Opening", bank: "BANK1", date: FIRST_OPENING, description: "Opening balance 2022: the owner's money brought forward", in: o.total > 0 ? o.total : 0, out: o.total < 0 ? -o.total : 0, account_no: CLIENT_MONEY, project: needProp(o.prop, "opening"), kind: "opening" });
}
// open invoices at the opening date -> opening Clients / Suppliers, worked out from the documents themselves
const paidBefore = (key_, kind) => bank.filter((b) => (kind === "sales" ? b.sales_key : b.purchase_key) === key_ && b.date < FIRST_OPENING).reduce((s, b) => s + (kind === "sales" ? b.in - b.out : b.out - b.in), 0);
const grossS = (d) => d.lines.reduce((s, l) => s + l.quantity * l.price_ex_vat * (1 + l.vat_perc), 0);
const grossP = (d) => d.lines.reduce((s, l) => s + l.amount_inc_vat, 0);
const arOpen = c2([...salesDocs.values()].filter((d) => d.date < FIRST_OPENING).reduce((s, d) => s + grossS(d) - paidBefore(d.key, "sales"), 0));
const apOpen = c2([...purchDocs.values()].filter((d) => d.date < FIRST_OPENING).reduce((s, d) => s + grossP(d) - paidBefore(d.key, "purchase"), 0));
const wbAP = -c2(first.filter((o) => o.acct === 1000).reduce((s, o) => s + o.total, 0));
const wbAR = c2(first.filter((o) => o.acct === 300).reduce((s, o) => s + o.total, 0));
// top-up documents raised before the opening date and paid on or after it
const topUpAR = c2(incomeRows.filter((r) => Number(r[14]) === TOPUP_ACCOUNT && txt(r[4]) && iso(r[5]) < FIRST_OPENING && (!isNum(r[8]) || iso(r[8]) >= FIRST_OPENING)).reduce((s, r) => s + n(r[19]), 0));

// invoices whose payments do not equal what they are worth (the workbook let these through)
{
  const paid = new Map();
  for (const b of bank) {
    if (b.purchase_key) paid.set(b.purchase_key, (paid.get(b.purchase_key) || 0) + b.out - b.in);
    if (b.sales_key) paid.set(b.sales_key, (paid.get(b.sales_key) || 0) + b.in - b.out);
  }
  for (const d of purchDocs.values()) {
    const g = c2(grossP(d));
    const p = c2(paid.get(d.key) || 0);
    if (Math.abs(g - p) <= 0.02) continue;
    if (d.date < FIRST_OPENING && Math.abs(p) < 0.005) continue;
    note(p === 0 ? "Purchase invoices with no payment at all" : "Purchase invoices whose payments differ from their amount", `${d.tid} ${d.number} (${d.supplier}, ${d.prop}) ${d.date}: invoice ${eur(g)}, paid ${eur(p)}`);
  }
  for (const d of salesDocs.values()) {
    const g = c2(grossS(d));
    const p = c2(paid.get(d.key) || 0);
    if (Math.abs(g - p) <= 0.02) continue;
    note(p === 0 ? "Sales invoices with no payment at all" : "Sales invoices whose payments differ from their amount", `${d.tid} ${d.number} (${d.customer}, ${d.prop}) ${d.date}: invoice ${eur(g)}, paid ${eur(p)}`);
  }
}

// ---------- verification against the workbook ----------
// the property of every entry as the app will see it: a direct entry names it, an invoice payment follows the invoice
const propOfEntry = (b) => {
  if (b.project) return b.project;
  const d = b.sales_key ? salesDocs.get(b.sales_key) : b.purchase_key ? purchDocs.get(b.purchase_key) : null;
  if (!d) return null;
  const s = docProps(d);
  return s.size === 1 ? [...s][0] : null;
};
const planByProp = new Map();
const unassigned = [];
for (const b of bank) {
  if (b.kind === "transfer") continue;
  const p = propOfEntry(b);
  if (!p) { unassigned.push(b); continue; }
  planByProp.set(p, (planByProp.get(p) || 0) + b.in - b.out);
}
const diffs = [];
for (const p of props) {
  const a = c2(planByProp.get(p.code) || 0);
  const w = c2(workbookByProp.get(p.code) || 0);
  if (Math.abs(a - w) > 0.005) diffs.push({ code: p.code, plan: a, wb: w });
}
// year-end check: the balance at each year end must equal the workbook's yearly opening rows
const yearChecks = [];
for (const y of [2023, 2024]) {
  const at = `${y}-01-01`;
  for (const o of openAll.filter((o) => o.date === at && o.prop)) {
    const bal = c2(bank.filter((b) => b.kind !== "transfer" && b.date < at && propOfEntry(b) === o.prop).reduce((s, b) => s + b.in - b.out, 0));
    if (Math.abs(bal - o.total) > 0.005) yearChecks.push(`${o.prop} at ${at}: the app would show ${eur(bal)}, the workbook's opening says ${eur(o.total)}`);
  }
}

// ---------- report ----------
const sum = (a, f) => a.reduce((s, x) => s + f(x), 0);
const lines = [];
const out = (s = "") => { console.log(s); lines.push(s); };
out(`Company: ${COMPANY}`);
out(`Properties        ${props.length}`);
out(`Clients           ${customers.size}   Suppliers ${suppliers.size}`);
out(`Sales documents   ${salesDocs.size} (rentals and credits)     owners' top-ups held as client money: ${topUps.size} documents`);
out(`Purchase invoices ${purchDocs.size} (${expenseRows.length} workbook lines)`);
const kinds = {};
for (const b of bank) kinds[b.kind] = (kinds[b.kind] || 0) + 1;
out(`Bank entries      ${bank.length}  ${JSON.stringify(kinds)}`);
out(`Blank placeholder rows skipped in Income: ${blankRows}`);
out("");
out(`Opening 1 Jan 2022: Clients ${eur(arOpen)} (workbook ${eur(wbAR)}, of which owners' top-ups ${eur(topUpAR)}), Suppliers ${eur(apOpen)} (workbook ${eur(wbAP)})`);
out("");
out("Owner balance on the last day, per property: the app against the workbook's own figure (Property column + opening)");
let tPlan = 0, tWb = 0;
for (const p of props) {
  const a = c2(planByProp.get(p.code) || 0);
  const w = c2(workbookByProp.get(p.code) || 0);
  tPlan += a; tWb += w;
  if (Math.abs(a) > 0.004 || Math.abs(w) > 0.004) out(`  ${p.code.padEnd(12)} ${eur(a).padStart(12)} ${eur(w).padStart(12)} ${Math.abs(a - w) > 0.005 ? "  <-- DIFFERENT" : ""}`);
}
out(`  ${"TOTAL".padEnd(12)} ${eur(c2(tPlan)).padStart(12)} ${eur(c2(tWb)).padStart(12)}`);
out(`Entries that would belong to no property: ${unassigned.length}`);
for (const u of unassigned.slice(0, 10)) out(`  ${u.ref} ${u.date} ${u.description} ${eur(u.in - u.out)}`);
if (yearChecks.length) { out(`\nYear-end checks that FAIL (${yearChecks.length}):`); yearChecks.forEach((c) => out("  " + c)); }
else out("Year-end checks: every property's balance at 1 Jan 2023 and 1 Jan 2024 equals the workbook's yearly opening.");
const cash = bank.filter((b) => b.bank === "CASH" && b.kind !== "transfer");
const cashTr = bank.filter((b) => b.bank === "CASH" && b.kind === "transfer");
out(`Petty cash: spent ${eur(sum(cash, (b) => b.out))}, topped up by transfer ${eur(sum(cashTr, (b) => b.in))}: the cash box is ${eur(c2(sum(cash, (b) => b.in - b.out) + sum(cashTr, (b) => b.in - b.out)))} (owners were charged for it, the bank has not reimbursed it yet).`);
const groups = {};
for (const f of flagged) (groups[f.group] ||= []).push(f.m);
out("");
out("Things to look at (the import does not hide or guess any of them):");
for (const [g, items] of Object.entries(groups)) {
  out(`\n* ${g}: ${items.length}`);
  for (const m of items.slice(0, 40)) out("    " + m);
  if (items.length > 40) out(`    ... and ${items.length - 40} more (all are in import-report.txt)`);
}
if (diffs.length) for (const d of diffs) warn(`property ${d.code}: app ${eur(d.plan)} but the workbook says ${eur(d.wb)}`);
if (yearChecks.length) warn(`${yearChecks.length} year-end balance check(s) failed`);
if (problems.length) {
  out(`\n${problems.length} problem(s) that stop the import:`);
  for (const p of problems.slice(0, 40)) out("  - " + p);
}
// the full list, nothing trimmed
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
if (!fs.existsSync(DB_DIR)) throw new Error(`No database for company "${COMPANY}" at ${DB_DIR}. Open the company in the app once, then close the app.`);
const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
const existing = Number((await q("SELECT (SELECT COUNT(*) FROM sales_invoices) + (SELECT COUNT(*) FROM purchase_invoices) + (SELECT COUNT(*) FROM bank_transactions) + (SELECT COUNT(*) FROM journal_entries) AS c"))[0].c);
if (existing > 0 && !REPLACE) throw new Error(`There are already ${existing} transaction rows. Use --replace to wipe them first.`);
const hasColumn = (await q("SELECT 1 FROM information_schema.columns WHERE table_name = 'bank_transactions' AND column_name = 'project_id'")).length > 0;
if (!hasColumn) throw new Error("The database is missing the property columns. Install the new version of the app and open this company once first.");

await db.transaction(async (tx) => {
  const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
  if (REPLACE) {
    for (const t of ["bank_transactions", "sales_invoice_lines", "sales_invoices", "purchase_invoice_lines", "purchase_invoices", "journal_entries", "opening_balances", "projects", "customers", "suppliers"]) await Q(`DELETE FROM ${t}`);
    await Q("DELETE FROM bank_accounts WHERE key = 'CASH'");
  }
  // chart
  for (const a of NEW_ACCOUNTS) await Q("INSERT INTO accounts (account_no, name, subgroup_no, role) VALUES ($1,$2,$3,$4) ON CONFLICT (account_no) DO NOTHING", [a.no, a.name, a.subgroup, a.role ?? null]);
  const known = new Set((await Q("SELECT account_no FROM accounts")).map((r) => r.account_no));
  for (const need of [CLIENT_MONEY, TRANSFERS, AP, RETAINED, 3419, 3408, 3401, 1113, 1202, 4201]) if (!known.has(need)) throw new Error(`Account ${need} is missing from the chart.`);
  // banks: the real account, and the petty cash box
  await Q("UPDATE bank_accounts SET name = 'Client Account' WHERE key = 'BANK1'");
  await Q("INSERT INTO bank_accounts (key, name, account_no, is_cash) VALUES ('CASH', 'Petty cash', $1, true)", [PETTY_CASH]);
  const bankId = Object.fromEntries((await Q("SELECT id, key FROM bank_accounts")).map((r) => [r.key, r.id]));
  // clients, suppliers, properties
  const custId = new Map(), suppId = new Map(), projId = new Map();
  for (const c of customers.values()) custId.set(key(c.name), (await Q("INSERT INTO customers (name, address, zip, city, country, contact, payment_term_days, telephone, email, vat_number) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", [c.name, c.address ?? null, c.zip ?? null, c.city ?? null, c.country ?? null, c.contact ?? null, c.payment_term_days ?? null, c.telephone ?? null, c.email ?? null, c.vat_number ?? null]))[0].id);
  for (const c of suppliers.values()) suppId.set(key(c.name), (await Q("INSERT INTO suppliers (name, address, zip, city, country, contact, payment_term_days, telephone, email, vat_number) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id", [c.name, c.address ?? null, c.zip ?? null, c.city ?? null, c.country ?? null, c.contact ?? null, c.payment_term_days ?? null, c.telephone ?? null, c.email ?? null, c.vat_number ?? null]))[0].id);
  for (const p of props) {
    const owner = ownerOf.get(p.code);
    projId.set(p.code, (await Q("INSERT INTO projects (code, name, minimum_balance, owner_customer_id) VALUES ($1,$2,$3,$4) RETURNING id", [p.code, p.name, p.minimum, owner ? custId.get(key(owner)) : null]))[0].id);
  }
  // sales
  const salesId = new Map(), purchId = new Map();
  for (const d of salesDocs.values()) {
    const id = (await Q("INSERT INTO sales_invoices (invoice_number, date, doc_type, customer_id, sales_id) VALUES ($1,$2,$3,$4,$5) RETURNING id", [d.number, d.date, d.credit ? "Credit Note" : "Invoice", custId.get(key(d.customer)), d.tid]))[0].id;
    salesId.set(d.key, id);
    let ln = 1;
    for (const l of d.lines) await Q("INSERT INTO sales_invoice_lines (sales_invoice_id, line_no, subject, quantity, price_ex_vat, vat_perc, discount_perc, account_no, project_id) VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8)", [id, ln++, l.subject, l.quantity, l.price_ex_vat, l.vat_perc, l.account_no, projId.get(l.project)]);
  }
  for (const d of purchDocs.values()) {
    const id = (await Q("INSERT INTO purchase_invoices (invoice_number, date, supplier_id) VALUES ($1,$2,$3) RETURNING id", [d.number, d.date, suppId.get(key(d.supplier))]))[0].id;
    purchId.set(d.key, id);
    let ln = 1;
    for (const l of d.lines) await Q("INSERT INTO purchase_invoice_lines (purchase_invoice_id, line_no, description, account_no, project_id, vat_perc, amount_inc_vat) VALUES ($1,$2,$3,$4,$5,$6,$7)", [id, ln++, l.description, l.account_no, projId.get(l.project), l.vat_perc, l.amount_inc_vat]);
  }
  // bank entries
  for (const b of bank)
    await Q(
      "INSERT INTO bank_transactions (bank_account_id, payment_date, description, sales_invoice_id, purchase_invoice_id, account_no, project_id, in_amount, out_amount, transfer_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [bankId[b.bank], b.date, b.description, b.sales_key ? salesId.get(b.sales_key) : null, b.purchase_key ? purchId.get(b.purchase_key) : null, b.account_no ?? null, b.project ? projId.get(b.project) : null, b.in, b.out, b.transfer ?? null]
    );
  // opening Clients / Suppliers, balanced against retained earnings
  const net = c2(arOpen - apOpen);
  if (Math.abs(arOpen) > 0.004) await Q("INSERT INTO opening_balances (date, account_no, description, debit, credit) VALUES ($1,4201,'Opening balance 2022',$2,0)", [FIRST_OPENING, arOpen]);
  if (Math.abs(apOpen) > 0.004) await Q("INSERT INTO opening_balances (date, account_no, description, debit, credit) VALUES ($1,$2,'Opening balance 2022',0,$3)", [FIRST_OPENING, AP, apOpen]);
  if (Math.abs(net) > 0.004) await Q("INSERT INTO opening_balances (date, account_no, description, debit, credit) VALUES ($1,$2,'Opening balance 2022: balancing figure',$3,$4)", [FIRST_OPENING, RETAINED, net < 0 ? -net : 0, net > 0 ? net : 0]);
  // settings: owners' money mode, labels, and the bank details printed on the statements (only where still empty)
  const soa = sheet("SOA").map((r) => r.slice(1).join(" "));
  const pick = (re) => (soa.map((l) => re.exec(l)).find(Boolean) || [])[1]?.trim() || null;
  const bankName = opt("--bank-name", null)?.trim() || pick(/Bank\s*:\s*(.+?)\s*$/);
  const iban = opt("--iban", null)?.trim() || pick(/IBAN\s*:\s*(.+?)\s*$/);
  const bic = opt("--bic", null)?.trim() || pick(/SWIFT\s*:\s*(\S+)/);
  await Q("UPDATE app_settings SET property_required = true, project_label = 'Properties', client_label = 'Owners', bank_name = COALESCE(NULLIF(bank_name, ''), $1), iban = COALESCE(NULLIF(iban, ''), $2), bic = COALESCE(NULLIF(bic, ''), $3) WHERE id = 1", [bankName, iban, bic]);
  console.log(`Statement bank details: ${bankName} / ${iban} / ${bic}`);
});

// ---------- check what was written, with the app's own view ----------
const written = await q(
  `SELECT p.code, COALESCE(SUM(bt.in_amount + bt.in_vat - bt.out_amount - bt.out_vat), 0) AS bal
   FROM projects p
   LEFT JOIN bank_transaction_property bp ON bp.project_id = p.id
   LEFT JOIN bank_transactions bt ON bt.id = bp.bank_transaction_id
   GROUP BY p.code ORDER BY p.code`
);
let bad = 0;
for (const w of written) {
  const exp = c2(workbookByProp.get(w.code) || 0);
  if (Math.abs(Number(w.bal) - exp) > 0.005) { bad++; console.log(`  MISMATCH ${w.code}: database ${eur(Number(w.bal))}, workbook ${eur(exp)}`); }
}
const loose = await q("SELECT COUNT(*) AS c FROM bank_transactions bt JOIN bank_transaction_property bp ON bp.bank_transaction_id = bt.id WHERE bp.project_id IS NULL AND bt.transfer_id IS NULL");
const cnt = await q("SELECT (SELECT COUNT(*) FROM bank_transactions) AS bank, (SELECT COUNT(*) FROM sales_invoices) AS sales, (SELECT COUNT(*) FROM purchase_invoices) AS purch");
console.log(`\nImported: ${cnt[0].bank} bank entries, ${cnt[0].sales} sales documents, ${cnt[0].purch} purchase invoices.`);
console.log(`Owner balances read back from the database: ${bad === 0 ? "every property agrees with the workbook" : bad + " differ"}. Entries on no property: ${loose[0].c}.`);
await db.close();
