// Teia Firme: five payments Teia made for Woodgrain Lda were booked to 8102 "Partner drawings". They are loans to Woodgrain Lda, so they
// move to 4305 "Loan to Woodgrain Lda (related company)", where Teia's other Woodgrain payments already sit:
//   17 Apr 2024  EDP (Woodgrain)                    1,723.11  BCP checking
//   24 Jun 2024  Versatil Razao (Woodgrain)           741.00  BCP checking
//   25 Jul 2024  Woodgrain Lda #RULE (two of 22.95)    45.90  BCP checking
//   12 Sep 2024  U Deck FT10-20187174 (Woodgrain bill) 3,401.45  TOTA
// The 70.00 sent to Woodgrain on 18 Jun 2024 and paid back by the owner on 20 Jun 2024 ("CLAY OVEN") stays on 8102 (nets to zero).
// Bank balances and profit do not change; only equity (8102) and the loan account (4305) move, by 5,911.46.
//
//   node scripts\teia-woodgrain-payments-to-loan.mjs --data-dir <folder>                 (dry run: writes nothing)
//   node scripts\teia-woodgrain-payments-to-loan.mjs --data-dir <folder> --apply         (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)
// Runs on a COPY. Stops unless it finds exactly the five entries described above.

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

// id, bank_account_id, date, amount paid out
const EXPECTED = [
  [23862, 1, "2024-04-17", 1723.11],
  [24071, 1, "2024-06-24", 741.0],
  [24149, 1, "2024-07-25", 22.95],
  [24150, 1, "2024-07-25", 22.95],
  [24227, 2, "2024-09-12", 3401.45],
];
const TOTAL = 5911.46;

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const one = async (sql, p = []) => (await Q(sql, p))[0];

    const rows = await Q(`SELECT id, bank_account_id, payment_date::text AS d, description, in_amount, in_vat, out_amount, out_vat, account_no, transfer_id, split_id
      FROM bank_transactions WHERE id = ANY($1::int[]) ORDER BY id`, [EXPECTED.map((e) => e[0])]);
    if (rows.length !== EXPECTED.length) throw new Error(`Found ${rows.length} of the ${EXPECTED.length} entries. Stopping.`);
    for (const [id, ba, d, amt] of EXPECTED) {
      const r = rows.find((x) => x.id === id);
      if (r.bank_account_id !== ba || r.d !== d || r2(Number(r.out_amount) + Number(r.out_vat)) !== amt || Number(r.in_amount) !== 0 || Number(r.in_vat) !== 0)
        throw new Error(`Entry ${id} is not the payment of ${eur(amt)} on ${d} expected. Stopping.`);
      if (r.account_no !== 8102) throw new Error(`Entry ${id} is on ${r.account_no}, not 8102 (already moved?). Stopping.`);
      if (r.transfer_id || r.split_id) throw new Error(`Entry ${id} is part of a transfer or split. Stopping.`);
    }
    const total = r2(rows.reduce((s, r) => s + Number(r.out_amount) + Number(r.out_vat), 0));
    if (total !== TOTAL) throw new Error(`The five entries add up to ${eur(total)}, not ${eur(TOTAL)}. Stopping.`);
    if (!(await one("SELECT 1 AS x FROM accounts WHERE account_no = 4305"))) throw new Error("Account 4305 does not exist. Stopping.");

    const net = async (no) => Number((await one(`SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat),0),2) AS v FROM bank_transactions WHERE account_no = $1`, [no])).v);
    const bankBal = async (id) => Number((await one(`SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat),0),2) AS v FROM bank_transactions WHERE bank_account_id = $1`, [id])).v);
    const before = { b1: await bankBal(1), b2: await bankBal(2), a8102: await net(8102), a4305: await net(4305) };
    out(`Before: BCP checking ${eur(before.b1)}, TOTA ${eur(before.b2)}; bank entries on 8102 ${eur(before.a8102)}, on 4305 ${eur(before.a4305)} (money in positive)`);
    for (const r of rows) out(`  ${r.d}  ${String(r.id).padStart(6)}  ${r.bank_account_id === 1 ? "BCP" : "TOTA"}  ${eur(Number(r.out_amount) + Number(r.out_vat)).padStart(10)}  ${r.description.replace(/\s+/g, " ").slice(0, 60)}`);

    await Q("UPDATE bank_transactions SET account_no = 4305 WHERE id = ANY($1::int[])", [EXPECTED.map((e) => e[0])]);

    const after = { b1: await bankBal(1), b2: await bankBal(2), a8102: await net(8102), a4305: await net(4305) };
    out(`\nAfter:  BCP checking ${eur(after.b1)}, TOTA ${eur(after.b2)}; bank entries on 8102 ${eur(after.a8102)}, on 4305 ${eur(after.a4305)}`);
    if (after.b1 !== before.b1 || after.b2 !== before.b2) throw new Error("A bank balance changed. Stopping.");
    if (r2(after.a8102 - before.a8102) !== TOTAL || r2(before.a4305 - after.a4305) !== TOTAL) throw new Error("The accounts did not move by the expected amount. Stopping.");
    out(`\nPartner drawings (8102) down by ${eur(TOTAL)}; Loan to Woodgrain Lda (4305) up by ${eur(TOTAL)}; bank balances and profit unchanged.`);
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', 'Teia Firme: five payments made for Woodgrain Lda (5,911.46: EDP, Versatil Razao, two transfers, U Deck) moved from Partner drawings to Loan to Woodgrain Lda')");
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
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-woodgrain-loan.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "woodgrain-loan-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
