// Teia Firme: make the three VAT accounts say what they should.
//   6201  VAT charged (output VAT)   - VAT on sales, from the invoices
//   4302  VAT recoverable (input VAT) - VAT on purchases, from the bills and bank entries
//   6202  VAT payable: settlement     - what is owed to the tax office; payments reduce it
// The accountants file each monthly VAT return and the amount is paid from TOTA (and, before Sep 2024, BCP): that payment IS the
// return. They decide which input VAT is deductible; the app does not. For every return this script posts one closing journal:
//     Dr 6201  output VAT of the period(s)
//     Cr 4302  the input VAT the return deducted  = output VAT - amount paid
//     Cr 6202  the amount owed to the tax office  = amount paid
// so 6202 is zero once the return is paid, 6201 is cleared, and what is left on 4302 is input VAT the returns did NOT deduct
// (non-deductible, or not yet deducted): it is for the accountants to say which. Nothing touches profit.
// Periods with no payment (a credit month) are folded into the next paid period. Periods after the last payment stay open
// (gross, from the documents) until their return is paid.
// Also: the opening VAT payable was 3,010.03 on 6201 (VAT on the documents of 2022 only). What was really owed on 1 Jan 2023 is
// what was paid in Jan-Feb 2023 for the Nov and Dec 2022 returns (the two "IVA 11.2022" / "IVA 12.2022" bills, 26,587.32): the opening
// moves to 6202 at that amount and the balancing figure on 8202 absorbs the difference (23,577.29 less retained earnings).
//
//   node scripts\teia-vat-three-accounts.mjs --data-dir <folder>                 (dry run: writes nothing)
//   node scripts\teia-vat-three-accounts.mjs --data-dir <folder> --apply         (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)
// Runs on a COPY. Stops if VAT closing journals already exist or if anything is not as described.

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
const lastDay = (period) => { const y = Math.floor(period / 100), m = period % 100; return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
const label = (p) => `${String(p % 100).padStart(2, "0")}.${Math.floor(p / 100)}`;

// payments whose period is not the one in the bank text (checked against date and amount before use)
const FIXES = {
  24306: { date: "2024-10-21", amt: 74534.66, period: 202408, why: "paid 21 Oct 2024: the August 2024 return (the bank text says 10.2024)" },
  24826: { date: "2025-09-22", amt: 26324.37, period: 202506, why: "'IVA payment' 22 Sep 2025: the June 2025 return" },
  24831: { date: "2025-09-25", amt: 25804.77, period: 202507, why: "'IVA payment' 25 Sep 2025: the July 2025 return" },
  23191: { date: "2023-02-28", amt: -3981.53, period: 202302, why: "'Ajuste com IVA de Período 02/2023': tax office adjustment received, part of the February 2023 return" },
};

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const one = async (sql, p = []) => (await Q(sql, p))[0];

    if (Number((await one("SELECT COUNT(*) AS n FROM journal_entries WHERE account_no IN (6201, 6202, 4302)")).n) > 0) throw new Error("Journals already exist on 6201, 6202 or 4302. Stopping.");
    const st = await one("SELECT account_no_sales_tax_payable AS s, account_no_purchase_tax_payable AS p FROM app_settings WHERE id = 1");
    if (st.s !== 6201 || st.p !== 4302) throw new Error("The VAT accounts in the settings are not 6201 / 4302. Stopping.");

    // ---------- the VAT of the documents, by month (the same figures as the VAT report) ----------
    const outM = new Map(), inM = new Map();
    for (const r of await Q(`SELECT yr, mo, SUM(vat) AS vat FROM (
        SELECT EXTRACT(YEAR FROM si.date)::int AS yr, EXTRACT(MONTH FROM si.date)::int AS mo, sil.quantity * sil.price_ex_vat * (1 - sil.discount_perc) * sil.vat_perc AS vat
          FROM sales_invoice_lines sil JOIN sales_invoices si ON si.id = sil.sales_invoice_id WHERE si.doc_type <> 'Proforma'
        UNION ALL SELECT EXTRACT(YEAR FROM payment_date)::int, EXTRACT(MONTH FROM payment_date)::int, in_vat FROM bank_transactions WHERE account_no IS NOT NULL AND in_vat <> 0) x GROUP BY 1, 2`))
      outM.set(r.yr * 100 + r.mo, Number(r.vat));
    for (const r of await Q(`SELECT yr, mo, SUM(vat) AS vat FROM (
        SELECT EXTRACT(YEAR FROM pi.date)::int AS yr, EXTRACT(MONTH FROM pi.date)::int AS mo, pil.amount_inc_vat - pil.amount_inc_vat / (1 + pil.vat_perc) AS vat
          FROM purchase_invoice_lines pil JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
        UNION ALL SELECT EXTRACT(YEAR FROM payment_date)::int, EXTRACT(MONTH FROM payment_date)::int, out_vat FROM bank_transactions WHERE account_no IS NOT NULL AND out_vat <> 0) x GROUP BY 1, 2`))
      inM.set(r.yr * 100 + r.mo, Number(r.vat));

    // ---------- the returns: payments to the tax office, by period ----------
    const pays = []; // { period, amt, note }
    for (const r of await Q(`SELECT id, payment_date::text AS d, out_amount + out_vat - in_amount - in_vat AS amt, COALESCE(description, '') AS descr FROM bank_transactions WHERE account_no = 6202 ORDER BY payment_date, id`)) {
      const fix = FIXES[r.id];
      let period = null;
      if (fix) {
        if (fix.date !== r.d || r2(Number(r.amt)) !== fix.amt) throw new Error(`Payment ${r.id} is not the ${eur(fix.amt)} of ${fix.date} expected. Stopping.`);
        period = fix.period;
      } else {
        const m = r.descr.match(/\bIVA (\d\d)\.(\d{4})\b/);
        if (!m) throw new Error(`Payment ${r.id} (${r.d}, ${eur(r.amt)}, "${r.descr}") has no period in its text. Stopping.`);
        period = Number(m[2]) * 100 + Number(m[1]);
      }
      pays.push({ period, amt: Number(r.amt), note: `${r.d} ${r.descr.replace(/\s+/g, " ").slice(0, 34)}` });
    }
    // bills from the tax office on 6202 with an "IVA MM.YYYY" number: a return that was billed instead of paid in the bank
    let opening2022 = 0;
    for (const r of await Q(`SELECT pi.invoice_number AS num, pi.date::text AS d, SUM(l.amount_inc_vat) AS amt FROM purchase_invoice_lines l JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id
        WHERE l.account_no = 6202 GROUP BY 1, 2 ORDER BY 2`)) {
      const m = r.num.match(/^IVA (\d\d)\.(\d{4})$/);
      if (!m) throw new Error(`A purchase line on 6202 ("${r.num}") is not an IVA return bill. Stopping.`);
      const period = Number(m[2]) * 100 + Number(m[1]);
      if (period < 202301) opening2022 += Number(r.amt);
      else pays.push({ period, amt: Number(r.amt), note: `${r.d} bill ${r.num}` });
    }
    opening2022 = r2(opening2022);
    if (opening2022 !== 26587.32) throw new Error(`The Nov and Dec 2022 returns come to ${eur(opening2022)}, not 26,587.32. Stopping.`);
    const byPeriod = new Map(); for (const p of pays) byPeriod.set(p.period, r2((byPeriod.get(p.period) || 0) + p.amt));
    const lastPaid = Math.max(...byPeriod.keys());

    // ---------- blocks: one closing journal per return (credit months fold into the next paid period) ----------
    const blocks = []; let cur = { periods: [], o: 0, i: 0, paid: 0 };
    for (let y = 2023; y <= Math.floor(lastPaid / 100); y++) for (let m = 1; m <= 12; m++) {
      const k = y * 100 + m; if (k > lastPaid) break;
      cur.periods.push(k); cur.o += outM.get(k) || 0; cur.i += inM.get(k) || 0; cur.paid += byPeriod.get(k) || 0;
      if (byPeriod.has(k) && byPeriod.get(k) !== 0) { blocks.push(cur); cur = { periods: [], o: 0, i: 0, paid: 0 }; }
    }
    if (cur.periods.length) throw new Error("The last period has no payment. Stopping.");
    if (r2(blocks.reduce((s, b) => s + b.paid, 0)) !== r2(pays.filter((p) => p.period >= 202301).reduce((s, p) => s + p.amt, 0))) throw new Error("The blocks do not hold every payment. Stopping.");

    // ---------- balances before ----------
    const balances = async () => {
      const ob = async (no) => Number((await one(`SELECT ROUND(COALESCE(SUM(credit - debit),0),2) AS v FROM opening_balances WHERE account_no = $1`, [no])).v);
      const jn = async (no) => Number((await one(`SELECT ROUND(COALESCE(SUM(credit - debit),0),2) AS v FROM journal_entries WHERE account_no = $1`, [no])).v);
      const bank = Number((await one(`SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat),0),2) AS v FROM bank_transactions WHERE account_no = 6202`)).v);
      const lines = Number((await one(`SELECT ROUND(COALESCE(SUM(amount_inc_vat),0),2) AS v FROM purchase_invoice_lines WHERE account_no = 6202`)).v);
      const docOut = r2([...outM.entries()].filter(([k]) => k >= 202301).reduce((s, [, v]) => s + v, 0));
      const docIn = r2([...inM.entries()].filter(([k]) => k >= 202301).reduce((s, [, v]) => s + v, 0));
      return { a6201: r2((await ob(6201)) + docOut + (await jn(6201))), a6202: r2((await ob(6202)) + bank - lines + (await jn(6202))), a4302: r2(-docIn + (await jn(4302))) };
    };
    const before = await balances();
    out(`Before:  6201 VAT charged ${eur(before.a6201)}   6202 settlement ${eur(before.a6202)}   4302 input VAT ${eur(-before.a4302)} (debit)   (credit positive: 6201, 6202; 4302 shown as a debit)`);

    // ---------- opening: 3,010.03 on 6201 -> 26,587.32 on 6202, balanced against 8202 ----------
    const op = await Q(`SELECT id, account_no, debit, credit FROM opening_balances WHERE account_no IN (6201, 6202, 8202) ORDER BY account_no`);
    const op6201 = op.find((r) => r.account_no === 6201), op8202 = op.find((r) => r.account_no === 8202);
    if (!op6201 || r2(Number(op6201.credit)) !== 3010.03 || op.some((r) => r.account_no === 6202) || !op8202) throw new Error("The opening balance rows are not as expected (6201 credit 3,010.03, none on 6202, a balancing row on 8202). Stopping.");
    const shift = r2(opening2022 - 3010.03);
    await Q("DELETE FROM opening_balances WHERE id = $1", [op6201.id]);
    await Q("INSERT INTO opening_balances (date, account_no, description, debit, credit) VALUES ('2023-01-01', 6202, 'Opening balance 2023: VAT of the Nov and Dec 2022 returns (paid Jan-Feb 2023)', 0, $1)", [opening2022]);
    await Q("UPDATE opening_balances SET credit = credit - $1 WHERE id = $2", [shift, op8202.id]);
    const sums = await one("SELECT ROUND(SUM(debit)::numeric,2) AS d, ROUND(SUM(credit)::numeric,2) AS c FROM opening_balances");
    if (Number(sums.d) !== Number(sums.c)) throw new Error("The opening balances no longer balance. Stopping.");
    out(`\nOpening: 6201 3,010.03 replaced by 6202 ${eur(opening2022)}; retained earnings (8202) opening lower by ${eur(shift)}.`);

    // ---------- the closing journals ----------
    out(`\n${blocks.length} returns (closing journal dated the last day of the last period; periods with no payment are folded into the next return):`);
    out("periods           output VAT   input VAT (all)   deducted    paid (owed)   not deducted");
    let notDeducted = 0;
    for (const b of blocks) {
      const o = r2(b.o), p = r2(b.paid), d = r2(o - p), nd = r2(b.i - d);
      notDeducted = r2(notDeducted + nd);
      const lab = b.periods.length > 1 ? `${label(b.periods[0])}..${label(b.periods[b.periods.length - 1])}` : label(b.periods[0]);
      out(`${lab.padEnd(16)} ${eur(o).padStart(12)} ${eur(b.i).padStart(15)} ${eur(d).padStart(12)} ${eur(p).padStart(13)} ${eur(nd).padStart(13)}`);
      const date = lastDay(b.periods[b.periods.length - 1]);
      const id = crypto.randomUUID();
      const desc = `VAT return ${lab}: output VAT cleared, input VAT deducted, amount owed to the tax office`;
      const lines = [[6201, o, 0], [4302, d < 0 ? -d : 0, d > 0 ? d : 0], [6202, p < 0 ? -p : 0, p > 0 ? p : 0]];
      for (const [acc, dr, cr] of lines) {
        if (dr === 0 && cr === 0) continue;
        await Q("INSERT INTO journal_entries (date, account_no, description, vat_perc, debit, credit, entry_id) VALUES ($1,$2,$3,NULL,$4,$5,$6)", [date, acc, desc, dr, cr, id]);
      }
    }

    const after = await balances();
    out(`\nAfter:   6201 VAT charged ${eur(after.a6201)}   6202 settlement ${eur(after.a6202)}   4302 input VAT ${eur(-after.a4302)} (debit)`);
    const openSince = lastPaid;
    const openOut = r2([...outM.entries()].filter(([k]) => k > openSince).reduce((s, [, v]) => s + v, 0));
    const openIn = r2([...inM.entries()].filter(([k]) => k > openSince).reduce((s, [, v]) => s + v, 0));
    out(`Periods after ${label(lastPaid)} are not filed yet and stay as they are: output VAT ${eur(openOut)}, input VAT ${eur(openIn)}.`);
    if (Math.abs(after.a6202) > 0.005) throw new Error(`6202 is ${eur(after.a6202)} after the journals, expected 0.00. Stopping.`);
    if (Math.abs(after.a6201 - openOut) > 0.005) throw new Error(`6201 is ${eur(after.a6201)}, expected ${eur(openOut)}. Stopping.`);
    const sumBefore = r2(before.a6201 + before.a6202 + before.a4302), sumAfter = r2(after.a6201 + after.a6202 + after.a4302);
    if (r2(sumAfter - sumBefore) !== shift) throw new Error(`The three VAT accounts together moved by ${eur(sumAfter - sumBefore)}, expected ${eur(shift)}. Stopping.`);
    out(`\nThe three accounts together move only by the opening correction (${eur(shift)} more owed); the journals themselves net to zero.`);
    out(`Input VAT left on 4302 for the filed periods = VAT paid on purchases that the returns did not deduct: ${eur(-after.a4302 - openIn)}. (Non-deductible, or not yet deducted: for the accountants to say.)`);
    out("No profit changes: the journals only move VAT between the three VAT accounts, and the opening change is against retained earnings.");
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', $1)", [`Teia Firme: VAT closing journals for ${blocks.length} returns (Jan 2023 - Sep 2026) on 6201 / 4302 / 6202; opening VAT payable corrected to ${eur(opening2022)} on 6202`]);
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
  // letters and dashes only after the time: the app's backup list hides other names
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-vat-three-accounts.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "vat-three-accounts-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
