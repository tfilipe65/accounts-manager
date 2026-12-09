// One-time import of Teia Firme Lda's QuickBooks Online data (Jan 2022 to Nov 2026) into the Teia Firme company.
// The old Teia Firme contents (a sample taken from a workbook, not real data) are REPLACED: contacts, employees, bank
// accounts' names and every transaction; the chart of accounts of the company is kept and QuickBooks' accounts are
// mapped onto it (see ACCOUNT_MAP below; the dry-run report prints the whole table with totals).
//
//   python scripts\quickbooks-to-json.py <folder with the QuickBooks .xlsx files> db\workbook-export\teia-quickbooks
//   node scripts\import-teia-quickbooks.mjs --data-dir <folder>            (dry run: parse, map, check, report, write nothing)
//   node scripts\import-teia-quickbooks.mjs --data-dir <folder> --apply    (write; replaces what the company holds)
//   ... --make-backup <folder>   after a successful import also write the company as a dated backup file (.tar.gz) that
//                                Settings > Backup > Restore can put into the app.
//
// Work on a COPY of the company (a data folder holding companies\teia-firme\db): the embedded database allows one process
// at a time and must never be copied or opened while the app is using it. Options: --company <slug>, --export-dir.
//
// How QuickBooks maps (the journal is the source: every transaction with its debit and credit lines, all balanced):
//  * Bill / Supplier Credit -> purchase invoice / credit note (lines on the mapped chart accounts, the IVA line becomes the
//    line's IVA rate, found by fitting the standard rates 0/6/13/23% to the IVA amount; the invoice TOTAL is always exact).
//    Expense / Cheque Expense with a supplier -> purchase invoice paid the same day.
//  * Invoice / Credit Note -> sales invoice / credit note (the job after the ":" in a customer name becomes the project).
//  * Bill Payment / Payment -> bank entries linked to the bills / invoices they pay: by the reference in the payment number
//    ("PAG FA1598"), else by the exact amount, else oldest first; a payment that covers several bills becomes a split.
//  * Transfer between two own accounts -> paired transfer; any other transfer or deposit -> a direct bank entry on the mapped
//    account (loans, drawings, capital ...). Tax Payment -> direct entry on the VAT settlement account.
//  * QuickBooks' own IVA journal entries (2310 <-> 2320/2300) are not imported: the app works the IVA out from the documents.
//  * Opening balances at 1 Jan 2023 (the QuickBooks opening journal entries); clients and suppliers from the documents dated
//    before that day; balanced against retained earnings. The 2022 documents stay as documents (unpaid then).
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
const here = path.dirname(fileURLToPath(import.meta.url));
const COMPANY = opt("--company", "teia-firme");
const EXPORT_DIR = opt("--export-dir", path.join(here, "..", "db", "workbook-export", COMPANY === "woodgrain" ? "woodgrain-quickbooks" : "teia-quickbooks"));
const DATA_DIR =
  opt("--data-dir", null) ||
  process.env.ACCOUNTS_DATA_DIR ||
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"), "net.algarvebuilders.accounts-manager");
const OPENING_DATE = "2023-01-01";

// ---------- the chart: QuickBooks account code -> this company's account ----------
const AR = 4201, AP = 6101, RETAINED = 8202, TRANSFERS = 4106, VAT_SETTLE = 6202;
const TEIA_MAP = {
  // income
  4010: [1103, ""], 4020: [1104, ""], 4060: [1113, ""], 4070: [1202, ""],
  // direct costs
  5010: [2101, ""], 5030: [2201, ""], 5040: [2202, ""], 5050: [2204, ""], 5060: [2205, ""], 5070: [2205, ""], 5080: [2203, ""],
  5090: [2107, ""], 5100: [2205, ""],
  // operating costs
  6099: [3704, ""], 6105: [3407, ""], 6110: [3104, ""], 6115: [3502, ""], 6120: [3104, ""], 6125: [3406, ""], 6130: [3201, ""],
  6135: [3405, ""], 6140: [3204, ""], 6150: [3403, ""], 6155: [3403, ""], 6160: [3403, ""], 6165: [3407, ""], 6199: [3704, ""],
  6205: [3102, ""], 6206: [2301, ""],
  6210: [2302, "social security payments: QuickBooks does not split site and office staff, all put on site staff"],
  6215: [2301, "DMR (income tax withheld from wages, paid to the Tax Authority): QuickBooks has it as a cost; put on site staff"],
  6225: [2303, ""], 6230: [3104, ""],
  6235: [3104, "loans to workers: a cost account in QuickBooks, kept as a cost so the profit is the same"],
  6305: [3408, ""], 6310: [3408, ""], 6315: [3408, ""], 6320: [9101, ""], 6325: [9102, ""],
  7110: [3404, ""], 7120: [3104, ""], 7130: [3404, ""], 7140: [3404, ""], 7150: [3304, ""],
  7210: [3401, ""], 7220: [3401, ""], 7230: [3401, ""],
  7300: [3402, ""], 7310: [3409, ""], 7320: [3402, ""], 7330: [3402, ""], 7340: [3402, ""], 7345: [3407, ""],
  7410: [3301, ""], 7420: [3302, ""], 7430: [3303, ""], 7440: [3403, "vehicle tracking subscription"],
  7600: [3303, ""], 7610: [3303, ""], 7620: [3407, ""], 7630: [3303, ""],
  7710: [3202, ""], 7720: [3202, ""], 7730: [3203, ""],
  36001: [3104, "Fundo de Compensacao (deleted account in QuickBooks)"],
  8010: [3501, ""], 8020: [2301, "Retencao na Fonte (income tax withheld): QuickBooks has it as a cost; put on site staff"],
  8030: [9201, ""], 8040: [3502, ""], 9000: [3704, "QuickBooks reconciliation discrepancies"],
  // balance sheet
  1000: [4101, ""], 1110: [4102, ""], 1120: [4103, ""], 1130: [4104, ""],
  1200: [AR, ""], 1300: [3701, "bad debt (nets to zero)"], 1999: [4301, "uncategorized asset (nets to zero)"],
  2410: [4301, "inter-company loans: money lent to other companies, shown as other debtors"],
  3035: [1301, "investment interest"], 1500: [5104, ""], 1600: [5102, ""], 1700: [5103, ""], 1800: [5201, ""],
  LTI: [4301, "Long-Term Investments (tiny amounts)"],
  2000: [AP, ""], 2200: [4301, "payroll clearing: money paid out for payroll and not yet charged to a cost (meal cards and the like); kept as other debtors so the profit is the same"], 2300: [6202, "IVA payable"], 2310: [6202, "IVA paid/received: handled as IVA on the documents"], 2320: [6202, "IVA suspense"],
  2400: [7101, "line of credit / loan: a long-term bank loan (due after a year), as the owner decided"], 3000: [RETAINED, "opening balance equity"], 3030: [8101, ""], 3040: [8102, ""], 3050: [RETAINED, ""],
  UNCAT: [TRANSFERS, "Uncategorized Transaction: kept on the transfers clearing account so Checks shows it"],
};
const WOODGRAIN_MAP = {
  // income
  4010: [1102, "sales of goods and services: made-to-order joinery"], 4050: [1113, ""], 4999: [1202, ""],
  // direct costs
  5010: [2101, ""], 5020: [2201, ""], 5040: [2204, ""], 5050: [2205, ""], 5070: [2205, ""],
  // operating costs
  6099: [3704, ""], 6105: [3407, ""], 6110: [3104, ""], 6115: [3502, ""], 6120: [3104, ""], 6125: [3406, ""], 6130: [3405, ""],
  6135: [3403, ""], 6140: [3403, ""], 6145: [3403, ""], 6150: [3407, ""],
  6205: [3102, ""], 6206: [2301, "factory and production wages"],
  6210: [2302, "social security payments: all put on production staff"],
  6215: [2301, "DMR (income tax withheld from wages, paid to the Tax Authority): QuickBooks has it as a cost; put on production staff"],
  6225: [2303, "workers' compensation insurance"], 6230: [3104, ""], 6235: [3104, "loans to workers: a cost account in QuickBooks, kept as a cost so the profit is the same"],
  6305: [3408, ""], 6310: [3408, ""], 6315: [3408, ""], 6320: [9101, ""],
  6400: [3409, "factory expenses (general)"], 6410: [2204, "tool sharpening: moved from operating expenses to direct costs (the chart has no operating account for tools); the profit is the same"],
  6415: [3205, "waste management"], 6420: [3201, "rent of the factory"], 6425: [3205, ""], 6430: [3204, ""], 6435: [3407, "factory kitchen"],
  6440: [2204, "small tools and equipment: moved from operating expenses to direct costs; the profit is the same"],
  7110: [3404, ""], 7115: [3404, ""], 7120: [3304, ""],
  7210: [3401, ""], 7220: [3401, ""], 7230: [3401, ""],
  7310: [3409, ""], 7320: [3402, ""], 7330: [3402, ""], 7340: [3402, ""],
  7410: [3301, ""], 7420: [3302, ""], 7430: [3303, ""], 7440: [3403, "vehicle tracking subscription"],
  7510: [3303, ""], 7520: [3407, ""],
  7610: [3202, ""], 7620: [3202, ""], 7630: [3203, ""],
  3650: [3104, "Fundo de Compensacao (deleted account in QuickBooks)"],
  8000: [3502, "taxes (general)"], 8010: [3501, ""], 8020: [2301, "Retencao na Fonte (income tax withheld): QuickBooks has it as a cost; put on production staff"], 8030: [9201, ""],
  // balance sheet
  1000: [4101, ""], 1100: [4102, ""], 1200: [AR, ""], 1300: [3701, "bad debt (rounding amounts)"], 1500: [5104, ""], 1600: [5102, ""], 1700: [5103, ""],
  2000: [AP, ""], 2200: [4301, "payroll clearing: money paid out for payroll and not yet charged to a cost; kept as other debtors so the profit is the same"],
  2300: [6202, "IVA payable"], 2310: [6202, "IVA paid/received: handled as IVA on the documents"], 2320: [6202, "IVA suspense"],
  2400: [7101, "line of credit / loan: a long-term bank loan (due after a year) in Woodgrain, as the owner decided"], 2410: [6504, "inter-company loans: money borrowed from other companies of the group"],
  3000: [RETAINED, "opening balance equity"], 3030: [8101, ""], 3040: [8102, ""], 3050: [RETAINED, ""],
  UNCAT: [TRANSFERS, "Uncategorized Transaction: kept on the transfers clearing account so Checks shows it"],
};
const PROFILES = {
  "teia-firme": {
    map: TEIA_MAP,
    banks: { 1110: "BANK1", 1120: "BANK2", 1130: "ACC4", 1000: "CASH" },
    bankNames: { BANK1: "BCP - Checking Account", BANK2: "TOTA - Checking Account", ACC4: "BCP - Algarve Group Savings", CASH: "Petty Cash" },
    chartNames: { 4101: "Petty cash", 4102: "BCP: checking account", 4103: "TOTA: checking account", 4104: "BCP: Algarve Group savings account" },
    exportName: "teia-quickbooks",
    opening: [[4102, 1110], [4103, 1120], [4104, 1130], [4101, 1000], [5102, 1600], [5103, 1700], [5104, 1500], [7101, 2400]],
    loanAccount: 7101, // role loan_principal (Banking's default for loan repayments) on the long-term bank loans account
  },
  woodgrain: {
    map: WOODGRAIN_MAP,
    banks: { 1100: "BANK1", 1000: "CASH" },
    bankNames: { BANK1: "Santander - Checking Account", CASH: "Petty Cash" },
    chartNames: { 4101: "Petty cash", 4102: "Santander: checking account" },
    loanAccount: 7101, // the account Banking offers for loan repayments by default (role loan_principal): the long-term bank loans account, as the owner decided
    exportName: "woodgrain-quickbooks",
    staffNames: ["Brenda Pereira Martins", "Tiago Jorge Paulo Canelas", "Maximiliano Gaston Turina", "Wellington Fernando Ferreira Gonçalves"],
    staffAlsoSupplier: { names: ["Brenda Pereira Martins"], accounts: [2201] }, // employee AND subcontractor: her invoices on these accounts stay purchase invoices of her supplier record, the rest are salary // confirmed by the owner on 8 Dec 2026: employees although some bills are subcontractor invoices
    wageExtra: [6230, 6235], // 6230 employee benefits (a meal-card purchase) and 6235 workers' loan / holiday pay are paid to people on the payroll too
    opening: [[4102, 1100], [4101, 1000], [5102, 1600], [5103, 1700], [5104, 1500], [7101, 2400]],
  },
};
const PROFILE = PROFILES[COMPANY];
if (!PROFILE) throw new Error(`No QuickBooks profile for company "${COMPANY}" (known: ${Object.keys(PROFILES).join(", ")}).`);
const ACCOUNT_MAP = PROFILE.map;
const BANKS = PROFILE.banks;
const BANK_ACCOUNT_NAMES = PROFILE.bankNames;
const BANK_CHART_NAMES = PROFILE.chartNames;
const RATES = [0, 0.06, 0.13, 0.23];

