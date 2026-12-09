// Woodgrain: the corrections agreed with the owner after the accountant's review of the QuickBooks import (8 Dec 2026).
// Runs on a COPY of the company (a data folder holding companies\woodgrain\db): the embedded database allows one process at a
// time and must never be copied or opened while the app is using it.
//
//   node scripts\woodgrain-review-fixes.mjs --data-dir <folder>                          (dry run: works everything out, writes nothing)
//   node scripts\woodgrain-review-fixes.mjs --data-dir <folder> --apply                  (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz) for Settings > Backup > Restore
//
// What it does (every figure is printed in the report; nothing is guessed silently):
//  1. Depreciation: 12.5% a year on plant and machinery, 25% on motor vehicles, straight line from the month of purchase,
//     one journal per year (31 Dec) and one for 2026 up to 30 Nov, on 3601 against 5201.
//  2. Lease instalment no. 30 (booked to bank charges) moved to the leasing loan; interest booked inside "Juros + Comissao
//     gestao" lines moved from bank charges to interest on loans (9101).
//  3. Corporate tax: the IES fee (80 a year) moved from IRC to fees; IRC paid in a later year booked in the year it belongs to.
//  4. Savings: the three transfers to and from the second Woodgrain bank account, which sat on retained earnings, become real
//     transfers to a bank account "Savings Account" (account 4103).
//  5. Payroll: the Social Security payments contain the employees' share (11 of 34.75): that part moves to wages. Wages, income
//     tax withheld (DMR) and Social Security are then booked in the month they relate to (the "SAL 06.2024" label), through the
//     payable accounts 6301, 6204 and 6205.
//  6. Sales invoices: numbers FCTnnnn become FAnnnn; invoice dates that run backwards against the numbers are corrected.
//  7. Funding booked as share capital (Teia Firme loans, "Loan to Woodgrain", "Adiantamento Clive") moves to shareholder and related-party
//     loans (6504); owner withdrawals on partner drawings (8102) move to the partner account in other debtors (4301).

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { PGlite } from "@electric-sql/pglite";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const APPLY = flag("--apply");
const COMPANY = opt("--company", "woodgrain");
const DATA_DIR = opt("--data-dir", null);
if (!DATA_DIR) throw new Error("--data-dir <folder holding companies\\" + COMPANY + "\\db> is required.");
const DB_DIR = path.join(DATA_DIR, "companies", COMPANY, "db");
if (!fs.existsSync(DB_DIR)) throw new Error(`No database for company "${COMPANY}" at ${DB_DIR}.`);

