// Teia Firme: the corrections agreed with the owner after the accountant's review of the QuickBooks import (8 Dec 2026).
// Runs on a COPY of the company (a data folder holding companies\teia-firme\db): the embedded database allows one process at a
// time and must never be copied or opened while the app is using it.
//
//   node scripts\teia-review-fixes.mjs --data-dir <folder>                          (dry run: works everything out, writes nothing)
//   node scripts\teia-review-fixes.mjs --data-dir <folder> --apply                  (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz) for Settings > Backup > Restore
//
// What it does (every figure is printed in the report; what it cannot decide is listed, not guessed):
//  1. Depreciation: 12.5% plant and machinery, 25% motor vehicles, 33.33% office/IT equipment, straight line from the month of purchase
//     (assets in the opening balance from January 2023), one journal per year (31 Dec) and one for 2026 up to 30 Nov, 3601 against 5201.
//  2. Two bank accounts that were never set up: the BCP savings account (opened 20 Oct 2025 with 83,000) and the Santander holding
//     account that holds Malcolm Vaughn Thomas's payments. Their entries sat on retained earnings (8202); they become real transfers.
//  3. Transfers between Teia's own accounts that were booked on both sides to retained earnings become transfers (4106).
//  4. Loans to Woodgrain and to Casas Algarve move from "Advances and other debtors" (4301) to one account each (4305, 4306).
//  5. Invoices FA0041 and FA0042 (June 2023, not paid) are written off as bad debts with linked credit notes on 3701. VAT is not recovered.
//  6. Lists for the owner and the accountant (the 95,000 transfer, what is still on retained earnings, transfers that do not balance ...).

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
    const newAccount = async (no, name, sub) => {
      if (await one("SELECT 1 AS x FROM accounts WHERE account_no = $1", [no])) throw new Error(`Chart account ${no} already exists.`);
      await Q("INSERT INTO accounts (account_no, name, subgroup_no, is_reserved) VALUES ($1,$2,$3,$4)", [no, name, sub, sub === 41]);
    };
    const newBank = async (no, name, bankName, notes) => {
      await newAccount(no, name, 41);
      const b = await one("INSERT INTO bank_accounts (key, name, account_no, is_cash, bank_name, iban, notes) VALUES ($1,$2,$3,false,$4,NULL,$5) RETURNING id", [`NEW-${crypto.randomUUID()}`, name, no, bankName, notes]);
      await Q("UPDATE bank_accounts SET key = $2 WHERE id = $1", [b.id, `ACC${b.id}`]);
      return b.id;
    };
    // turn an existing bank entry into one half of a transfer; with a counterpart bank account the other half is created
    const makeTransfer = async (row, counterBank) => {
      const tid = crypto.randomUUID();
      await Q("UPDATE bank_transactions SET account_no = $2, transfer_id = $3 WHERE id = $1", [row.id, TRANSFERS, tid]);
      if (counterBank) await Q("INSERT INTO bank_transactions (bank_account_id, payment_date, description, account_no, in_amount, out_amount, transfer_id) VALUES ($1,$2,$3,$4,$5,$6,$7)", [counterBank, row.d, row.description, TRANSFERS, Number(row.out_amount), Number(row.in_amount), tid]);
      return tid;
    };
    const before = await one(`SELECT (SELECT COUNT(*) FROM journal_entries)::int AS j, (SELECT COUNT(*) FROM bank_transactions)::int AS b, (SELECT COUNT(*) FROM sales_invoices)::int AS s`);
    const retBefore = await one(`SELECT ROUND(COALESCE(SUM(out_amount + out_vat - in_amount - in_vat), 0), 2) AS n, COUNT(*)::int AS c FROM bank_transactions WHERE account_no = ${RETAINED}`);

    out("TEIA FIRME: corrections agreed after the accountant's review");
    out("=".repeat(70));
    out(`Before: ${retBefore.c} bank entries sit on retained earnings (8202), net ${eur(retBefore.n)} paid out.`);

    // ------------------------------------------------------------------ 1. depreciation
    out("\n1. DEPRECIATION (12.5% plant and machinery, 25% motor vehicles, 33.33% office and IT; straight line from the month of purchase)");
    const adds = []; // {acct, d, amt}
    for (const r of await Q(`SELECT pi.date::text AS d, pil.amount_inc_vat / (1 + pil.vat_perc) AS amt, pil.account_no FROM purchase_invoice_lines pil JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id WHERE pil.account_no IN (5102, 5103, 5104)`)) adds.push({ acct: r.account_no, d: r.d, amt: Number(r.amt) });
    for (const r of await Q(`SELECT payment_date::text AS d, out_amount - in_amount AS amt, account_no FROM bank_transactions WHERE account_no IN (5102, 5103, 5104)`)) adds.push({ acct: r.account_no, d: r.d, amt: Number(r.amt) });
    for (const r of await Q(`SELECT date::text AS d, debit - credit AS amt, account_no FROM journal_entries WHERE account_no IN (5102, 5103, 5104)`)) adds.push({ acct: r.account_no, d: r.d, amt: Number(r.amt) });
    let openingAssets = 0;
    for (const r of await Q(`SELECT date::text AS d, debit - credit AS amt, account_no FROM opening_balances WHERE account_no IN (5102, 5103, 5104)`)) { adds.push({ acct: r.account_no, d: r.d, amt: Number(r.amt), opening: true }); openingAssets = r2(openingAssets + Number(r.amt)); }
    const RATE = { 5102: 0.125, 5103: 0.25, 5104: 1 / 3 };
    const years = [[2023, 12], [2024, 12], [2025, 12], [2026, 11]]; // 2026 only up to 30 Nov (the books end in November)
    let depTotal = 0;
    for (const [y, lastMonth] of years) {
      const parts = { 5102: 0, 5103: 0, 5104: 0 };
      for (const a of adds) {
        const ay = Number(a.d.slice(0, 4)), am = Number(a.d.slice(5, 7));
        if (ay > y) continue;
        const from = ay < y ? 1 : am; // month of purchase counts as a full month
        const months = lastMonth - from + 1;
        if (months <= 0) continue;
        const used = (y - ay) * 12 + (from - am) + months;
        if (a.amt > 0 && used > Math.round(12 / RATE[a.acct]) + 1) throw new Error(`Asset ${a.d} ${a.amt} would be depreciated beyond its life.`);
        parts[a.acct] += (a.amt * RATE[a.acct] * months) / 12;
      }
      const m = r2(parts[5102]), v = r2(parts[5103]), o = r2(parts[5104]), tot = r2(m + v + o);
      const date = monthEnd(y, lastMonth);
      const desc = `Depreciation ${y}${lastMonth < 12 ? " (January to November)" : ""}: plant and machinery 12.5% ${eur(m)}, motor vehicles 25% ${eur(v)}, office and IT ${eur(o)}`;
      await journal(date, desc, [[3601, tot, 0], [5201, 0, tot]]);
      depTotal = r2(depTotal + tot);
      out(`   ${date}  machinery ${eur(m).padStart(10)}  vehicles ${eur(v).padStart(10)}  office/IT ${eur(o).padStart(8)}  total ${eur(tot).padStart(10)}`);
    }
    out(`   total depreciation booked ${eur(depTotal)}. December 2026 is for the year-end closing.`);
    out(`   Assets in the opening balance (${eur(openingAssets)}) are depreciated from January 2023 as if bought then: their real purchase dates and any depreciation before 2023 are not in the books (no 2022 balance sheet).`);
    const old5201 = await one("SELECT ROUND(COALESCE(SUM(debit - credit), 0), 2) AS n FROM journal_entries WHERE account_no = 5201 AND description NOT LIKE 'Depreciation %'");
    const old5201b = await one("SELECT ROUND(COALESCE(SUM(out_amount - in_amount), 0), 2) AS n FROM bank_transactions WHERE account_no = 5201");
    out(`   Accumulated depreciation (5201) already had a ${eur(Number(old5201.n) + Number(old5201b.n))} debit before these journals (a wrong-way entry): to check, not touched.`);

    // ------------------------------------------------------------------ 2. savings account and Santander holding account
    out("\n2. THE BCP SAVINGS ACCOUNT (ONE ACCOUNT, THE AFORRO INCLUDED) AND THE SANTANDER HOLDING ACCOUNT");
    const hold = await newBank(4107, "Santander: holding account (Malcolm Vaughn Thomas)", "Santander", "Holds the payments of Malcolm Vaughn Thomas (invoices 45, 53, 54, 55 of 2025); amounts come back as work is done. Added in the Dec 2026 review: check it against the Santander statement.");
    out(`   New chart account 4107 (Santander holding account) with its bank account.`);

    // The aforro 3504865014 is kept inside the BCP savings account 4104 (owner, 9 Dec): the 83,000 of 20 Oct 2025 is a movement inside the same account,
    // so it nets to zero there (both halves stay on 4104 as a transfer, keeping the trail). BCP statement Nov 2026: current part 1,739.58 + aforro 33,373.90 = 35,113.48.
    const grp = await one("SELECT id FROM bank_accounts WHERE account_no = 4104");
    await Q("UPDATE accounts SET name = 'BCP: savings account (Algarve Group, with the aforro 3504865014)' WHERE account_no = 4104");
    await Q("UPDATE bank_accounts SET name = 'BCP - Algarve Group Savings (with the aforro 3504865014)', notes = 'Includes the aforro account 3504865014 (83,000 moved into it on 20 Oct 2025, 50,000 liquidated on 24 Nov 2026). BCP statement 30 Nov 2026: current part 1,739.58 + aforro 33,373.90 = 35,113.48.' WHERE account_no = 4104");
    const sav = await Q(`SELECT id, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${RETAINED} AND description ILIKE 'CONSTITUICAO CONTA POUPANCA%'`);
    if (sav.length !== 1 || Number(sav[0].out_amount) !== 83000) throw new Error(`Expected the one 83,000 savings account opening on retained earnings, found ${sav.length}.`);
    await makeTransfer(sav[0], grp.id);
    out(`   ${sav[0].d}  83,000.00 moved into the aforro: inside the same BCP savings account, so it nets to zero on 4104 (it was on retained earnings and understated the account by 83,000).`);
    out(`   The 50,000 of 24 Nov 2026 (partial liquidation of the aforro, then to Teia Firme) and the 45,000 of 21 Sep 2026 are plain payments out of 4104.`);
    await Q("INSERT INTO bank_transactions (bank_account_id, payment_date, description, account_no, in_amount, out_amount, vat_perc) VALUES ($1,'2026-11-25','Comissao Transferencia a credito SEPA+ Em Linha',3408,0,1.20,0)", [grp.id]);
    await Q("INSERT INTO bank_transactions (bank_account_id, payment_date, description, account_no, in_amount, out_amount, vat_perc) VALUES ($1,'2026-11-25','IMP. SELO COM. TRANSFERENCIA (A TAXA DE 4%)',3502,0,0.05,0)", [grp.id]);
    // interest on the aforro per the BCP list of the owner (9 Dec): credited gross, 25% IRC withheld at source (a payment on account of the corporate tax, held on 6203 until the 2026 IRC is booked)
    for (const [d, gross, tax] of [['2026-04-18', 207.50, 51.88], ['2026-10-15', 291.04, 72.76]]) {
      await Q("INSERT INTO bank_transactions (bank_account_id, payment_date, description, account_no, in_amount, out_amount, vat_perc) VALUES ($1,$2,'CREDITO DE JUROS conta poupanca aforro 3504865014',1301,$3,0,0)", [grp.id, d, gross]);
      await Q("INSERT INTO bank_transactions (bank_account_id, payment_date, description, account_no, in_amount, out_amount, vat_perc) VALUES ($1,$2,'IRC (CONTINENTE) retido nos juros da conta poupanca aforro 3504865014',6203,0,$3,0)", [grp.id, d, tax]);
    }
    out(`   Bank charges of 25 Nov 2026 (1.20 commission, 0.05 stamp duty) booked on 4104. Interest on the aforro per the BCP list: 18 Apr 2026 207.50 less 51.88 IRC withheld, 15 Oct 2026 291.04 less 72.76 IRC withheld: 498.54 interest earned (1301), 124.64 IRC withheld at source on 6203 (a payment on account: it reduces the 2026 IRC when that is booked), net 373.90.`);

    const toHold = await Q(`SELECT id, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${RETAINED} AND out_amount > 0 AND payment_date BETWEEN '2025-12-01' AND '2025-12-31' AND description ~* '(Vaughn Thomas-|^FA45-|Malcolm FCT5|Malcolm Fct55|Malcom FCT55)' ORDER BY payment_date, id`);
    const fromHold = await Q(`SELECT id, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${RETAINED} AND in_amount > 0 AND (description ~* '^(IVA FCT55|Claim1|Pag da FCT 45|Pag FCT 45, 53)') ORDER BY payment_date, id`);
    if (toHold.length !== 6) throw new Error(`Expected 6 payments to the holding account in December 2025, found ${toHold.length}.`);
    if (fromHold.length !== 4) throw new Error(`Expected 4 receipts from the holding account, found ${fromHold.length}.`);
    for (const t of toHold) { await makeTransfer(t, hold); out(`   ${t.d}  to holding     ${eur(t.out_amount).padStart(12)}  ${t.description}`); }
    for (const t of fromHold) { await makeTransfer(t, hold); out(`   ${t.d}  from holding   ${eur(t.in_amount).padStart(12)}  ${t.description}`); }
    // owner (9 Dec): the 22,668.50 of 7 Jan 2026 is the VAT taken out of the Malcolm holding account, and the 50,000 of 18 Jun 2026 was taken from the holding account into Santander (TOTA)
    const moreFromHold = await Q(`SELECT id, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${RETAINED} AND in_amount > 0 AND ((payment_date = '2026-01-07' AND description ~* 'INTRABANC DE TEIA FIRME') OR (payment_date = '2026-06-18' AND description ~* '^Transfer TFirme')) ORDER BY payment_date, id`);
    if (moreFromHold.length !== 3) throw new Error(`Expected 3 more receipts from the holding account (7 Jan and 18 Jun 2026), found ${moreFromHold.length}.`);
    for (const t of moreFromHold) { await makeTransfer(t, hold); out(`   ${t.d}  from holding   ${eur(t.in_amount).padStart(12)}  ${t.description}`); }
    const holdBal = await one("SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat), 0), 2) AS b FROM bank_transactions WHERE bank_account_id = $1", [hold]);
    out(`   The Santander holding account now stands at ${eur(holdBal.b)} on these entries. Compare with the Santander statement.`);
    out(`   Confirmed by the owner: "IVA FCT55" 44,620 and "Claim1" 50,035.32 are money back from the holding account; so are the 22,668.50 of 7 Jan 2026 (VAT) and the 50,000 of 18 Jun 2026.`);
    out(`   Revenue note for the year end: invoices 53, 54, 55 and part of 45 were issued in 2025 for work still being done in 2026; the unreleased part may have to be deferred (customer advances 6401). Decide with the accountant at the closing.`);

    // ------------------------------------------------------------------ 3. transfers between own accounts booked on both sides to retained earnings
    out("\n3. TRANSFERS BETWEEN TEIA'S OWN BANK ACCOUNTS BOOKED ON RETAINED EARNINGS");
    const open8202 = await Q(`SELECT id, bank_account_id, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${RETAINED} ORDER BY payment_date, id`);
    const used = new Set();
    let pairs = 0, pairTotal = 0;
    for (const a of open8202) {
      if (used.has(a.id) || Number(a.out_amount) <= 0) continue;
      let best = null;
      for (const b of open8202) {
        if (used.has(b.id) || b.id === a.id || b.bank_account_id === a.bank_account_id) continue;
        if (r2(Number(b.in_amount)) !== r2(Number(a.out_amount))) continue;
        const gap = Math.abs(new Date(b.d) - new Date(a.d)) / 864e5;
        if (gap > 3) continue;
        if (!/TEIA FIRME|SAVINGS/i.test((a.description || "") + " " + (b.description || ""))) continue;
        if (!best || gap < best.gap) best = { b, gap };
      }
      if (!best) continue;
      const tid = crypto.randomUUID();
      await Q("UPDATE bank_transactions SET account_no = $2, transfer_id = $3 WHERE id = ANY($1::int[])", [[a.id, best.b.id], TRANSFERS, tid]);
      used.add(a.id); used.add(best.b.id); pairs++; pairTotal = r2(pairTotal + Number(a.out_amount));
      out(`   ${a.d} / ${best.b.d}  ${eur(a.out_amount).padStart(12)}  ${(a.description || "").slice(0, 46)}`);
    }
    out(`   ${pairs} pairs (${eur(pairTotal)}) now run through "Transfers between own accounts" (4106). Pairs that do not mention Teia Firme or savings, or have different amounts, are left alone and listed in section 6.`);

    // 3b. several small transfers one day = one lump on the other account (the 2.5% "Savings FAnnn" top-ups from TOTA into the savings account)
    const rest8202 = await Q(`SELECT id, bank_account_id AS b, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${RETAINED} ORDER BY payment_date, id`);
    const outsBy = {}, insBy = {};
    for (const r of rest8202) { if (Number(r.out_amount) > 0) (outsBy[r.b + "|" + r.d] ??= []).push(r); else if (Number(r.in_amount) > 0) (insBy[r.b + "|" + r.d] ??= []).push(r); }
    const taken = new Set();
    let lumps = 0, lumpEntries = 0, lumpTotal = 0;
    for (const [k, o] of Object.entries(outsBy)) {
      const [b, d] = k.split("|");
      if (o.some((x) => taken.has(x.id))) continue;
      const so = r2(o.reduce((s, x) => s + Number(x.out_amount), 0));
      for (const [k2, i] of Object.entries(insBy)) {
        const [b2, d2] = k2.split("|");
        if (b2 === b || Math.abs(new Date(d2) - new Date(d)) / 864e5 > 3 || i.some((x) => taken.has(x.id))) continue;
        if (!/TEIA FIRME|SAVINGS/i.test(o.concat(i).map((x) => x.description || "").join(" "))) continue;
        if (Math.abs(r2(i.reduce((s, x) => s + Number(x.in_amount), 0)) - so) > 0.004) continue;
        // no transfer link: the app's own check wants exactly two lines per linked transfer; the group nets to zero on 4106 like the small cancelling entries
        await Q("UPDATE bank_transactions SET account_no = $2 WHERE id = ANY($1::int[])", [o.concat(i).map((x) => x.id), TRANSFERS]);
        o.concat(i).forEach((x) => taken.add(x.id));
        lumps++; lumpEntries += o.length + i.length; lumpTotal = r2(lumpTotal + so);
        out(`   ${d} / ${d2}  ${eur(so).padStart(12)}  ${o.length} entries out of bank ${b} = ${i.length} entries into bank ${b2}`);
        break;
      }
    }
    out(`   ${lumps} groups (${lumpEntries} entries, ${eur(lumpTotal)}): several small transfers on one day that add up to what arrived on the other account within 3 days. The group nets to zero on the transfers account (4106).`);

    // 3c. money received and paid on the same amount (client money passing through): out of retained earnings into a pass-through account
    const rest2 = await Q(`SELECT id, bank_account_id AS b, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${RETAINED} ORDER BY payment_date, id`);
    await newAccount(4308, "Money received and paid on for others (pass-through)", 43);
    const pt = new Set();
    let ptPairs = 0, ptTotal = 0;
    for (const a of rest2) {
      if (pt.has(a.id) || Number(a.in_amount) <= 0) continue;
      const b = rest2.find((x) => !pt.has(x.id) && x.id !== a.id && x.b === a.b && Number(x.out_amount) > 0 && Math.abs(Number(x.out_amount) - Number(a.in_amount)) < 0.0111 && Math.abs(new Date(x.d) - new Date(a.d)) / 864e5 <= 30);
      if (!b) continue;
      pt.add(a.id); pt.add(b.id);
      await Q("UPDATE bank_transactions SET account_no = 4308 WHERE id = ANY($1::int[])", [[a.id, b.id]]);
      ptPairs++; ptTotal = r2(ptTotal + Number(a.in_amount));
      out(`   ${a.d} in / ${b.d} out  ${eur(a.in_amount).padStart(12)}  ${(a.description || "").slice(0, 28)} -> ${(b.description || "").slice(0, 28)}`);
    }
    out(`   ${ptPairs} pairs (${eur(ptTotal)}) of money received and paid on for the same amount moved to account 4308 "Money received and paid on for others": it should stay at zero (a balance means money still held for someone).`);

    // 3d. the small entries already on "Transfers between own accounts" with no other half: refunds and returned transfers cancel each
    // other; what does not cancel is moved to other debtors/creditors so that the transfers account is exactly zero
    const loose = (await Q(`SELECT id, bank_account_id AS b, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${TRANSFERS} AND transfer_id IS NULL ORDER BY payment_date, id`)).filter((x) => !taken.has(x.id));
    const cancelled = new Set();
    for (const a of loose) {
      if (cancelled.has(a.id) || Number(a.in_amount) <= 0) continue;
      const b = loose.find((x) => !cancelled.has(x.id) && x.id !== a.id && Number(x.out_amount) > 0 && Math.abs(Number(x.out_amount) - Number(a.in_amount)) < 0.005 && Math.abs(new Date(x.d) - new Date(a.d)) / 864e5 <= 45);
      if (b) { cancelled.add(a.id); cancelled.add(b.id); }
    }
    const looseLeft = loose.filter((x) => !cancelled.has(x.id));
    const looseNet = r2(looseLeft.reduce((s, x) => s + Number(x.in_amount) - Number(x.out_amount), 0));
    if (looseLeft.length) await Q("UPDATE bank_transactions SET account_no = 4301 WHERE id = ANY($1::int[])", [looseLeft.map((x) => x.id)]);
    out(`   Small entries already on the transfers account without another half: ${loose.length}; ${cancelled.size} cancel each other (a payment and its return, same amount); ${looseLeft.length} do not (net ${eur(looseNet)} received) and move to other debtors (4301):`);
    for (const x of looseLeft) out(`      ${x.d}  bank ${x.b}  ${(Number(x.out_amount) ? "out " + eur(x.out_amount) : "in  " + eur(x.in_amount)).padStart(16)}  ${(x.description || "").slice(0, 55)}`);

    // ------------------------------------------------------------------ 4. loans to Woodgrain and Casas Algarve
    out("\n4. LOANS TO WOODGRAIN AND CASAS ALGARVE: ONE ACCOUNT EACH");
    await newAccount(4305, "Loan to Woodgrain Lda (related company)", 43);
    await newAccount(4306, "Loan to Casas Algarve Lda (related company)", 43);
    const loanRows = await Q(`SELECT id, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = 4301 ORDER BY payment_date, id`);
    for (const r of loanRows) r.description = r.description || "";
    const sum = { 4305: 0, 4306: 0 };
    let nW = 0, nC = 0;
    for (const r of loanRows) {
      let to = null;
      if (/carmo/i.test(r.description)) continue; // a supplier, not a loan: stays until its invoice is entered
      if (/casas algarve/i.test(r.description)) to = 4306;
      else if (/woodgrain|ducato/i.test(r.description)) to = 4305;
      if (!to) continue;
      await Q("UPDATE bank_transactions SET account_no = $2 WHERE id = $1", [r.id, to]);
      const net = r2(Number(r.out_amount) - Number(r.in_amount));
      sum[to] = r2(sum[to] + net);
      if (to === 4305) nW++; else nC++;
      out(`   ${r.d}  ${to === 4305 ? "Woodgrain" : "Casas Algarve"}  ${eur(net).padStart(11)}  ${(r.description || "").slice(0, 54)}`);
    }
    out(`   Loan to Woodgrain (4305): ${nW} entries, ${eur(sum[4305])}. Loan to Casas Algarve (4306): ${nC} entries, ${eur(sum[4306])}.`);
    out(`   Carmo Wood (10,158.71, 16 May 2024) is a supplier, not a loan: left on 4301 because there is no Carmo Wood supplier or invoice in Teia yet. Enter its invoice and link the payment.`);
    out(`   Entries above that quote an invoice number (FAnnnn) may be payments of Woodgrain's invoices to Teia rather than loans: check them. Compare 4305 with "Teia Firme" and "Loan to Woodgrain" on Woodgrain's side (6504).`);

    // ------------------------------------------------------------------ 5. bad debts
    out("\n5. BAD DEBTS: FA0041 AND FA0042 (JUNE 2023)");
    let ncNo = Math.max(...(await Q("SELECT invoice_number AS n FROM sales_invoices WHERE invoice_number ~ '^NC\\d{4}$'")).map((r) => Number(r.n.slice(2))));
    for (const no of ["FA0041", "FA0042"]) {
      const inv = await one("SELECT id, customer_id, date::text AS d FROM sales_invoices WHERE invoice_number = $1 AND doc_type = 'Invoice'", [no]);
      if (!inv) throw new Error(`Sales invoice ${no} not found.`);
      const g = await one("SELECT ROUND(SUM(quantity * price_ex_vat * (1 - discount_perc) * (1 + vat_perc)), 2) AS g FROM sales_invoice_lines WHERE sales_invoice_id = $1", [inv.id]);
      const st = await one("SELECT ROUND(COALESCE(SUM(amount), 0), 2) AS s FROM sales_invoice_settlements WHERE sales_invoice_id = $1", [inv.id]);
      const openAmt = r2(Number(g.g) - Number(st.s));
      if (Math.abs(openAmt - 21639.41) > 0.05) throw new Error(`${no}: expected 21,639.41 open, found ${openAmt}.`);
      ncNo++;
      const nn = "NC" + String(ncNo).padStart(4, "0");
      const cn = await one("INSERT INTO sales_invoices (invoice_number, date, doc_type, customer_id, reference, credit_for_invoice_id) VALUES ($1,'2026-12-08','Credit Note',$2,$3,$4) RETURNING id", [nn, inv.customer_id, `Bad debt written off: ${no}`, inv.id]);
      await Q("INSERT INTO sales_invoice_lines (sales_invoice_id, line_no, subject, quantity, price_ex_vat, vat_perc, discount_perc, account_no) VALUES ($1,1,$2,-1,$3,0,0,3701)", [cn.id, `Bad debt written off: invoice ${no} of ${inv.d}, never paid`, openAmt]);
      const st2 = await one("SELECT ROUND(COALESCE(SUM(amount), 0), 2) AS s FROM sales_invoice_settlements WHERE sales_invoice_id = $1", [inv.id]);
      out(`   ${no}: ${eur(openAmt)} written off with credit note ${nn} (expense 3701, no VAT): open on the invoice now ${eur(Number(g.g) - Number(st2.s))}.`);
    }
    out(`   The VAT on these two invoices stays declared and is NOT recovered (bad-debt VAT recovery needs the legal conditions: ask the accountant). The three "Short-paid 2022" items (944.50) and the small differences on old invoices were not written off.`);

    // ------------------------------------------------------------------ 6. lists
    out("\n6. FLAGGED FOR THE OWNER AND THE ACCOUNTANT (not changed)");
    const big = await Q(`SELECT bank_account_id AS b, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${TRANSFERS} AND payment_date >= '2026-09-01' AND (out_amount IN (45000, 50000) OR in_amount IN (45000, 50000)) ORDER BY payment_date, id`);
    out(`   a) The "95,000 TRF P Teia Firme" turned out to be two transfers, 45,000 (21 Sep 2026) and 50,000 (24 Nov 2026): both halves were found and are now transfers (section 3):`);
    for (const b of big) out(`      ${b.d}  bank account ${b.b}  ${(Number(b.out_amount) ? "out " + eur(b.out_amount) : "in  " + eur(b.in_amount)).padStart(16)}  ${(b.description || "").slice(0, 55)}`);
    const left = await Q(`SELECT bank_account_id AS b, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${RETAINED} ORDER BY GREATEST(in_amount, out_amount) DESC, payment_date`);
    const leftNet = r2(left.reduce((s, r) => s + Number(r.out_amount) - Number(r.in_amount), 0));
    out(`   b) Still on retained earnings (8202): ${left.length} bank entries, net ${eur(Math.abs(leftNet))} ${leftNet < 0 ? "received" : "paid out"} (before: ${retBefore.c} entries, ${eur(retBefore.n)} paid out). They are:`);
    for (const r of left) out(`      ${r.d}  bank ${r.b}  ${(Number(r.out_amount) ? "out " + eur(r.out_amount) : "in  " + eur(r.in_amount)).padStart(16)}  ${(r.description || "").slice(0, 60)}`);
    const unb = (await Q(`SELECT id, bank_account_id AS b, payment_date::text AS d, description, in_amount, out_amount FROM bank_transactions WHERE account_no = ${TRANSFERS} AND transfer_id IS NULL ORDER BY payment_date, id`)).filter((x) => !taken.has(x.id));
    const unbNet = r2(unb.reduce((x, r) => x + Number(r.in_amount) - Number(r.out_amount), 0));
    out(`   c) Entries on "Transfers between own accounts" (4106) that have no transfer link: ${unb.length}, net ${eur(unbNet)}: each is a payment and its return of the same amount, so they cancel (the account is zero):`);
    for (const r of unb) out(`      ${r.d}  bank ${r.b}  ${(Number(r.out_amount) ? "out " + eur(r.out_amount) : "in  " + eur(r.in_amount)).padStart(16)}  ${(r.description || "").slice(0, 55)}`);
    out(`   d) The Santander loan of 150,000 (26 Aug 2026, "Formalização capital") is correctly a bank loan (7101); no current portion (due within a year) is split out: needs the repayment schedule at the year end.`);
    out(`   e) Not done in this run: payroll by month worked, 2026 IRC, work in progress and accruals, VAT 0% share, suppliers' invoices open over a year, Caixiconfor FA0026 (72,778.73), the BCP Algarve Group savings account balance against its statement.`);

    // ------------------------------------------------------------------ control
    out("\nCONTROL");
    const after = await one(`SELECT (SELECT COUNT(*) FROM journal_entries)::int AS j, (SELECT COUNT(*) FROM bank_transactions)::int AS b, (SELECT COUNT(*) FROM sales_invoices)::int AS s`);
    out(`   journal lines ${before.j} -> ${after.j}; bank entries ${before.b} -> ${after.b}; sales documents ${before.s} -> ${after.s}`);
    const jb = await one("SELECT ROUND(SUM(debit - credit), 2) AS d FROM journal_entries");
    const ob = await one("SELECT ROUND(SUM(debit - credit), 2) AS d FROM opening_balances");
    out(`   journals balance: ${jb.d} (should be 0.00); opening balances balance: ${ob.d} (should be 0.00)`);
    if (Number(jb.d) !== 0 || Number(ob.d) !== 0) throw new Error("Journals or opening balances do not balance.");
    const clr = await one(`SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat), 0), 2) AS c FROM bank_transactions WHERE account_no = ${TRANSFERS}`);
    out(`   transfers clearing (4106) now ${eur(clr.c)} (was 1,279.09 received before)`);
    for (const b of await Q(`SELECT ba.account_no, ba.name, ROUND(COALESCE(SUM(t.in_amount + t.in_vat - t.out_amount - t.out_vat), 0), 2) AS bal FROM bank_accounts ba LEFT JOIN bank_transactions t ON t.bank_account_id = ba.id GROUP BY 1, 2 ORDER BY 1`)) out(`   ${b.account_no}  ${b.name.padEnd(52)} movements ${eur(b.bal).padStart(13)} (plus any opening balance)`);
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', 'Teia Firme: corrections after the accountant review of 8 Dec 2026 (depreciation, savings and Santander holding accounts, own-account transfers, loans to related companies, bad debts)')");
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