// ---------- helpers ----------
const c2 = (x) => Math.round(x * 100) / 100;
const cents = (x) => Math.round(x * 100);
const eur = (x) => x.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const key = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const txt = (v) => (v === undefined || v === null || String(v).trim() === "" ? null : String(v).trim());
const iso = (s) => { const m = /^(\d\d)-(\d\d)-(\d{4})/.exec(String(s)); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };
const qcode = (a) => {
  const s = String(a ?? "").trim();
  const m = /^(\d+)\s*-/.exec(s);
  if (m) return Number(m[1]);
  if (/^uncategorized transaction/i.test(s)) return "UNCAT";
  if (/^long-term investments/i.test(s)) return "LTI";
  return s;
};
const qname = (a) => String(a ?? "").replace(/^\s*\d+\s*-\s*/, "").split(":").pop().trim();
const mapAcct = (c) => (ACCOUNT_MAP[c] ? ACCOUNT_MAP[c][0] : undefined);
const isPL = (c) => (typeof c === "number" && c >= 4000) || c === 36001 || (typeof c === "number" && c === 3035);
const isCounterSkip = (c) => c === AR || c === 1200 || c === 2000 || c === 2310 || c === 2300 || c === 2320 || BANKS[c] !== undefined;
const problems = [];
const flagged = [];
const warn = (m) => problems.push(m);
const note = (group, m) => flagged.push({ group, m });
const lines = [];
const out = (s = "") => { console.log(s); lines.push(s); };

// ---------- read ----------
const J = JSON.parse(fs.readFileSync(path.join(EXPORT_DIR, "journal.json"), "utf8"));
const contactsJson = JSON.parse(fs.readFileSync(path.join(EXPORT_DIR, "contacts.json"), "utf8"));
const txs = [];
for (const t of J) {
  const d = iso(t.date);
  if (!d) continue;
  const L = t.lines.filter((l) => l.acct).map((l) => ({ code: qcode(l.acct), acct: l.acct, amt: c2((Number(l.dr) || 0) - (Number(l.cr) || 0)), memo: txt(l.memo) }));
  txs.push({ row: t.row, d, type: t.type, no: txt(t.no) === null ? null : String(t.no).replace(/\.0$/, "").trim(), name: txt(t.name), L });
}
for (const t of txs) for (const l of t.L) if (mapAcct(l.code) === undefined) warn(`row ${t.row} (${t.d} ${t.type}): QuickBooks account "${l.acct}" has no place in the chart`);
const sumOf = (t, pred) => c2(t.L.filter(pred).reduce((s, l) => s + l.amt, 0));

// ---------- contacts ----------
const parseAddress = (raw) => {
  const ls = String(raw ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!ls.length) return {};
  let zip = null, city = null, country = null, street = ls;
  const zi = ls.findIndex((l) => /\d{4}-\d{3}/.test(l) || /\b\d{4,5}\b/.test(l));
  if (zi >= 0) {
    const m = /(\d{4}-\d{3}|\b\d{4,5}\b)/.exec(ls[zi]);
    zip = m[1];
    city = ls[zi].replace(m[1], "").replace(/\s+/g, " ").trim() || null;
    street = ls.slice(0, zi);
    const rest = ls.slice(zi + 1);
    if (rest.length) country = rest[rest.length - 1];
  } else if (ls.length >= 2) { country = ls[ls.length - 1]; street = ls.slice(0, -1); }
  return { address: street.join(", ") || null, zip, city, country };
};
const phoneOf = (p) => { const m = /(\+?[\d][\d\s]{6,})/.exec(String(p ?? "")); return m ? m[1].trim() : null; };
const customers = new Map();
const suppliers = new Map();
for (const c of contactsJson.customers) customers.set(key(c.name), { name: String(c.name).trim(), ...parseAddress(c.address), telephone: phoneOf(c.phone), email: txt(c.email), contact: txt(c.full_name) });
for (const c of contactsJson.suppliers) suppliers.set(key(c.name), { name: String(c.name).trim(), ...parseAddress(c.address), telephone: phoneOf(c.phone), email: txt(c.email), contact: txt(c.full_name) });
const customerOf = (name, ctx) => {
  const base = String(name ?? "(no name)").split(":")[0].trim();
  if (!customers.has(key(base))) { customers.set(key(base), { name: base }); note("Clients added that were not in the client list", `${base} (${ctx})`); }
  return customers.get(key(base)).name;
};
const supplierOf = (name, ctx) => {
  const base = String(name ?? "(no name)").trim();
  if (!suppliers.has(key(base))) { suppliers.set(key(base), { name: base }); note("Suppliers added that were not in the supplier list", `${base} (${ctx})`); }
  return suppliers.get(key(base)).name;
};
const projects = new Map(); // code -> { code, customer }
const projectOf = (name) => {
  const parts = String(name ?? "").split(":");
  if (parts.length < 2) return null;
  const code = parts.slice(1).join(":").trim();
  if (!code) return null;
  if (!projects.has(key(code))) projects.set(key(code), { code, customer: parts[0].trim() });
  return projects.get(key(code)).code;
};