const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const eur = (x) => x.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const report = [];
const out = (s = "") => { report.push(s); console.log(s); };
const ym = (d) => d.slice(0, 7);
const monthEnd = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); // m is 1-12
const RETAINED = 8202, TRANSFERS = 4106;

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const one = async (sql, p = []) => (await Q(sql, p))[0];
    const journal = async (date, desc, lines) => { // lines: [account, debit, credit]
      const entry = crypto.randomUUID();
      const dr = r2(lines.reduce((s, l) => s + l[1], 0)), cr = r2(lines.reduce((s, l) => s + l[2], 0));
      if (Math.abs(dr - cr) > 0.004) throw new Error(`Unbalanced journal ${date} ${desc}: ${dr} / ${cr}`);
      for (const [acct, d, c] of lines) if (d || c) await Q("INSERT INTO journal_entries (date, account_no, description, debit, credit, entry_id) VALUES ($1,$2,$3,$4,$5,$6)", [date, acct, desc, d, c, entry]);
    };
    const guard = await one("SELECT COUNT(*)::int AS n FROM journal_entries WHERE description LIKE 'Depreciation %'");
    if (guard.n) throw new Error("These corrections are already in this company (depreciation journals exist). Stopping.");
    const before = await one(`SELECT (SELECT COUNT(*) FROM journal_entries)::int AS j, (SELECT COUNT(*) FROM purchase_invoice_lines)::int AS pl, (SELECT COUNT(*) FROM bank_transactions)::int AS b`);

    out("WOODGRAIN: corrections agreed after the accountant's review");
    out("=".repeat(70));

    // ------------------------------------------------------------------ 1. depreciation
    out("\n1. DEPRECIATION (12.5% plant and machinery, 25% motor vehicles; straight line, from the month of purchase)");
    const adds = []; // {cls, date, amount}
    for (const r of await Q(`SELECT pi.date::text AS d, pil.amount_inc_vat / (1 + pil.vat_perc) AS amt, pil.account_no FROM purchase_invoice_lines pil JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id WHERE pil.account_no IN (5102, 5103)`)) adds.push({ acct: r.account_no, d: r.d, amt: Number(r.amt) });
    for (const r of await Q(`SELECT payment_date::text AS d, out_amount - in_amount AS amt, account_no FROM bank_transactions WHERE account_no IN (5102, 5103)`)) adds.push({ acct: r.account_no, d: r.d, amt: Number(r.amt) });
    for (const r of await Q(`SELECT date::text AS d, debit - credit AS amt, account_no FROM journal_entries WHERE account_no IN (5102, 5103)`)) adds.push({ acct: r.account_no, d: r.d, amt: Number(r.amt) });
    const RATE = { 5102: 0.125, 5103: 0.25 };
    const years = [[2023, 12], [2024, 12], [2025, 12], [2026, 11]]; // 2026 only up to 30 Nov (the books end in November)
    let depTotal = 0;
    for (const [y, lastMonth] of years) {
      const parts = { 5102: 0, 5103: 0 };
      for (const a of adds) {
        const ay = Number(a.d.slice(0, 4)), am = Number(a.d.slice(5, 7));
        if (ay > y) continue;
        const from = ay < y ? 1 : am; // month of purchase counts as a full month
        const months = lastMonth - from + 1;
        if (months <= 0) continue;
        // never depreciate past 100% (8 years machinery, 4 years vehicles): not reachable inside this data, kept as a guard
        const used = (y - ay) * 12 + (from - am) + months;
        if (used > Math.round(12 / RATE[a.acct])) throw new Error(`Asset ${a.d} ${a.amt} would be depreciated beyond its life.`);
        parts[a.acct] += (a.amt * RATE[a.acct] * months) / 12;
      }
      const m = r2(parts[5102]), v = r2(parts[5103]), tot = r2(m + v);
      const date = monthEnd(y, lastMonth);
      const desc = `Depreciation ${y}${lastMonth < 12 ? " (January to November)" : ""}: plant and machinery 12.5% ${eur(m)}, motor vehicles 25% ${eur(v)}`;
      await journal(date, desc, [[3601, tot, 0], [5201, 0, tot]]);
      depTotal = r2(depTotal + tot);
      out(`   ${date}  machinery ${eur(m).padStart(10)}   vehicles ${eur(v).padStart(10)}   total ${eur(tot).padStart(10)}`);
    }
    out(`   total depreciation booked ${eur(depTotal)}.  December 2026 is for the year-end closing.`);
    out(`   (the base is what stands on 5102 and 5103 today; the Retoma S&C credit of -12,915 is still inside 5102, so a decision on it changes this a little)`);

    // ------------------------------------------------------------------ 2. lease instalment 30 and interest
    out("\n2. LEASE INSTALMENT AND INTEREST");
    const renda = await Q("UPDATE purchase_invoice_lines SET account_no = 7101 WHERE account_no = 3408 AND description ILIKE 'Renda n% 30 maquinaria' RETURNING amount_inc_vat, vat_perc");
    if (renda.length !== 1) throw new Error(`Expected one 'Renda nº 30' line on bank charges, found ${renda.length}.`);
    const rn = Number(renda[0].amount_inc_vat) / (1 + Number(renda[0].vat_perc));
    out(`   Lease instalment no. 30 (May 2026, invoice FA0235): ${eur(Number(renda[0].amount_inc_vat))} with IVA, ${eur(rn)} net, moved from bank charges (3408) to the long-term loan (7101).`);
    const intr = await Q("UPDATE purchase_invoice_lines SET account_no = 9101 WHERE account_no = 3408 AND description ~* '^Juros' RETURNING amount_inc_vat, vat_perc");
    const intrNet = r2(intr.reduce((s, r) => s + Number(r.amount_inc_vat) / (1 + Number(r.vat_perc)), 0));
    out(`   ${intr.length} lines "Juros + Comissão gestão ..." (the bank's monthly interest and management fee in one line): ${eur(intrNet)} net moved from bank charges (3408) to interest on loans (9101). The small management fee inside each line (13-16) is not split out.`);

    // ------------------------------------------------------------------ 3. corporate tax
    out("\n3. CORPORATE TAX");
    const ies = await Q("UPDATE purchase_invoice_lines SET account_no = 3502 WHERE account_no = 9201 AND description ~* '^IES' RETURNING amount_inc_vat");
    out(`   ${ies.length} IES filing fees (${eur(ies.reduce((s, r) => s + Number(r.amount_inc_vat), 0))}) moved from corporate tax (9201) to fees and permits (3502).`);
    // IRC paid in a later year than the one it belongs to: expense in the tax year, reversed on the payment date
    const ircRows = await Q(`SELECT pi.date::text AS d, pil.description, pil.amount_inc_vat AS amt FROM purchase_invoice_lines pil JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id WHERE pil.account_no = 9201 ORDER BY pi.date`);
    const ircYear = (desc) => { if (/^IRC 2023/i.test(desc) && !/PP/i.test(desc)) return 2023; if (/Autoliquida/i.test(desc)) return 2024; if (/^IRC 2025/i.test(desc)) return 2025; return null; };
    for (const r of ircRows) {
      const y = ircYear(r.description);
      if (!y || Number(r.d.slice(0, 4)) === y) continue;
      const amt = Number(r.amt);
      await journal(`${y}-12-31`, `IRC ${y} (${r.description}) booked in the year it belongs to; paid ${r.d}`, [[9201, amt, 0], [6203, 0, amt]]);
      await journal(r.d, `Reverse the IRC ${y} accrual: the payment of ${r.d} is booked in this year`, [[6203, amt, 0], [9201, 0, amt]]);
      out(`   IRC ${y}: ${eur(amt)} paid ${r.d} now falls in ${y}.`);
    }
    out(`   The 3 payments on account of 2024 (3 x 847) stay in 2024. No IRC is booked for 2026: it needs the taxable profit after depreciation.`);

    // ------------------------------------------------------------------ 4. savings account
    out("\n4. SAVINGS ACCOUNT");
    const sav = await one("SELECT id FROM bank_accounts WHERE key = 'BANK2'");
    if (!sav) throw new Error("Bank account BANK2 is missing.");
    await Q("UPDATE bank_accounts SET name = 'Savings Account' WHERE key = 'BANK2'");
    await Q("UPDATE accounts SET name = 'Savings Account' WHERE account_no = 4103");
    const trf = await Q(`SELECT id, bank_account_id, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${RETAINED} AND description ~* '(Poupanca Marco|^Savings|INTRABANC DE WOODGRAIN)' ORDER BY payment_date`);
    if (trf.length !== 3) throw new Error(`Expected 3 savings transfers on retained earnings, found ${trf.length}.`);
    for (const t of trf) {
      const tid = crypto.randomUUID();
      await Q("UPDATE bank_transactions SET account_no = $2, transfer_id = $3 WHERE id = $1", [t.id, TRANSFERS, tid]);
      await Q("INSERT INTO bank_transactions (bank_account_id, payment_date, description, account_no, in_amount, out_amount, transfer_id) VALUES ($1,$2,$3,$4,$5,$6,$7)", [sav.id, t.d, t.description, TRANSFERS, Number(t.out_amount), Number(t.in_amount), tid]);
      out(`   ${t.d}  ${Number(t.out_amount) ? "to savings" : "from savings"}  ${eur(Number(t.out_amount) || Number(t.in_amount)).padStart(10)}  ${t.description}`);
    }
    const savBal = await one("SELECT COALESCE(SUM(in_amount + in_vat - out_amount - out_vat), 0) AS b FROM bank_transactions WHERE bank_account_id = $1", [sav.id]);
    out(`   Savings Account now holds ${eur(Number(savBal.b))}; bank account 2 renamed "Savings Account" (account 4103 too).`);

    // ------------------------------------------------------------------ 5. payroll
    out("\n5. PAYROLL");
    // 5a. employees' share of the Social Security payments
    const EMP_SHARE = 11 / 34.75;
    const ssLines = await Q(`SELECT pil.id, pil.purchase_invoice_id, pil.description, pil.amount_inc_vat FROM purchase_invoice_lines pil JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id JOIN suppliers s ON s.id = pi.supplier_id WHERE pil.account_no = 2302 AND s.name ILIKE 'Seguranca Social%' AND pil.vat_perc = 0`);
    let moved = 0;
    for (const l of ssLines) {
      const amt = Number(l.amount_inc_vat), emp = r2(amt * EMP_SHARE);
      if (Math.abs(emp) < 0.005) continue;
      await Q("UPDATE purchase_invoice_lines SET amount_inc_vat = $2 WHERE id = $1", [l.id, r2(amt - emp)]);
      const ln = await one("SELECT COALESCE(MAX(line_no), 0) + 1 AS n FROM purchase_invoice_lines WHERE purchase_invoice_id = $1", [l.purchase_invoice_id]);
      await Q("INSERT INTO purchase_invoice_lines (purchase_invoice_id, line_no, description, account_no, vat_perc, amount_inc_vat) VALUES ($1,$2,$3,2301,0,$4)", [l.purchase_invoice_id, ln.n, `${l.description} (employees' 11% share)`, emp]);
      moved = r2(moved + emp);
    }
    out(`   ${ssLines.length} Social Security payments split: ${eur(moved)} (11 of 34.75, the statutory shares) moved from employer Social Security (2302) to wages (2301). This is the statutory proportion, not the monthly declaration figures: replace with those when you have them.`);

    // 5b. book each payroll item in the month it relates to
    const items = []; // {date, acct, amt, label, liab}
    const label = (txt, re) => { const m = [...(txt || "").matchAll(re)].pop(); return m ? `${m[2]}-${m[1]}`.replace(/^(\d{4})-(\d\d)$/, "$1-$2") : null; };
    const re = /(?:SAL|SS|DMR|IRS|TSU)\s*(\d{2})\.(\d{4})/gi;
    for (const r of await Q(`SELECT payment_date::text AS d, account_no, out_amount - in_amount AS amt, description FROM bank_transactions WHERE account_no IN (2301, 3102) AND employee_id IS NOT NULL`))
      items.push({ date: r.d, acct: r.account_no, amt: Number(r.amt), label: label(r.description, re), liab: 6301, kind: "wages" });
    for (const r of await Q(`SELECT pi.date::text AS d, pil.account_no, pil.amount_inc_vat AS amt, pil.description, s.name AS sup FROM purchase_invoice_lines pil JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id JOIN suppliers s ON s.id = pi.supplier_id WHERE pil.account_no IN (2301, 2302) AND (s.name ILIKE 'Seguranca Social%' OR s.name ILIKE 'Autoridade Tributaria%')`)) {
      const ss = /^Seguranca/i.test(r.sup);
      items.push({ date: r.d, acct: r.account_no, amt: Number(r.amt), label: label(r.description, re), liab: ss ? 6205 : 6204, kind: ss ? "social security" : "income tax withheld (DMR)" });
    }
    const shift = new Map(); // "YYYY-MM|expense|liability" -> amount
    const opening = new Map(); // liability -> amount worked before 2023 and booked from 2023
    const addShift = (m, acct, liab, v) => { const k = `${m}|${acct}|${liab}`; shift.set(k, r2((shift.get(k) || 0) + v)); };
    let n = 0, ignored = 0;
    const byKind = {};
    for (const it of items) {
      if (it.date < "2023-01-01") continue;
      const pm = ym(it.date);
      let wm = it.label;
      if (!wm || wm > pm) { if (wm && wm > pm) ignored++; wm = pm; } // no label, or a label in the future (typing mistake): stays in the month booked
      if (wm === pm) continue;
      n++;
      byKind[it.kind] = (byKind[it.kind] || 0) + 1;
      addShift(pm, it.acct, it.liab, -it.amt); // leaves the month it was booked
      if (wm < "2023-01") opening.set(it.liab, r2((opening.get(it.liab) || 0) + it.amt)); // worked in 2022: the cost belongs to the opening balance
      else addShift(wm, it.acct, it.liab, it.amt); // enters the month it relates to
    }
    out(`   ${n} payroll items booked in a different month from the one they relate to (${Object.entries(byKind).map(([k, v]) => `${k} ${v}`).join(", ")}); ${ignored} labels in the future ignored.`);
    const months = [...new Set([...shift.keys()].map((k) => k.split("|")[0]))].sort();
    let postedMonths = 0;
    for (const m of months) {
      const lines = [];
      for (const [k, v] of shift) {
        const [mm, acct, liab] = k.split("|");
        if (mm !== m || Math.abs(v) < 0.005) continue;
        if (v > 0) { lines.push([Number(acct), v, 0]); lines.push([Number(liab), 0, v]); } else { lines.push([Number(liab), -v, 0]); lines.push([Number(acct), 0, -v]); }
      }
      if (!lines.length) continue;
      const [y, mo] = m.split("-").map(Number);
      await journal(monthEnd(y, mo), `Payroll of ${m}: wages, income tax withheld and Social Security booked in the month they relate to`, lines);
      postedMonths++;
    }
    out(`   ${postedMonths} month-end journals posted (payable accounts: 6301 salaries, 6204 income tax withheld, 6205 Social Security).`);
    let openTot = 0;
    for (const [liab, v] of opening) {
      if (Math.abs(v) < 0.005) continue;
      await Q("INSERT INTO opening_balances (date, account_no, description, debit, credit) VALUES ('2023-01-01', $1, 'Opening balance 2023: payroll of 2022 paid in 2023', 0, $2)", [liab, v]);
      openTot = r2(openTot + v);
    }
    if (openTot) {
      const plug = await one("SELECT id, debit, credit FROM opening_balances WHERE account_no = $1 AND description LIKE '%balancing figure'", [RETAINED]);
      const net = Number(plug.debit) - Number(plug.credit) + openTot; // more debit: the 2022 cost comes out of earlier results
      await Q("UPDATE opening_balances SET debit = $2, credit = $3 WHERE id = $1", [plug.id, net > 0 ? net : 0, net < 0 ? -net : 0]);
      out(`   Payroll of 2022 paid in 2023: ${eur(openTot)} placed in the opening balance (credit on the payable accounts, balancing figure on retained earnings adjusted).`);
    }
    out(`   The payroll of November 2026 (paid in December) is not in the books yet: it has to be booked when it is paid, or accrued at the closing.`);

    // ------------------------------------------------------------------ 6. sales invoices
    out("\n6. SALES INVOICES: DATES, THEN NUMBERS");
    const dateFix = [ // number (as it is now), new date, why
      ["FCT132", "2023-08-02", "FCT134-FCT137 are dated 2 Aug"], ["FCT133", "2023-08-02", "FCT134-FCT137 are dated 2 Aug"],
      ["FCT166", "2023-11-28", "FCT167 is dated 28 Nov (it was paid a day before its date)"],
      ["FA0196", "2024-03-20", "FA0197 is dated 20 Mar"],
      ["FCT0241", "2024-11-06", "FCT0242 is dated 6 Nov (it was paid a day before its date)"],
      ["FCT0313", "2025-09-22", "FCT0312 is dated 22 Sep and FCT0314 on 24 Sep (it was paid on 23 Sep)"],
      ["FCT0338", "2025-12-17", "FCT0339 is dated 17 Dec"],
      ["FCT42 (2022)", "2022-12-13", "FA0045 is dated 13 Dec 2022; an invoice of 2022, before the opening balances, so no effect on the figures"],
    ];
    for (const [no, date, why] of dateFix) {
      const cur = await one("SELECT id, date::text AS d FROM sales_invoices WHERE invoice_number = $1", [no]);
      if (!cur) throw new Error(`Sales invoice ${no} not found.`);
      const pay = await one("SELECT MIN(payment_date)::text AS p FROM bank_transactions WHERE sales_invoice_id = $1", [cur.id]);
      if (pay.p && pay.p < date) throw new Error(`${no}: moving it to ${date} would put it after its first payment (${pay.p}).`);
      if (ym(cur.d) !== ym(date) && Math.ceil(Number(cur.d.slice(5, 7)) / 3) !== Math.ceil(Number(date.slice(5, 7)) / 3)) throw new Error(`${no}: the move crosses a VAT quarter.`);
      await Q("UPDATE sales_invoices SET date = $2 WHERE id = $1", [cur.id, date]);
      out(`   ${no}: ${cur.d} -> ${date}   (${why})`);
    }
    const fct = await Q("SELECT id, invoice_number AS n FROM sales_invoices WHERE invoice_number ~ '^FCT' ORDER BY id");
    for (const f of fct) {
      const m = /^FCT0*(\d+)(.*)$/.exec(f.n);
      const nn = `FA${m[1].padStart(4, "0")}${m[2].replace(/\s*\(\d{4}\)$/, "")}`;
      if ((await one("SELECT 1 AS x FROM sales_invoices WHERE invoice_number = $1", [nn]))) throw new Error(`Cannot rename ${f.n} to ${nn}: that number exists.`);
      await Q("UPDATE sales_invoices SET invoice_number = $2 WHERE id = $1", [f.id, nn]);
    }
    let bd = 0;
    for (const b of await Q("SELECT id, description FROM bank_transactions WHERE description ~ 'FCT\\d'")) {
      const nd = b.description.replace(/FCT0*(\d+)/g, (_, d) => `FA${d.padStart(4, "0")}`);
      if (nd !== b.description) { await Q("UPDATE bank_transactions SET description = $2 WHERE id = $1", [b.id, nd]); bd++; }
    }
    out(`   ${fct.length} documents renumbered FCTnnnn -> FAnnnn (4 digits); ${bd} bank entries that quote one of these numbers updated. Credit notes (NC, NCR) keep their numbers.`);
    const seq = (await Q("SELECT invoice_number AS n, date::text AS d FROM sales_invoices WHERE invoice_number ~ '^FA\\d+$' ORDER BY invoice_number")).map((r) => ({ k: Number(r.n.slice(2)), d: r.d })).sort((a, b) => a.k - b.k);
    const breaks = seq.filter((x, i) => i && x.d < seq[i - 1].d);
    out(`   invoices still dated before the invoice numbered just before them: ${breaks.length}${breaks.length ? " (" + breaks.map((b) => "FA" + String(b.k).padStart(4, "0")).join(", ") + ")" : ""}`);
    const nums = new Set(seq.map((s) => s.k));
    const missing = []; for (let i = seq[0].k; i <= seq[seq.length - 1].k; i++) if (!nums.has(i)) missing.push(i);
    out(`   numbers missing from the sequence (not corrected: check them against the invoicing system): ${missing.join(", ")}`);

    // ------------------------------------------------------------------ 7. funding booked as capital, owner withdrawals
    out("\n7. FUNDING BOOKED AS SHARE CAPITAL, AND OWNER WITHDRAWALS");
    const cap = await Q(`SELECT id, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = 8101 ORDER BY payment_date`);
    const kind = (d) => (/Teia|Ducato|CLAY OVEN/i.test(d) ? "Teia Firme (van loan and transfers)" : /Woodgrain/i.test(d) ? '"Loan to Woodgrain" / "Woodgrain Loan"' : /Adiantamento Clive/i.test(d) ? '"Adiantamento Clive" (lender not known)' : "other");
    const grp = {};
    for (const c of cap) { const k = kind(c.description); grp[k] = r2((grp[k] || 0) + Number(c.in_amount) - Number(c.out_amount)); }
    await Q("UPDATE bank_transactions SET account_no = 6504 WHERE account_no = 8101");
    out(`   ${cap.length} bank entries moved from "share capital" (8101) to shareholder and related-party loans (6504):`);
    for (const [k, v] of Object.entries(grp)) out(`      ${k.padEnd(44)} ${eur(v).padStart(12)}`);
    out(`   Share capital (8101) is now empty: no registered capital is in the books. Give me the registered capital and it goes in the opening balance.`);
    const draw = await Q(`SELECT description, out_amount - in_amount AS net FROM bank_transactions WHERE account_no = 8102`);
    await Q("UPDATE bank_transactions SET account_no = 4301 WHERE account_no = 8102");
    out(`   ${draw.length} owner withdrawals (${eur(r2(draw.reduce((s, r) => s + Number(r.net), 0)))}, mostly "Compra pessoal António") moved from partner drawings (8102) to the partner's account in other debtors (4301): a loan to the partner, not a distribution.`);

    // ------------------------------------------------------------------ control
    out("\nCONTROL");
    const after = await one(`SELECT (SELECT COUNT(*) FROM journal_entries)::int AS j, (SELECT COUNT(*) FROM purchase_invoice_lines)::int AS pl, (SELECT COUNT(*) FROM bank_transactions)::int AS b`);
    out(`   journal lines ${before.j} -> ${after.j}; purchase invoice lines ${before.pl} -> ${after.pl}; bank entries ${before.b} -> ${after.b}`);
    const jb = await one("SELECT ROUND(SUM(debit - credit), 2) AS d FROM journal_entries");
    const ob = await one("SELECT ROUND(SUM(debit - credit), 2) AS d FROM opening_balances");
    out(`   journals balance: ${jb.d} (should be 0.00); opening balances balance: ${ob.d} (should be 0.00)`);
    if (Number(jb.d) !== 0 || Number(ob.d) !== 0) throw new Error("Journals or opening balances do not balance.");
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', 'Woodgrain: corrections after the accountant review of 8 Dec 2026 (depreciation, lease and interest, IRC years, savings account, payroll months, invoice numbers and dates)')");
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
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-review-fixes.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "review-fixes-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
