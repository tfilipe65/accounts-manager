// Teia Firme: review of account 8101 "Share capital and owners' contributions" (13 bank lines) and what went with it.
// None of the lines is share capital. They are moved to where they belong (bank balances do not change):
//
//   to 4305 Loan to Woodgrain Lda (related company):
//     Rui Costa 35.98 + 73.81 (10 Apr 2024, from 8102) and Woodgrain's repayment 109.79 (12 Apr 2024)
//     EDP 1,723.11 repaid by Woodgrain (19 Apr 2024; the EDP payment itself was moved here earlier)
//     the two 22.95 transfers to Woodgrain repaid by the owner (26 Jul 2024)
//     Carmo Wood 10,158.71 (16 May 2024, from 4301) and its credit back from Carmo Estruturas em Madeira 1,185.44 (9 Aug 2024)
//     "Adiantamento Clive" 15,000 (3 Oct 2024, TOTA): advance paid to Woodgrain, never invoiced by Woodgrain
//   to 8102 Partner drawings: 12.00, 31.39, 29.10 paid back by the owner (26 Jul 2024); Continente 56.38 and its repayment (29 Jan, 19 Mar 2025)
//   to 1301 Interest earned: April 2026 interest 10.04 less tax withheld 2.51, and January 2026 interest 6.02 less 1.51 (from 4301)
//
//   node scripts\teia-equity-lines-to-right-accounts.mjs --data-dir <folder>                 (dry run: writes nothing)
//   node scripts\teia-equity-lines-to-right-accounts.mjs --data-dir <folder> --apply         (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)
// Runs on a COPY. Stops unless every one of the 18 entries is exactly as described below.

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

// id, bank_account_id, date, signed amount (money in positive), from account, to account
const MOVES = [
  [23844, 1, "2024-04-10", -35.98, 8102, 4305],
  [23845, 1, "2024-04-10", -73.81, 8102, 4305],
  [23852, 1, "2024-04-12", 109.79, 8101, 4305],
  [23869, 1, "2024-04-19", 1723.11, 8101, 4305],
  [24155, 1, "2024-07-26", 22.95, 8101, 4305],
  [24156, 1, "2024-07-26", 22.95, 8101, 4305],
  [23951, 1, "2024-05-16", -10158.71, 4301, 4305],
  [24203, 1, "2024-08-09", 1185.44, 8101, 4305],
  [24274, 2, "2024-10-03", -15000.0, 8101, 4305],
  [24151, 1, "2024-07-26", 12.0, 8101, 8102],
  [24152, 1, "2024-07-26", 31.39, 8101, 8102],
  [24153, 1, "2024-07-26", 29.1, 8101, 8102],
  [24508, 1, "2025-01-29", -56.38, 8101, 8102],
  [24572, 1, "2025-03-19", 56.38, 8101, 8102],
  [25157, 2, "2026-04-27", -2.51, 8101, 1301],
  [25158, 2, "2026-04-27", 10.04, 8101, 1301],
  [25030, 2, "2026-01-27", 6.02, 4301, 1301],
  [25031, 2, "2026-01-27", -1.51, 4301, 1301],
];
const ACCOUNTS = [8101, 8102, 4301, 4305, 1301];

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const one = async (sql, p = []) => (await Q(sql, p))[0];

    const rows = await Q(`SELECT id, bank_account_id, payment_date::text AS d, description, in_amount, in_vat, out_amount, out_vat, account_no, transfer_id, split_id
      FROM bank_transactions WHERE id = ANY($1::int[]) ORDER BY id`, [MOVES.map((m) => m[0])]);
    if (rows.length !== MOVES.length) throw new Error(`Found ${rows.length} of the ${MOVES.length} entries. Stopping.`);
    for (const [id, ba, d, amt, from] of MOVES) {
      const r = rows.find((x) => x.id === id);
      const signed = r2(Number(r.in_amount) + Number(r.in_vat) - Number(r.out_amount) - Number(r.out_vat));
      if (r.bank_account_id !== ba || r.d !== d || signed !== amt) throw new Error(`Entry ${id} is not ${eur(amt)} on ${d} on bank ${ba}. Stopping.`);
      if (Number(r.in_vat) !== 0 || Number(r.out_vat) !== 0) throw new Error(`Entry ${id} carries VAT. Stopping.`);
      if (r.account_no !== from) throw new Error(`Entry ${id} is on ${r.account_no}, not ${from} (already moved?). Stopping.`);
      if (r.transfer_id || r.split_id) throw new Error(`Entry ${id} is part of a transfer or split. Stopping.`);
    }
    for (const a of ACCOUNTS) if (!(await one("SELECT 1 AS x FROM accounts WHERE account_no = $1", [a]))) throw new Error(`Account ${a} does not exist. Stopping.`);

    const net = async (no) => Number((await one(`SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat),0),2) AS v FROM bank_transactions WHERE account_no = $1`, [no])).v);
    const bankBal = async (id) => Number((await one(`SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat),0),2) AS v FROM bank_transactions WHERE bank_account_id = $1`, [id])).v);
    const snap = async () => { const s = { b1: await bankBal(1), b2: await bankBal(2) }; for (const a of ACCOUNTS) s[a] = await net(a); return s; };
    const before = await snap();
    out(`Before: BCP checking ${eur(before.b1)}, TOTA ${eur(before.b2)}`);
    for (const a of ACCOUNTS) out(`  bank entries on ${a}: ${eur(before[a])}`);

    for (const to of [4305, 8102, 1301]) {
      const ms = MOVES.filter((m) => m[5] === to);
      out(`\nTo ${to}:`);
      for (const [id, ba, d, amt, from] of ms) out(`  ${d}  ${String(id).padStart(6)}  ${ba === 1 ? "BCP" : "TOTA"}  ${eur(amt).padStart(11)}  from ${from}  ${rows.find((x) => x.id === id).description.replace(/\s+/g, " ").slice(0, 50)}`);
      await Q("UPDATE bank_transactions SET account_no = $1 WHERE id = ANY($2::int[])", [to, ms.map((m) => m[0])]);
    }

    const after = await snap();
    out(`\nAfter:  BCP checking ${eur(after.b1)}, TOTA ${eur(after.b2)}`);
    for (const a of ACCOUNTS) out(`  bank entries on ${a}: ${eur(after[a])}  (change ${eur(r2(after[a] - before[a]))})`);
    if (after.b1 !== before.b1 || after.b2 !== before.b2) throw new Error("A bank balance changed. Stopping.");
    for (const a of ACCOUNTS) {
      const expected = r2(before[a] + MOVES.filter((m) => m[5] === a).reduce((s, m) => s + m[3], 0) - MOVES.filter((m) => m[4] === a).reduce((s, m) => s + m[3], 0));
      if (after[a] !== expected) throw new Error(`Account ${a} is ${eur(after[a])}, expected ${eur(expected)}. Stopping.`);
    }
    if (after[8101] !== 0) throw new Error("8101 is not empty. Stopping.");
    out("\n8101 is empty; bank balances unchanged; 2026 profit up by 12.04 (interest); nothing else touches profit.");
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', 'Teia Firme: 18 bank lines moved off Share capital (8101), Partner drawings (8102) and Other debtors (4301) to Loan to Woodgrain (4305), Partner drawings and Interest earned (1301)')");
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
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-equity-review.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "equity-review-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