// ---------- IVA: which standard rate does each line carry? ----------
// nets: the lines' net amounts (signed); iva: the IVA total. Returns the best rate per line and the remaining difference.
function fitRates(nets, iva) {
  const n = nets.length;
  if (n === 0) return { rates: [], err: Math.abs(iva) };
  const eval_ = (rs) => Math.abs(nets.reduce((s, a, i) => s + a * rs[i], 0) - iva);
  let best = null;
  if (n <= 5) {
    const rs = new Array(n).fill(0);
    const rec = (i) => {
      if (i === n) { const e = eval_(rs); if (best === null || e < best.err - 1e-9) best = { rates: [...rs], err: e }; return; }
      for (const r of RATES) { rs[i] = r; rec(i + 1); }
    };
    rec(0);
    return best;
  }
  for (const r of RATES) { const rs = new Array(n).fill(r); const e = eval_(rs); if (best === null || e < best.err) best = { rates: rs, err: e }; }
  for (let pass = 0; pass < 6 && best.err > 0.005; pass++) {
    let improved = false;
    for (let i = 0; i < n; i++) for (const r of RATES) {
      if (r === best.rates[i]) continue;
      const rs = [...best.rates]; rs[i] = r; const e = eval_(rs);
      if (e < best.err - 1e-9) { best = { rates: rs, err: e }; improved = true; }
    }
    if (!improved) break;
  }
  return best;
}
// Lines of a document with their IVA rate. The document total (gross) is always honoured exactly: when the IVA in QuickBooks
// does not fit any standard rate (it was worked out on the total instead of on the net) the standard rate that matches is
// used on the total, and the document is listed.
const ivaProblems = { total: 0, qbIva: 0, appIva: 0, docs: [] };
function rateLines(nets, iva, gross, ctx) {
  const fit = fitRates(nets, iva);
  let rates = fit.rates;
  const netSum = c2(nets.reduce((s, a) => s + a, 0));
  if (fit.err > 0.1) {
    // IVA taken as a percentage of the total?
    const onTotal = RATES.filter((r) => r > 0 && Math.abs(iva - gross * r) <= 0.02);
    if (onTotal.length) rates = nets.map(() => onTotal[0]);
    else if (netSum !== 0) {
      const share = iva / netSum;
      const near = RATES.reduce((a, b) => (Math.abs(b - share) < Math.abs(a - share) ? b : a), 0);
      rates = nets.map(() => near);
    }
    ivaProblems.total++;
    ivaProblems.docs.push(`${ctx}: net ${eur(netSum)}, IVA in QuickBooks ${eur(iva)}, total ${eur(gross)} -> rate ${Math.round(rates[0] * 100)}% on the total`);
  }
  // gross per line: proportional to the net so the lines add up to the total exactly
  const w = nets.map((a, i) => a * (1 + rates[i]));
  const wsum = w.reduce((s, a) => s + a, 0);
  let grossLines;
  if (Math.abs(wsum) < 0.005) grossLines = nets.map((_, i) => (i === 0 ? gross : 0));
  else grossLines = w.map((a) => c2((a * gross) / wsum));
  const diff = c2(gross - grossLines.reduce((s, a) => s + a, 0));
  if (grossLines.length) grossLines[grossLines.length - 1] = c2(grossLines[grossLines.length - 1] + diff);
  const appIva = c2(grossLines.reduce((s, g, i) => s + g - g / (1 + rates[i]), 0));
  ivaProblems.qbIva = c2(ivaProblems.qbIva + iva);
  ivaProblems.appIva = c2(ivaProblems.appIva + appIva);
  return { rates, grossLines };
}

// ---------- documents ----------
const salesDocs = [];
const purchDocs = [];
const bank = []; // bank_transactions rows
const salesByCust = new Map();
const purchBySupp = new Map();
const addDoc = (list, byParty, partyKey, d) => { list.push(d); if (!byParty.has(partyKey)) byParty.set(partyKey, []); byParty.get(partyKey).push(d); };
let skippedIva = 0, skippedZero = 0, openingTxs = 0;
const openingLines = []; // QuickBooks opening journal entries
const shortPays = [];

const bankKeyOf = (t) => { const b = t.L.filter((l) => BANKS[l.code]); return b; };
const nextSeq = (() => { let i = 0; return () => ++i; })();

function salesDocFrom(t, docType) {
  const arAmt = sumOf(t, (l) => l.code === 1200);
  const ivaAmt = -sumOf(t, (l) => l.code === 2310 || l.code === 2300);
  const body = t.L.filter((l) => !isCounterSkip(l.code));
  const nets = body.map((l) => c2(-l.amt));
  const customer = customerOf(t.name, `${t.type} ${t.no}`);
  const { rates, grossLines } = rateLines(nets, ivaAmt, arAmt, `${t.type} ${t.no} ${customer}`);
  const d = { key: `S${nextSeq()}`, number: t.no || `QB-${t.row}`, date: t.d, docType, customer, project: projectOf(t.name), qbRow: t.row, gross: arAmt, credited: 0, allocated: 0, lines: [] };
  body.forEach((l, i) => d.lines.push({ subject: l.memo, account_no: mapAcct(l.code), vat_perc: rates[i], gross: grossLines[i] }));
  if (Math.abs(c2(nets.reduce((s, a) => s + a, 0) + ivaAmt - arAmt)) > 0.015) note("Sales documents where lines + IVA differ from the receivable total", `${t.type} ${t.no} ${customer} ${t.d}: lines ${eur(nets.reduce((s, a) => s + a, 0))} + IVA ${eur(ivaAmt)} vs total ${eur(arAmt)}`);
  addDoc(salesDocs, salesByCust, key(customer), d);
  return d;
}
function purchDocFrom(t, docType, grossOverride) {
  const apAmt = grossOverride ?? -sumOf(t, (l) => l.code === 2000);
  const ivaAmt = sumOf(t, (l) => l.code === 2310);
  const body = t.L.filter((l) => !isCounterSkip(l.code) || l.code === 2300 || l.code === 2320);
  const nets = body.map((l) => l.amt);
  const supplier = supplierOf(t.name, `${t.type} ${t.no}`);
  const { rates, grossLines } = rateLines(nets, ivaAmt, apAmt, `${t.type} ${t.no} ${supplier}`);
  const d = { key: `P${nextSeq()}`, number: t.no || `QB-${t.row}`, date: t.d, docType, supplier, qbRow: t.row, gross: apAmt, credited: 0, allocated: 0, lines: [] };
  body.forEach((l, i) => d.lines.push({ description: l.memo, account_no: mapAcct(l.code), vat_perc: rates[i], amount_inc_vat: grossLines[i] }));
  if (Math.abs(c2(nets.reduce((s, a) => s + a, 0) + ivaAmt - apAmt)) > 0.015) note("Purchase documents where lines + IVA differ from the payable total", `${t.type} ${t.no} ${supplier} ${t.d}: lines ${eur(nets.reduce((s, a) => s + a, 0))} + IVA ${eur(ivaAmt)} vs total ${eur(apAmt)}`);
  addDoc(purchDocs, purchBySupp, key(supplier), d);
  return d;
}

// a direct bank entry (no invoice behind it) per counter line of a transaction
function directRows(t, bankLegs, ctxLabel) {
  const counters = t.L.filter((l) => !BANKS[l.code] && l.code !== 2310 && l.code !== 2300 && l.code !== 2320);
  const iva = sumOf(t, (l) => l.code === 2310 || l.code === 2300 || l.code === 2320);
  const bk = bankLegs[0] ? BANKS[bankLegs[0].code] : null;
  if (!bk) return [];
  if (!counters.length) { // only IVA against the bank (a VAT payment / refund)
    const mv = sumOf(t, (l) => BANKS[l.code]);
    return [{ bank: bk, date: t.d, description: t.memoText, account_no: VAT_SETTLE, in: mv > 0 ? mv : 0, out: mv < 0 ? -mv : 0, kind: "direct", ref: ctxLabel }];
  }
  const nets = counters.map((l) => l.amt);
  const fit = counters.length && iva !== 0 ? fitRates(nets.map((a) => Math.abs(a)), Math.abs(iva)) : { rates: counters.map(() => 0), err: 0 };
  const rows = [];
  const splitId = counters.length > 1 ? crypto.randomUUID() : null;
  const heading = t.name || t.memoText || null;
  counters.forEach((l, i) => {
    const rate = fit.rates[i] ?? 0;
    const vat = iva !== 0 ? c2(Math.abs(l.amt) * rate * (Math.sign(iva) === Math.sign(l.amt) ? 1 : 1)) : 0;
    const outSide = l.amt > 0; // a debit on the counter account = money leaves the bank
    rows.push({ bank: bk, date: t.d, description: splitId ? `${heading ?? t.type}${" — "}${l.memo || qname(l.acct)}` : l.memo || t.memoText || t.name, split: splitId, account_no: mapAcct(l.code), vat_perc: rate, in: outSide ? 0 : Math.abs(l.amt), out: outSide ? Math.abs(l.amt) : 0, inVat: outSide ? 0 : vat, outVat: outSide ? vat : 0, kind: "direct", ref: ctxLabel });
  });
  // any rounding left between the IVA and the rows goes on the first row
  const ivaRows = c2(rows.reduce((s, r) => s + (r.outVat - r.inVat) * 1, 0));
  const target = c2(iva);
  if (counters.length && Math.abs(ivaRows - target) > 0.005 && iva !== 0) {
    const r0 = rows[0];
    const fix = c2(target - ivaRows);
    if (r0.out > 0 || r0.outVat > 0) r0.outVat = c2(r0.outVat + fix); else r0.inVat = c2(r0.inVat - fix);
    if (r0.outVat < 0 || r0.inVat < 0) note("Direct bank entries whose IVA does not fit a standard rate (kept as in QuickBooks)", `${t.d} ${t.type} ${t.name ?? ""} ${t.memoText ?? ""}`);
  }
  return rows;
}

