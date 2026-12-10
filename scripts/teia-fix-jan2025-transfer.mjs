// Teia Firme: the savings transfer of 28-29 Jan 2025 was entered in QuickBooks as deposits against Retained Earnings (and 28.12 as
// "Uncategorised Income"). It is one transfer from TOTA (4103) to BCP Savings (4104): 4,746.33 out on 28 Jan, received on 29 Jan in
// eight pieces (Sav FA1, FA2, FA3, FA4, FA5, FA6, FA177, FA186). The other batches of that kind are booked on 4106 "Transfers between
// own accounts" (many-to-one, no transfer_id); this one is moved there too. Bank balances do not change.
//
//   node scripts\teia-fix-jan2025-transfer.mjs --data-dir <folder>                         (dry run: writes nothing)
//   node scripts\teia-fix-jan2025-transfer.mjs --data-dir <folder> --apply                 (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)
// Runs on a COPY. Stops unless it finds exactly the nine entries described above.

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

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;
    const one = async (sql, p = []) => (await Q(sql, p))[0];
    const TOTA = 2, SAV = 4; // bank_accounts.id of ledger 4103 and 4104

    const rows = await Q(`SELECT id, bank_account_id, payment_date::text AS d, description, in_amount, in_vat, out_amount, out_vat, account_no, transfer_id, split_id
      FROM bank_transactions
      WHERE (bank_account_id = $1 AND payment_date = '2025-01-28' AND description LIKE 'LOTE TRF CRED SEPA+ -Savings Algarve Grup%' AND account_no = 8202)
         OR (bank_account_id = $2 AND payment_date = '2025-01-29' AND description LIKE 'TRF. P O  TEIA FIRME UNIPESSOAL LDA   Sav FA%' AND account_no IN (8202, 1202))
      ORDER BY id`, [TOTA, SAV]);
    const outs = rows.filter((r) => r.bank_account_id === TOTA), ins = rows.filter((r) => r.bank_account_id === SAV);
    const outSum = r2(outs.reduce((s, r) => s + Number(r.out_amount) + Number(r.out_vat), 0));
    const inSum = r2(ins.reduce((s, r) => s + Number(r.in_amount) + Number(r.in_vat), 0));
    out(`Found ${outs.length} entry out of TOTA (${eur(outSum)}) and ${ins.length} entries into BCP Savings (${eur(inSum)}).`);
    if (outs.length !== 1 || ins.length !== 8 || outSum !== 4746.33 || inSum !== 4746.33) throw new Error("Not the nine entries expected (1 out of 4,746.33, 8 in adding up to 4,746.33). Stopping.");
    if (rows.some((r) => r.transfer_id || r.split_id)) throw new Error("One of the entries is already part of a transfer or split. Stopping.");

    const bal = async (no) => Number((await one(`SELECT ROUND(COALESCE((SELECT SUM(in_amount + in_vat - out_amount - out_vat) FROM bank_transactions WHERE account_no = $1),0),2) AS v`, [no])).v);
    const bankBal = async (id) => Number((await one(`SELECT ROUND(COALESCE(SUM(in_amount + in_vat - out_amount - out_vat),0),2) AS v FROM bank_transactions WHERE bank_account_id = $1`, [id])).v);
    const before = { tota: await bankBal(TOTA), sav: await bankBal(SAV), a8202: await bal(8202), a1202: await bal(1202), a4106: await bal(4106) };
    out(`Before: TOTA ${eur(before.tota)}, BCP Savings ${eur(before.sav)}; entries on 8202 ${eur(before.a8202)}, on 1202 ${eur(before.a1202)}, on 4106 ${eur(before.a4106)} (bank-entry side, money in positive)`);
    for (const r of rows) out(`  ${r.d}  ${String(r.id).padStart(6)}  ${r.bank_account_id === TOTA ? "TOTA out " : "Savings in"} ${eur(Number(r.in_amount) + Number(r.out_amount)).padStart(10)}  on ${r.account_no}  ${r.description.replace(/\s+/g, " ").slice(0, 60)}`);

    await Q("UPDATE bank_transactions SET account_no = 4106 WHERE id = ANY($1::int[])", [rows.map((r) => r.id)]);

    const after = { tota: await bankBal(TOTA), sav: await bankBal(SAV), a8202: await bal(8202), a1202: await bal(1202), a4106: await bal(4106) };
    out(`\nAfter:  TOTA ${eur(after.tota)}, BCP Savings ${eur(after.sav)}; entries on 8202 ${eur(after.a8202)}, on 1202 ${eur(after.a1202)}, on 4106 ${eur(after.a4106)}`);
    if (after.tota !== before.tota || after.sav !== before.sav) throw new Error("A bank balance changed. Stopping.");
    if (r2(after.a4106 - before.a4106) !== 0) throw new Error("The transfer account does not net to zero. Stopping.");
    out(`\n2025 Other income and gains (1202) down by 28.12; Retained earnings (8202) up by 28.12 credit net; bank balances unchanged; 4106 nets to zero.`);
    out("QuickBooks still has these entries on Retained Earnings and Uncategorised Income: to match, change the nine entries there to a transfer from TOTA to BCP Savings.");
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.review-fixes', 'Teia Firme: savings transfer of 28-29 Jan 2025 (4,746.33, TOTA to BCP Savings) moved from Retained earnings / Other income to Transfers between own accounts')");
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
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-savings-transfer.tar.gz`; // letters and dashes only after the time: the app's backup list hides other names
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "jan2025-transfer-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