const manualJournal = []; // QuickBooks journal entries that are not openings or IVA
const paymentsToAllocate = []; // { t, party, kind, amount (positive = paid), bank, ref }
for (const t of txs) {
  t.memoText = t.L.map((l) => l.memo).find(Boolean) ?? null;
  const bankLegs = bankKeyOf(t);
  const hasAP = t.L.some((l) => l.code === 2000);
  const hasAR = t.L.some((l) => l.code === 1200);
  switch (t.type) {
    case "Bill": case "Supplier Credit":
      if (bankLegs.length && hasAP && t.L.every((l) => l.code === 2000 || BANKS[l.code])) { // money paid out, recorded as a supplier credit: it is a payment
        note("Supplier credits that are really payments (a bank leg and nothing else): imported as payments", `${t.d} ${t.no} ${t.name}: ${eur(-sumOf(t, (l) => BANKS[l.code]))}`);
        for (const bl of bankLegs) paymentsToAllocate.push({ t, party: key(supplierOf(t.name, `payment ${t.no}`)), kind: "purch", amount: c2(-bl.amt), bank: BANKS[bl.code], ref: t.no });
        break;
      }
      if (!t.name) note("Bills with no supplier name (put under a supplier called (no name))", `${t.d} ${t.no} row ${t.row}`);
      purchDocFrom(t, t.type === "Bill" ? "Invoice" : "Credit Note");
      break;
    case "Invoice":
      salesDocFrom(t, "Invoice");
      break;
    case "Credit Note":
      salesDocFrom(t, "Credit Note");
      break;
    case "Bill Payment (Cheque)": case "Cheque Expense": case "Expense": {
      if (hasAP) {
        const amt = sumOf(t, (l) => l.code === 2000); // debit = paid
        if (Math.abs(amt) < 0.005) { skippedZero++; break; }
        if (!bankLegs.length) { note("Payments with no bank leg (ignored)", `${t.d} ${t.type} ${t.no} ${t.name}`); break; }
        if (Math.abs(c2(amt + bankLegs.reduce((s, b) => s + b.amt, 0))) > 0.005) note("Payments where the bank amount differs from the payable amount (the bank amount was used)", `${t.d} ${t.no} ${t.name}: payable ${eur(amt)}, bank ${eur(-bankLegs.reduce((s, b) => s + b.amt, 0))}`);
        for (const bl of bankLegs) paymentsToAllocate.push({ t, party: key(supplierOf(t.name, `payment ${t.no}`)), kind: "purch", amount: c2(-bl.amt), bank: BANKS[bl.code], ref: t.no });
        break;
      }
      if (!bankLegs.length) { note("Expenses with no bank leg (ignored)", `${t.d} ${t.no} row ${t.row}`); break; }
      const counters = t.L.filter((l) => !BANKS[l.code] && l.code !== 2310);
      const hasPL = counters.some((l) => (typeof l.code === "number" && l.code >= 4000) || l.code === 36001);
      if (t.name && hasPL) {
        const g = -sumOf(t, (l) => BANKS[l.code]);
        const d = purchDocFrom(t, g < 0 ? "Credit Note" : "Invoice", g);
        bank.push({ bank: BANKS[bankLegs[0].code], date: t.d, description: `${d.supplier} ${t.no ?? ""}`.trim(), in: g < 0 ? -g : 0, out: g > 0 ? g : 0, kind: "purchase", purchase_key: d.key, ref: t.type });
      } else {
        if (t.name) note("Expenses kept as direct bank entries (only balance-sheet accounts, no cost)", `${t.d} ${t.no ?? ""} ${t.name}: ${counters.map((l) => `${l.code} ${eur(l.amt)}`).join(", ")}`);
        bank.push(...directRows(t, bankLegs, t.type));
      }
      break;
    }
    case "Payment":
      if (hasAR) {
        const amt = -sumOf(t, (l) => l.code === 1200); // credit = received
        if (Math.abs(amt) < 0.005) { skippedZero++; break; }
        if (Math.abs(c2(amt - bankLegs.reduce((s, b) => s + b.amt, 0))) > 0.005) note("Payments where the bank amount differs from the receivable amount (the bank amount was used)", `${t.d} ${t.no} ${t.name}: receivable ${eur(amt)}, bank ${eur(bankLegs.reduce((s, b) => s + b.amt, 0))}`);
        for (const bl of bankLegs) paymentsToAllocate.push({ t, party: key(customerOf(t.name, `payment ${t.no}`)), kind: "sales", amount: c2(bl.amt), bank: BANKS[bl.code], ref: t.no });
      } else note("Payments with no receivable (ignored)", `${t.d} ${t.no} ${t.name}`);
      break;
    case "Deposit":
      if (t.d === OPENING_DATE && t.L.some((l) => l.code === 3000)) { openingTxs++; openingLines.push(...t.L); }
      else if (hasAP && t.name) { // money received from a supplier: a refund
        const amt = -sumOf(t, (l) => l.code === 2000);
        for (const bl of bankLegs) paymentsToAllocate.push({ t, party: key(supplierOf(t.name, `refund ${t.no}`)), kind: "purch", amount: -Math.abs(bl.amt), bank: BANKS[bl.code], ref: t.no, refund: true });
      } else if (hasAP) {
        bank.push(...directRows({ ...t, L: t.L.map((l) => (l.code === 2000 ? { ...l, code: "AP" } : l)) }, bankLegs, "Deposit").map((r) => ({ ...r, account_no: AP })));
      } else bank.push(...directRows(t, bankLegs, "Deposit"));
      break;
    case "Refund": // money paid back to a client: a direct bank entry on the income account (with the IVA), so the income and the IVA are reduced
      note("Refunds to clients (kept as direct bank entries on the income account)", `${t.d} ${t.no ?? ""} ${t.name}: ${eur(-sumOf(t, (l) => BANKS[l.code]))} ${t.memoText ?? ""}`);
      bank.push(...directRows(t, bankLegs, "Refund"));
      break;
    case "Transfer": {
      const banksOnly = t.L.length === 2 && t.L.every((l) => BANKS[l.code]);
      if (banksOnly) {
        const o = t.L.find((l) => l.amt < 0), i = t.L.find((l) => l.amt > 0);
        if (!o || !i) { warn(`row ${t.row}: a transfer between own accounts with no clear direction`); break; }
        const tid = crypto.randomUUID();
        bank.push({ bank: BANKS[o.code], date: t.d, description: t.memoText, in: 0, out: -o.amt, account_no: TRANSFERS, kind: "transfer", transfer: tid, ref: "Transfer" });
        bank.push({ bank: BANKS[i.code], date: t.d, description: t.memoText, in: i.amt, out: 0, account_no: TRANSFERS, kind: "transfer", transfer: tid, ref: "Transfer" });
      } else bank.push(...directRows(t, bankLegs, "Transfer"));
      break;
    }
    case "Tax Payment":
      if (bankLegs.length) {
        const mv = sumOf(t, (l) => BANKS[l.code]);
        if (Math.abs(mv) < 0.005) { skippedZero++; break; }
        bank.push({ bank: BANKS[bankLegs[0].code], date: t.d, description: t.memoText || "IVA payment", in: mv > 0 ? mv : 0, out: mv < 0 ? -mv : 0, account_no: VAT_SETTLE, kind: "direct", ref: "Tax Payment" });
      } else skippedIva++;
      break;
    case "Tax Adjustment":
      if (bankLegs.length) bank.push(...directRows(t, bankLegs, "Tax Adjustment"));
      else skippedIva++;
      break;
    case "Journal Entry": {
      const pureIva = t.L.every((l) => l.code === 2310 || l.code === 2300 || l.code === 2320);
      if (pureIva) { skippedIva++; break; }
      if (t.d === OPENING_DATE && t.L.some((l) => l.code === 3000)) { openingTxs++; openingLines.push(...t.L); }
      else if (t.d === OPENING_DATE && t.L.some((l) => l.code === 1200)) {
        for (const l of t.L.filter((x) => x.code === 1200)) shortPays.push({ t, amt: l.amt, memo: l.memo });
      } else {
        const unmapped = t.L.filter((l) => mapAcct(l.code) === undefined);
        if (unmapped.length) warn(`row ${t.row} ${t.d}: a manual journal entry with accounts that are not mapped (${unmapped.map((l) => l.code).join(", ")})`);
        else {
          note("Manual journal entries (kept as journal entries)", `${t.d} row ${t.row}: ${t.L.map((l) => `${l.code} ${eur(l.amt)}`).join(", ")}`);
          manualJournal.push({ date: t.d, entry: crypto.randomUUID(), lines: t.L.map((l) => ({ acct: mapAcct(l.code), memo: l.memo || t.memoText, amt: l.amt })) });
        }
      }
      break;
    }
    default:
      warn(`row ${t.row}: unknown transaction type "${t.type}"`);
  }
}

// short-paid invoices from 2022 re-booked on the opening day: each becomes a sales document for the customer of that invoice
for (const sp of shortPays) {
  const ref = /\bFA\s?\d+/i.exec(sp.memo || "")?.[0]?.replace(/\s/g, "");
  const orig = ref ? salesDocs.find((d) => d.number.toLowerCase() === ref.toLowerCase()) : null;
  const customer = orig ? orig.customer : customerOf("Short-paid 2022 invoices (client not known)", "opening");
  const d = { key: `S${nextSeq()}`, number: `${orig ? orig.number : (ref || "QB")}-SP`, date: OPENING_DATE, docType: "Invoice", customer, project: orig ? orig.project : null, qbRow: sp.t.row, gross: sp.amt, credited: 0, allocated: 0, lines: [{ subject: sp.memo, account_no: mapAcct(4010), vat_perc: 0, gross: sp.amt }] };
  addDoc(salesDocs, salesByCust, key(customer), d);
  note("Short-paid 2022 invoices re-booked by QuickBooks on 1 Jan 2023 (each kept as its own sales document" + (orig ? ")" : "; the invoice is not in the data, so the client is not known: tell me whose they are)"), `${d.number} ${customer} ${eur(sp.amt)} (${sp.memo})`);
}

// unique numbers
{
  const seen = new Set();
  for (const d of [...salesDocs].sort((a, b) => a.qbRow - b.qbRow)) {
    let no = d.number; const base = no;
    for (let i = 2; seen.has(no.toLowerCase()); i++) no = `${base}-${i}`;
    if (no !== base) note("Sales invoice numbers that appear twice (made unique)", `${base} -> ${no} (${d.customer} ${d.date})`);
    seen.add(no.toLowerCase()); d.number = no;
  }
  const seenP = new Set();
  for (const d of [...purchDocs].sort((a, b) => a.qbRow - b.qbRow)) {
    let no = d.number; const base = no;
    for (let i = 2; seenP.has(`${key(d.supplier)}|${no.toLowerCase()}`); i++) no = `${base}-${i}`;
    if (no !== base) note("Purchase invoice numbers made unique for the supplier", `${base} -> ${no} (${d.supplier} ${d.date})`);
    seenP.add(`${key(d.supplier)}|${no.toLowerCase()}`); d.number = no;
  }
}
// documents that were paid at once (Expense) count as paid from the start
for (const b of bank) if (b.purchase_key) { const d = purchDocs.find((x) => x.key === b.purchase_key); if (d) d.allocated = c2(d.allocated + b.out - b.in); }

// ---------- credit notes: applied to the oldest invoice of the same party that can take them ----------
const applyCredits = (docs, byParty, label) => {
  let linked = 0, alone = 0;
  for (const cn of docs.filter((d) => d.docType === "Credit Note")) {
    const pool = (byParty.get(key(cn.customer ?? cn.supplier)) || []).filter((d) => d.docType === "Invoice" && d.date <= cn.date && c2(d.gross - d.credited - d.allocated) >= Math.abs(cn.gross) - 0.005);
    const exact = pool.find((d) => Math.abs(d.gross - Math.abs(cn.gross)) < 0.005) || pool[0];
    if (exact) { cn.creditFor = exact.key; exact.credited = c2(exact.credited + Math.abs(cn.gross)); linked++; }
    else { alone++; note(`${label} credit notes not applied to an invoice (no invoice of that party can take them)`, `${cn.number} ${cn.customer ?? cn.supplier} ${cn.date} ${eur(cn.gross)}`); }
  }
  return [linked, alone];
};
const [cnS, cnSa] = applyCredits(salesDocs, salesByCust, "Sales");
const [cnP, cnPa] = applyCredits(purchDocs, purchBySupp, "Purchase");

// ---------- payments -> documents ----------
const openOf = (d) => c2(d.gross - d.credited - d.allocated);
const methods = { reference: 0, exactAmount: 0, oldestFirst: 0, overpaid: 0, noDocs: 0, refund: 0 };
paymentsToAllocate.sort((a, b) => (a.t.d < b.t.d ? -1 : a.t.d > b.t.d ? 1 : a.t.row - b.t.row));
for (const p of paymentsToAllocate) {
  const pool = (p.kind === "purch" ? purchBySupp : salesByCust).get(p.party) || [];
  const inv = pool.filter((d) => d.docType === "Invoice");
  const base = `${(p.kind === "purch" ? purchDocs : salesDocs).find((d) => key(d.supplier ?? d.customer) === p.party)?.[p.kind === "purch" ? "supplier" : "customer"] ?? ""} ${p.ref ?? ""}`.trim();
  const mk = (doc, amt, parts) => ({ bank: p.bank, date: p.t.d, description: parts > 1 ? `${base}${" — "}${doc.number}` : base, kind: p.kind === "purch" ? "purchase" : "sales", [p.kind === "purch" ? "purchase_key" : "sales_key"]: doc.key, in: p.kind === "purch" ? (p.refund ? amt : 0) : amt, out: p.kind === "purch" ? (p.refund ? 0 : amt) : 0, ref: p.t.type });
  if (p.refund) { // money back from a supplier: against the latest invoice that was paid at least this much
    const A = Math.abs(p.amount);
    const cand = [...inv].reverse().find((d) => d.date <= p.t.d && d.allocated >= A - 0.005) || [...inv].reverse().find((d) => d.allocated >= A - 0.005) || inv[inv.length - 1];
    if (cand) { cand.allocated = c2(cand.allocated - A); bank.push(mk(cand, A, 1)); methods.refund++; }
    else { bank.push({ bank: p.bank, date: p.t.d, description: base, in: A, out: 0, account_no: AP, kind: "direct", ref: p.t.type, party: p.party }); methods.noDocs++; note("Payments with no document to settle (kept as a direct entry on the Suppliers account)", `${p.t.d} ${base} ${eur(A)}`); }
    continue;
  }
  let remaining = c2(p.amount);
  if (remaining < 0) { // a payment reversed: back to the latest paid invoice
    const A = -remaining;
    const cand = [...inv].reverse().find((d) => d.allocated >= A - 0.005) || inv[inv.length - 1];
    if (cand) { cand.allocated = c2(cand.allocated - A); const r = mk(cand, A, 1); if (p.kind === "purch") { r.in = A; r.out = 0; } else { r.in = 0; r.out = A; } bank.push(r); }
    else warn(`${p.t.d} ${base}: a negative payment with no invoice to put it on`);
    continue;
  }
  const parts = [];
  const take = (doc, how) => { const amt = Math.min(remaining, openOf(doc)); if (amt <= 0.004) return; doc.allocated = c2(doc.allocated + amt); remaining = c2(remaining - amt); parts.push({ doc, amt }); methods[how]++; };
  const refs = String(p.ref ?? "").replace(/^\s*PAG(?:AMENTO)?\s*/i, "").split(/[\s,;+/&]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (/^\s*pag/i.test(String(p.ref ?? "")) || refs.length) for (const r of refs) { const d = inv.find((x) => x.number.toLowerCase() === r && openOf(x) > 0.004 && !parts.some((q) => q.doc === x)); if (d && remaining > 0.004) take(d, "reference"); }
  if (remaining > 0.004) { const d = inv.find((x) => Math.abs(openOf(x) - remaining) < 0.005 && x.date <= p.t.d) || inv.find((x) => Math.abs(openOf(x) - remaining) < 0.005); if (d) take(d, "exactAmount"); }
  if (remaining > 0.004) for (const d of inv.filter((x) => x.date <= p.t.d && openOf(x) > 0.004)) { if (remaining <= 0.004) break; take(d, "oldestFirst"); }
  if (remaining > 0.004) for (const d of inv.filter((x) => x.date > p.t.d && openOf(x) > 0.004)) { if (remaining <= 0.004) break; take(d, "oldestFirst"); }
  if (remaining > 0.004) { // more than all the invoices: the rest goes on the last invoice (it ends up overpaid) or, with none, a direct entry
    const last = parts.length ? parts[parts.length - 1].doc : inv[inv.length - 1];
    if (last) { last.allocated = c2(last.allocated + remaining); if (parts.length && parts[parts.length - 1].doc === last) parts[parts.length - 1].amt = c2(parts[parts.length - 1].amt + remaining); else parts.push({ doc: last, amt: remaining }); methods.overpaid++; note(`Payments larger than the ${p.kind === "purch" ? "supplier's" : "client's"} open invoices (the rest put on the last invoice, which ends up overpaid)`, `${p.t.d} ${base} ${eur(p.amount)}: ${eur(remaining)} over`); }
    else { bank.push({ bank: p.bank, date: p.t.d, description: base, in: p.kind === "sales" ? remaining : 0, out: p.kind === "purch" ? remaining : 0, account_no: p.kind === "purch" ? AP : AR, kind: "direct", ref: p.t.type, party: p.party }); methods.noDocs++; note("Payments with no document to settle (kept as a direct entry on the Suppliers / Clients account)", `${p.t.d} ${base} ${eur(remaining)}`); }
  }
  if (parts.length === 1) bank.push(mk(parts[0].doc, parts[0].amt, 1));
  else if (parts.length > 1) { const sid = crypto.randomUUID(); for (const q of parts) bank.push({ ...mk(q.doc, q.amt, parts.length), split: sid }); }
}

// ---------- staff: suppliers that only carry salary bills become employees ----------
// A supplier whose every bill is on the salary accounts (6205 / 6206) is a person on the payroll. Their salary invoices are not
// imported; each payment becomes an employee payment (a bank entry on the cost account with the employee named, which is how
// Employees > Pay works in the app). Cost is then counted when paid; what was invoiced and is still unpaid at the end of the
// data is booked as salaries payable by one dated journal entry, so no cost is lost. The report shows the cost per year both ways.
const WAGE_CODES = new Set([6205, 6206]);
const WAGE_EXTRA = new Set(PROFILE.wageExtra || []); // allowed on a person's bills as well, but a supplier with only these is not staff
const normName = (x) => String(x).replace(/\s*\(deleted\)\s*$/i, "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const staffSupp = new Map();
for (const t of txs) {
  if (!t.name || !["Bill", "Supplier Credit", "Expense", "Cheque Expense"].includes(t.type)) continue;
  const e = staffSupp.get(key(t.name)) || { ok: true, bills: 0, wage: false };
  for (const l of t.L) { if (isCounterSkip(l.code) && l.code !== 2300 && l.code !== 2320) continue; if (WAGE_CODES.has(l.code)) e.wage = true; else if (!WAGE_EXTRA.has(l.code)) e.ok = false; }
  if (t.type === "Bill") e.bills++;
  staffSupp.set(key(t.name), e);
}
const STAFF_FORCED = new Set((PROFILE.staffNames || []).map((n) => normName(n))); // people the owner confirmed are employees although a few of their bills are on other accounts
const staffKeys = new Set([...staffSupp.entries()].filter(([k, e]) => (e.ok || STAFF_FORCED.has(normName(k))) && e.wage && e.bills > 0).map(([k]) => k));
const employees = new Map(); // normalised name -> employee
const empOfSupplier = new Map();
for (const k of staffKeys) {
  const sup = suppliers.get(k);
  const clean = String(sup?.name ?? k).replace(/\s*\(deleted\)\s*$/i, "").trim();
  const nk = normName(clean);
  if (!employees.has(nk)) employees.set(nk, { key: nk, name: clean, contact: sup, docs: [], rows: [], accts: {}, first: null, last: null });
  else if (/\(deleted\)/i.test(employees.get(nk).name)) employees.get(nk).name = clean;
  empOfSupplier.set(k, employees.get(nk));
}
const DUAL = new Set(((PROFILE.staffAlsoSupplier || {}).names || []).map((n) => normName(n)));
const DUAL_ACCTS = new Set((PROFILE.staffAlsoSupplier || {}).accounts || []);
const isDual = (k) => DUAL.has(normName(k));
const keepAsSupplierDoc = (d) => isDual(d.supplier) && d.lines.some((l) => DUAL_ACCTS.has(l.account_no)); // a subcontractor invoice of a person who is also an employee
const staffDocs = purchDocs.filter((d) => staffKeys.has(key(d.supplier)) && !keepAsSupplierDoc(d));
for (const d of staffDocs) {
  const e = empOfSupplier.get(key(d.supplier));
  e.docs.push(d);
  for (const l of d.lines) e.accts[l.account_no] = (e.accts[l.account_no] || 0) + Math.abs(l.amount_inc_vat);
  if (!e.first || d.date < e.first) e.first = d.date;
  if (!e.last || d.date > e.last) e.last = d.date;
}
const primaryAcct = (e) => Number(Object.entries(e.accts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 3102);
const staffByYear = { invoiced: {}, paid: {} };
for (const d of staffDocs) { const y = d.date.slice(0, 4); staffByYear.invoiced[y] = c2((staffByYear.invoiced[y] || 0) + d.gross); }
const docOwner = new Map(staffDocs.map((d) => [d.key, d]));
let staffPayments = 0;
for (const b of bank) {
  const d = b.purchase_key ? docOwner.get(b.purchase_key) : null;
  const e = b.purchase_key ? (d ? empOfSupplier.get(key(d.supplier)) : null) : b.party && staffKeys.has(b.party) ? empOfSupplier.get(b.party) : null;
  if (!e) continue;
  const acct = d && d.lines[0] ? d.lines.slice().sort((x, y) => Math.abs(y.amount_inc_vat) - Math.abs(x.amount_inc_vat))[0].account_no : primaryAcct(e);
  b.employee = e.key; b.account_no = acct; b.purchase_key = null; b.kind = "employee"; b.vat_perc = 0;
  e.rows.push(b); staffPayments++;
  const y = b.date.slice(0, 4); staffByYear.paid[y] = c2((staffByYear.paid[y] || 0) + b.out - b.in);
  if (!e.last || b.date > e.last) e.last = b.date;
  if (!e.first || b.date < e.first) e.first = b.date;
}
const staffJournal = []; // salaries invoiced and not paid by the end of the data
let accrued = 0, advanced = 0;
for (const e of employees.values()) {
  const invoiced = c2(e.docs.reduce((s, d) => s + d.gross, 0));
  const paid = c2(e.rows.reduce((s, b) => s + b.out - b.in, 0));
  e.open = c2(invoiced - paid);
  const lastDoc = e.docs.map((d) => d.date).sort().slice(-1)[0] ?? e.last;
  if (e.open > 0.005) { accrued = c2(accrued + e.open); staffJournal.push({ emp: e.key, date: lastDoc, acct: primaryAcct(e), amount: e.open, entry: crypto.randomUUID(), name: e.name }); }
  else if (e.open < -0.005) { advanced = c2(advanced - e.open); note("Employees paid more than they were invoiced (counted as cost when paid)", `${e.name}: invoiced ${eur(invoiced)}, paid ${eur(paid)}`); }
  e.cost_type = (e.accts[2301] || 0) > (e.accts[3102] || 0) ? "direct" : "office";
}
{
  const staffSet = new Set(staffDocs.map((d) => d.key));
  for (let i = purchDocs.length - 1; i >= 0; i--) if (staffSet.has(purchDocs[i].key)) purchDocs.splice(i, 1);
  for (const k of staffKeys) if (!isDual(k)) { purchBySupp.delete(k); suppliers.delete(k); }
}

// ---------- opening balances (1 Jan 2023) ----------
const sumCode = (code) => c2(openingLines.filter((l) => l.code === code).reduce((s, l) => s + l.amt, 0));
const grossIfBefore = (docs, before) => docs.filter((d) => d.date < before);
const paidBefore = (docs, before) => { const m = new Map(); for (const b of bank) { const k = b.purchase_key ?? b.sales_key; if (k && b.date < before) m.set(k, (m.get(k) || 0) + (b.purchase_key ? b.out - b.in : b.in - b.out)); } return m; };
const paidP = paidBefore(purchDocs, OPENING_DATE);
const paidS = paidBefore(salesDocs, OPENING_DATE);
const arOpen = c2(grossIfBefore(salesDocs, OPENING_DATE).reduce((s, d) => s + d.gross - (paidS.get(d.key) || 0) - (d.docType === "Credit Note" ? 0 : 0), 0));
const apOpen = c2(grossIfBefore(purchDocs, OPENING_DATE).reduce((s, d) => s + d.gross - (paidP.get(d.key) || 0), 0));
// IVA owed to / by the State on the opening day: the documents before it are not counted by the app, so what QuickBooks'
// IVA accounts (2300, 2310, 2320) held at the end of the day before is carried in as a balance (debit = recoverable)
const IVA_CODES = [2300, 2310, 2320];
const ivaOpen = c2(txs.filter((t) => t.d < OPENING_DATE).reduce((s, t) => s + t.L.filter((l) => IVA_CODES.includes(l.code)).reduce((a, l) => a + l.amt, 0), 0)
  + openingLines.filter((l) => IVA_CODES.includes(l.code)).reduce((s, l) => s + l.amt, 0));
const openingSet = [
  ...PROFILE.opening.map(([acct, code]) => [acct, sumCode(code)]),
  [AR, arOpen], [AP, -apOpen],
  [ivaOpen >= 0 ? 4302 : 6201, ivaOpen],
].filter(([, v]) => Math.abs(v) >= 0.005);
const openDr = c2(openingSet.reduce((s, [, v]) => s + (v > 0 ? v : 0), 0));
const openCr = c2(openingSet.reduce((s, [, v]) => s + (v < 0 ? -v : 0), 0));
const equityOpen = c2(openDr - openCr); // retained earnings takes the other side
const openingBank = Object.fromEntries(Object.entries(BANKS).map(([code, k]) => [k, sumCode(Number(code))]));

// ---------- checks against QuickBooks' own journal ----------
const qbBal = (code) => c2(txs.reduce((s, t) => s + t.L.filter((l) => l.code === code).reduce((a, l) => a + l.amt, 0), 0));
const bankBalance = (k) => c2(openingBank[k] + bank.filter((b) => b.bank === k).reduce((s, b) => s + (b.in || 0) + (b.inVat || 0) - (b.out || 0) - (b.outVat || 0), 0));
const expectedBank = Object.fromEntries(Object.entries(BANKS).map(([code, k]) => [k, qbBal(Number(code))]));
// the opening day's own entries are in both; so are all the transactions

// ---------- report ----------
out(`Company: ${COMPANY}   (QuickBooks, ${txs[0] && txs.map((t) => t.d).sort()[0]} to ${txs.map((t) => t.d).sort().slice(-1)[0]})`);
out(`QuickBooks transactions read: ${txs.length}   ${JSON.stringify(txs.reduce((m, t) => ((m[t.type] = (m[t.type] || 0) + 1), m), {}))}`);
out(`Clients ${customers.size}   Suppliers ${suppliers.size}   Projects (jobs after the ':' in client names) ${projects.size}`);
out(`Sales documents ${salesDocs.length} (credit notes ${salesDocs.filter((d) => d.docType === "Credit Note").length}; applied to an invoice ${cnS}, not applied ${cnSa})`);
out(`Purchase documents ${purchDocs.length} (credit notes ${purchDocs.filter((d) => d.docType === "Credit Note").length}; applied ${cnP}, not applied ${cnPa})`);
const kinds = bank.reduce((m, b) => ((m[b.kind] = (m[b.kind] || 0) + 1), m), {});
out(`Bank entries ${bank.length}   ${JSON.stringify(kinds)}   splits: ${new Set(bank.filter((b) => b.split).map((b) => b.split)).size}`);
out(`Payments linked to documents by: ${JSON.stringify(methods)}`);
out(`Not imported: QuickBooks' own IVA journal entries ${skippedIva}; zero-amount payments ${skippedZero}; opening-balance entries ${openingTxs} (used as the opening)`);
out(`Staff: ${employees.size} employees made from ${staffKeys.size} suppliers that only carry salary bills (${staffDocs.length} salary invoices not imported; ${staffPayments} payments became employee payments)`);
out("  Salary cost per year: invoiced (QuickBooks, by invoice date) against paid (the app counts it when paid)");
for (const y of [...new Set([...Object.keys(staffByYear.invoiced), ...Object.keys(staffByYear.paid)])].sort()) out(`    ${y}  invoiced ${eur(staffByYear.invoiced[y] || 0).padStart(13)}   paid ${eur(staffByYear.paid[y] || 0).padStart(13)}   shift ${eur(c2((staffByYear.paid[y] || 0) - (staffByYear.invoiced[y] || 0))).padStart(12)}`);
{
  const staffIva = c2(staffDocs.reduce((s, d) => s + d.lines.reduce((a, l) => a + l.amount_inc_vat - l.amount_inc_vat / (1 + l.vat_perc), 0), 0));
  out(`  IVA on the salary invoices that are not imported: ${eur(staffIva)} (employee payments carry no IVA, so this is not recoverable in the app)`);
}
out(`  Invoiced and still unpaid at the end of the data: ${eur(accrued)} (booked as salaries payable, ${staffJournal.length} journal entries); paid beyond what was invoiced: ${eur(advanced)}`);
out("");
out("Account mapping (every QuickBooks account used, with its lines and net total; 'Debit' positive):");
{
  const byCode = new Map();
  for (const t of txs) for (const l of t.L) { const e = byCode.get(l.code) || { name: qname(l.acct), n: 0, net: 0 }; e.n++; e.net = c2(e.net + l.amt); byCode.set(l.code, e); }
  const arr = [...byCode.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), undefined, { numeric: true }));
  for (const [c, e] of arr) { const m = ACCOUNT_MAP[c]; out(`  ${String(c).padEnd(6)} ${e.name.slice(0, 40).padEnd(40)} ${String(e.n).padStart(6)} ${eur(e.net).padStart(15)}  ->  ${m ? m[0] : "?"}${m && m[1] ? "  (" + m[1] + ")" : ""}`); }
}
out("");
out(`Opening ${OPENING_DATE}: ${openingSet.map(([a, v]) => `${a} ${eur(v)}`).join(", ")}; retained earnings (balancing) ${eur(-equityOpen)}`);
out(`  Clients ${eur(arOpen)} and Suppliers ${eur(apOpen)} are worked out from the documents dated before ${OPENING_DATE} less what was paid before then`);
out("");
out("Balances after the last entry: this import against QuickBooks' own ledger");
for (const k of Object.values(BANKS)) { const a = bankBalance(k), b = expectedBank[k]; out(`  ${BANK_ACCOUNT_NAMES[k].padEnd(34)} import ${eur(a).padStart(14)}   QuickBooks ${eur(b).padStart(14)} ${Math.abs(a - b) > 0.005 ? "  <-- DIFFERENT" : ""}`); if (Math.abs(a - b) > 0.005) warn(`${BANK_ACCOUNT_NAMES[k]}: import ${eur(a)} against QuickBooks ${eur(b)}`); }
if (process.env.DEBUG_BANK) {
  const qbBy = {}, myBy = {};
  for (const t of txs) { const v = c2(t.L.filter((l) => l.code === 1120).reduce((a, l) => a + l.amt, 0)); if (v) qbBy[t.type] = c2((qbBy[t.type] || 0) + v); }
  for (const b of bank) if (b.bank === "BANK2") myBy[b.ref] = c2((myBy[b.ref] || 0) + b.in + (b.inVat || 0) - b.out - (b.outVat || 0));
  console.log("DEBUG BANK2 QB by type", JSON.stringify(qbBy)); console.log("DEBUG BANK2 import by type", JSON.stringify(myBy));
}
const arEnd = c2(salesDocs.reduce((s, d) => s + d.gross, 0) - bank.filter((b) => b.sales_key).reduce((s, b) => s + b.in - b.out, 0) - bank.filter((b) => b.account_no === AR).reduce((s, b) => s + b.in - b.out, 0));
const apEnd = c2(purchDocs.reduce((s, d) => s + d.gross, 0) - bank.filter((b) => b.purchase_key).reduce((s, b) => s + b.out - b.in, 0) - bank.filter((b) => b.account_no === AP).reduce((s, b) => s + b.out - b.in, 0));
out(`  Clients owe (documents less payments)    import ${eur(arEnd).padStart(14)}   QuickBooks ${eur(qbBal(1200)).padStart(14)}`);
out(`  Suppliers owed (staff no longer suppliers) import ${eur(apEnd).padStart(14)}   QuickBooks ${eur(-qbBal(2000)).padStart(14)}   (staff: unpaid salaries ${eur(accrued)}, paid beyond invoices ${eur(advanced)}; import + unpaid - advances = ${eur(c2(apEnd + accrued - advanced))})`);
out(`  IVA on documents: the app will show ${eur(ivaProblems.appIva)} against QuickBooks' ${eur(ivaProblems.qbIva)} (difference ${eur(c2(ivaProblems.qbIva - ivaProblems.appIva))}: ${ivaProblems.total} documents where QuickBooks' IVA does not fit a standard rate)`);
out("");
out("Result by year (net of IVA): QuickBooks (mapped to this chart) against what the import will show");
{
  const qb = {}, mine = {};
  const grp = (no) => (no >= 1000 && no < 2000 ? "income" : no >= 2000 && no < 3000 ? "cost" : no >= 3000 && no < 4000 ? "expenses" : no >= 9000 ? "financing" : null);
  const add = (o, y, g, v) => { if (!g) return; (o[y] ||= { income: 0, cost: 0, expenses: 0, financing: 0 })[g] += v; };
  for (const t of txs) { if (t.d < OPENING_DATE) continue; if (t.type === "Journal Entry" && t.d === OPENING_DATE) continue; for (const l of t.L) { const m = mapAcct(l.code); if (typeof l.code === "number" && l.code >= 4000 || l.code === 36001 || l.code === 3035) add(qb, t.d.slice(0, 4), grp(m), grp(m) === "income" ? -l.amt : l.amt); } }
  for (const d of salesDocs) { if (d.date < OPENING_DATE) continue; for (const l of d.lines) add(mine, d.date.slice(0, 4), grp(l.account_no), l.gross / (1 + l.vat_perc)); }
  for (const d of purchDocs) { if (d.date < OPENING_DATE) continue; for (const l of d.lines) add(mine, d.date.slice(0, 4), grp(l.account_no), grp(l.account_no) === "income" ? -l.amount_inc_vat / (1 + l.vat_perc) : l.amount_inc_vat / (1 + l.vat_perc)); }
  for (const b of bank) { if (b.kind !== "direct" || b.date < OPENING_DATE) continue; const g = grp(b.account_no); if (!g) continue; const net = g === "income" ? b.in - b.out : b.out - b.in; add(mine, b.date.slice(0, 4), g, net); }
  if (process.env.DEBUG_ACCT) {
    const qa = {}, ma = {};
    const addA = (o, y, no, v) => { o[`${y} ${no}`] = (o[`${y} ${no}`] || 0) + v; };
    for (const t of txs) { if (t.d < OPENING_DATE || (t.type === "Journal Entry" && t.d === OPENING_DATE)) continue; for (const l of t.L) { if ((typeof l.code === "number" && l.code >= 4000) || l.code === 36001) addA(qa, t.d.slice(0, 4), mapAcct(l.code), grp(mapAcct(l.code)) === "income" ? -l.amt : l.amt); } }
    for (const d of salesDocs) { if (d.date < OPENING_DATE) continue; for (const l of d.lines) addA(ma, d.date.slice(0, 4), l.account_no, l.gross / (1 + l.vat_perc)); }
    for (const d of purchDocs) { if (d.date < OPENING_DATE) continue; for (const l of d.lines) addA(ma, d.date.slice(0, 4), l.account_no, grp(l.account_no) === "income" ? -l.amount_inc_vat / (1 + l.vat_perc) : l.amount_inc_vat / (1 + l.vat_perc)); }
    for (const b of bank) { if (b.kind !== "direct" || b.date < OPENING_DATE || !grp(b.account_no)) continue; addA(ma, b.date.slice(0, 4), b.account_no, grp(b.account_no) === "income" ? b.in - b.out : b.out - b.in); }
    for (const k of new Set([...Object.keys(qa), ...Object.keys(ma)])) { const df = (ma[k] || 0) - (qa[k] || 0); if (Math.abs(df) > 1) console.log("DEBUG diff", k, "import", eur(ma[k] || 0), "QB", eur(qa[k] || 0), "diff", eur(df)); }
  }
  for (const b of bank) { if (b.kind !== "employee" || b.date < OPENING_DATE) continue; add(mine, b.date.slice(0, 4), grp(b.account_no), b.out - b.in); }
  for (const j of staffJournal) { if (j.date < OPENING_DATE) continue; add(mine, j.date.slice(0, 4), grp(j.acct), j.amount); }
  const res = (o) => o.income - o.cost - o.expenses - o.financing;
  for (const y of Object.keys(qb).sort()) { const a = qb[y], b = mine[y] || { income: 0, cost: 0, expenses: 0, financing: 0 }; out(`  ${y}  QuickBooks: income ${eur(a.income).padStart(13)} costs ${eur(a.cost).padStart(13)} expenses ${eur(a.expenses).padStart(12)} financing ${eur(a.financing).padStart(10)} result ${eur(res(a)).padStart(13)}`); out(`        import:     income ${eur(b.income).padStart(13)} costs ${eur(b.cost).padStart(13)} expenses ${eur(b.expenses).padStart(12)} financing ${eur(b.financing).padStart(10)} result ${eur(res(b)).padStart(13)}`); }
}
const groups = {};
for (const f of flagged) (groups[f.group] ||= []).push(f.m);
if (ivaProblems.docs.length) groups[`IVA in QuickBooks does not fit a standard rate on the net: the standard rate was used on the document total (total difference in IVA ${eur(c2(ivaProblems.qbIva - ivaProblems.appIva))})`] = ivaProblems.docs;
out("");
out("Things to look at (the import does not hide or guess any of them):");
for (const [g, items] of Object.entries(groups)) { out(`\n* ${g}: ${items.length}`); for (const m of items.slice(0, 12)) out("    " + m); if (items.length > 12) out(`    ... and ${items.length - 12} more (all are in import-report.txt)`); }
{
  let np = 0, ns = 0, nover = 0;
  for (const d of purchDocs) if (d.docType === "Invoice") { const o = openOf(d); if (o > 0.02) np++; else if (o < -0.02) nover++; }
  for (const d of salesDocs) if (d.docType === "Invoice" && openOf(d) > 0.02) ns++;
  out(`\nOpen at the end: purchase invoices ${np} (overpaid ${nover}), sales invoices ${ns}`);
}
if (problems.length) { out(`\n${problems.length} problem(s) that stop the import:`); for (const p of problems.slice(0, 40)) out("  - " + p); }
fs.mkdirSync(EXPORT_DIR, { recursive: true });
const full = [...lines];
for (const [g, items] of Object.entries(groups)) { full.push(`\n* ${g}: ${items.length}`); for (const m of items) full.push("    " + m); }
fs.writeFileSync(path.join(EXPORT_DIR, "import-report.txt"), full.join("\n") + "\n");

if (!APPLY) { console.log("\nDry run: nothing written. Add --apply to import."); process.exit(problems.length ? 1 : 0); }
if (problems.length) { console.log("\nNot importing while there are problems."); process.exit(1); }

// ---------- write ----------
const DB_DIR = path.join(DATA_DIR, "companies", COMPANY, "db");
if (!fs.existsSync(DB_DIR)) throw new Error(`No database for company "${COMPANY}" at ${DB_DIR}.`);
const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;
const q = async (sql, p = []) => (await db.query(sql, p)).rows;
await db.transaction(async (tx) => {
  const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
  for (const t of ["bank_statement_lines", "bank_statements", "bank_transaction_property", "bank_transactions", "sales_invoice_lines", "sales_invoices", "purchase_invoice_lines", "purchase_invoices", "journal_entries", "opening_balances", "projects", "customers", "suppliers", "employees", "products_services"]) await Q(`DELETE FROM ${t}`);
  const known = new Set((await Q("SELECT account_no FROM accounts")).map((r) => r.account_no));
  for (const need of new Set([...Object.values(ACCOUNT_MAP).map((m) => m[0]), 4101, 4102, 4103, 4104, 5102, 5103, 5104, 6501, RETAINED])) if (!known.has(need)) throw new Error(`Account ${need} is missing from the chart.`);
  for (const [no, name] of Object.entries(BANK_CHART_NAMES)) await Q("UPDATE accounts SET name = $2 WHERE account_no = $1", [Number(no), name]);
  if (PROFILE.loanAccount) { await Q("UPDATE accounts SET role = NULL WHERE role = 'loan_principal'"); await Q("UPDATE accounts SET role = 'loan_principal' WHERE account_no = $1", [PROFILE.loanAccount]); }
  for (const [k, name] of Object.entries(BANK_ACCOUNT_NAMES)) await Q("UPDATE bank_accounts SET name = $2 WHERE key = $1", [k, name]);
  const bankId = Object.fromEntries((await Q("SELECT id, key FROM bank_accounts")).map((r) => [r.key, r.id]));
  for (const k of Object.keys(BANK_ACCOUNT_NAMES)) if (!bankId[k]) throw new Error(`The company has no bank account ${k}.`);
  const custId = new Map(), suppId = new Map(), projId = new Map();
  const cIns = (t, c) => Q(`INSERT INTO ${t} (name, address, zip, city, country, contact, telephone, email) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [c.name, c.address ?? null, c.zip ?? null, c.city ?? null, c.country ?? null, c.contact ?? null, c.telephone ?? null, c.email ?? null]);
  for (const c of customers.values()) custId.set(key(c.name), (await cIns("customers", c))[0].id);
  for (const c of suppliers.values()) suppId.set(key(c.name), (await cIns("suppliers", c))[0].id);
  for (const p of projects.values()) projId.set(p.code, (await Q("INSERT INTO projects (code, name, owner_customer_id) VALUES ($1,$2,$3) RETURNING id", [p.code, p.code, custId.get(key(p.customer)) ?? null]))[0].id);
  const empId = new Map();
  for (const e of employees.values()) {
    const c = e.contact || {};
    const lastAct = e.last ?? e.first;
    const inactive = lastAct < "2026-09-01";
    empId.set(e.key, (await Q("INSERT INTO employees (name, address, zip, city, country, telephone, email, start_date, end_date, status, cost_type) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id", [e.name, c.address ?? null, c.zip ?? null, c.city ?? null, c.country ?? null, c.telephone ?? null, c.email ?? null, e.first ?? null, inactive ? lastAct : null, inactive ? "Inactive" : "Active", e.cost_type]))[0].id);
  }
  const salesId = new Map(), purchId = new Map();
  for (const d of salesDocs) {
    const id = (await Q("INSERT INTO sales_invoices (invoice_number, date, doc_type, customer_id, sales_id) VALUES ($1,$2,$3,$4,$5) RETURNING id", [d.number, d.date, d.docType, custId.get(key(d.customer)), `QB-${d.qbRow}`]))[0].id;
    salesId.set(d.key, id);
    let ln = 1;
    for (const l of d.lines) await Q("INSERT INTO sales_invoice_lines (sales_invoice_id, line_no, subject, quantity, price_ex_vat, vat_perc, discount_perc, account_no, project_id) VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8)", [id, ln++, l.subject, l.gross < 0 ? -1 : 1, Math.abs(l.gross) / (1 + l.vat_perc), l.vat_perc, l.account_no, d.project ? projId.get(d.project) : null]);
  }
  for (const d of purchDocs) {
    const id = (await Q("INSERT INTO purchase_invoices (invoice_number, date, supplier_id, doc_type) VALUES ($1,$2,$3,$4) RETURNING id", [d.number, d.date, suppId.get(key(d.supplier)), d.docType]))[0].id;
    purchId.set(d.key, id);
    let ln = 1;
    for (const l of d.lines) await Q("INSERT INTO purchase_invoice_lines (purchase_invoice_id, line_no, description, account_no, vat_perc, amount_inc_vat) VALUES ($1,$2,$3,$4,$5,$6)", [id, ln++, l.description, l.account_no, l.vat_perc, l.amount_inc_vat]);
  }
  for (const d of salesDocs) if (d.creditFor) await Q("UPDATE sales_invoices SET credit_for_invoice_id = $1 WHERE id = $2", [salesId.get(d.creditFor), salesId.get(d.key)]);
  for (const d of purchDocs) if (d.creditFor) await Q("UPDATE purchase_invoices SET credit_for_invoice_id = $1 WHERE id = $2", [purchId.get(d.creditFor), purchId.get(d.key)]);
  for (const b of bank)
    await Q(
      "INSERT INTO bank_transactions (bank_account_id, payment_date, description, sales_invoice_id, purchase_invoice_id, account_no, vat_perc, in_amount, in_vat, out_amount, out_vat, transfer_id, split_id, employee_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)",
      [bankId[b.bank], b.date, b.description ?? null, b.sales_key ? salesId.get(b.sales_key) : null, b.purchase_key ? purchId.get(b.purchase_key) : null, b.account_no ?? null, b.vat_perc ?? null, b.in || 0, b.inVat || 0, b.out || 0, b.outVat || 0, b.transfer ?? null, b.split ?? null, b.employee ? empId.get(b.employee) : null]
    );
  for (const j of staffJournal) {
    await Q("INSERT INTO journal_entries (date, account_no, description, debit, credit, employee_id, entry_id) VALUES ($1,$2,$3,$4,0,$5,$6)", [j.date, j.acct, `Salary invoiced by ${j.name} and not paid at the end of the QuickBooks data`, j.amount, empId.get(j.emp), j.entry]);
    await Q("INSERT INTO journal_entries (date, account_no, description, debit, credit, employee_id, entry_id) VALUES ($1,6301,$2,0,$3,$4,$5)", [j.date, `Salary invoiced by ${j.name} and not paid at the end of the QuickBooks data`, j.amount, empId.get(j.emp), j.entry]);
  }
  for (const m of manualJournal)
    for (const l of m.lines) await Q("INSERT INTO journal_entries (date, account_no, description, debit, credit, entry_id) VALUES ($1,$2,$3,$4,$5,$6)", [m.date, l.acct, l.memo ?? null, l.amt > 0 ? l.amt : 0, l.amt < 0 ? -l.amt : 0, m.entry]);
  for (const [acct, v] of openingSet) await Q("INSERT INTO opening_balances (date, account_no, description, debit, credit) VALUES ($1,$2,'Opening balance 2023',$3,$4)", [OPENING_DATE, acct, v > 0 ? v : 0, v < 0 ? -v : 0]);
  if (Math.abs(equityOpen) > 0.004) await Q("INSERT INTO opening_balances (date, account_no, description, debit, credit) VALUES ($1,$2,'Opening balance 2023: balancing figure',$3,$4)", [OPENING_DATE, RETAINED, equityOpen < 0 ? -equityOpen : 0, equityOpen > 0 ? equityOpen : 0]);
});

// ---------- check what was written ----------
const cnt = (await q("SELECT (SELECT COUNT(*) FROM bank_transactions) AS bank, (SELECT COUNT(*) FROM sales_invoices) AS sales, (SELECT COUNT(*) FROM purchase_invoices) AS purch, (SELECT COUNT(*) FROM customers) AS cust, (SELECT COUNT(*) FROM suppliers) AS supp, (SELECT COUNT(*) FROM employees) AS emp"))[0];
console.log(`\nImported: ${cnt.bank} bank entries, ${cnt.sales} sales documents, ${cnt.purch} purchase documents, ${cnt.cust} clients, ${cnt.supp} suppliers, ${cnt.emp} employees.`);
const balances = await q(
  `SELECT ba.key, COALESCE((SELECT SUM(debit - credit) FROM opening_balances ob WHERE ob.account_no = ba.account_no), 0)
        + COALESCE((SELECT SUM(in_amount + in_vat - out_amount - out_vat) FROM bank_transactions bt WHERE bt.bank_account_id = ba.id), 0) AS bal
   FROM bank_accounts ba ORDER BY ba.key`
);
let bad = 0;
for (const r of balances) {
  const exp = expectedBank[r.key];
  if (exp === undefined) continue;
  const ok = Math.abs(Number(r.bal) - exp) <= 0.005;
  if (!ok) bad++;
  console.log(`  ${r.key.padEnd(6)} read back ${eur(Number(r.bal)).padStart(14)}  QuickBooks ${eur(exp).padStart(14)} ${ok ? "ok" : "  <-- MISMATCH"}`);
}
if (bad) { console.log("Balances do not agree: do not use this import."); process.exitCode = 1; }
const outDir = opt("--make-backup", null);
if (outDir && !bad) {
  fs.mkdirSync(outDir, { recursive: true });
  const p = (v) => String(v).padStart(2, "0");
  const t = new Date();
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-quickbooks-import.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
