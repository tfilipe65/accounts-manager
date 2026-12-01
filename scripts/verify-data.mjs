// Prints a "fingerprint" of every company's data in a data folder, to prove that a migration copied everything.
// Run it on the desktop PC (app CLOSED) and on the server (app STOPPED) and compare: every line must match exactly.
//
//   node scripts/verify-data.mjs [data-folder]                   (on the PC; default: the desktop app's own folder)
//   docker compose run --rm accounts node /app/tools/verify-data.mjs /data      (on the server, container stopped)
//
// The databases allow ONE program at a time, so close the app (or stop the server) first. Nothing is changed:
// the databases are only read.
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
// the database library lives next to the server in the bundle (server/node_modules), or in the project's node_modules
const requireFrom = [path.join(here, "..", "server", "package.json"), path.join(here, "..", "package.json")].find((p) => fs.existsSync(path.join(path.dirname(p), "node_modules", "@electric-sql")));
if (!requireFrom) throw new Error("Cannot find @electric-sql/pglite next to this script.");
const { PGlite } = createRequire(requireFrom)("@electric-sql/pglite");

const dataDir =
  process.argv[2] ||
  process.env.ACCOUNTS_DATA_DIR ||
  path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), ".local", "share"), "net.algarvebuilders.accounts-manager");
const companiesDir = path.join(dataDir, "companies");
if (!fs.existsSync(companiesDir)) throw new Error(`No companies folder in ${dataDir}`);

const eur = (v) => Number(v ?? 0).toFixed(2);
let bad = 0;
console.log(`Data folder: ${dataDir}`);
for (const slug of fs.readdirSync(companiesDir).sort()) {
  const dbDir = path.join(companiesDir, slug, "db");
  if (!fs.existsSync(dbDir)) continue;
  try {
    const db = new PGlite(dbDir, { parsers: { 1082: (v) => v } });
    await db.waitReady;
    const one = async (sql) => (await db.query(sql)).rows[0];
    const c = await one(`SELECT
      (SELECT COUNT(*) FROM customers) AS customers, (SELECT COUNT(*) FROM suppliers) AS suppliers, (SELECT COUNT(*) FROM projects) AS projects,
      (SELECT COUNT(*) FROM sales_invoices) AS sales, (SELECT COUNT(*) FROM purchase_invoices) AS purchases,
      (SELECT COUNT(*) FROM bank_transactions) AS bank, (SELECT COUNT(*) FROM journal_entries) AS journal,
      (SELECT COUNT(*) FROM accounts) AS accounts, (SELECT COUNT(*) FROM users) AS users`);
    const m = await one(`SELECT
      (SELECT COALESCE(SUM(in_amount + in_vat), 0) FROM bank_transactions) AS money_in,
      (SELECT COALESCE(SUM(out_amount + out_vat), 0) FROM bank_transactions) AS money_out,
      (SELECT COALESCE(SUM(amount_inc_vat), 0) FROM purchase_invoice_lines) AS purchase_total,
      (SELECT COALESCE(SUM(quantity * price_ex_vat * (1 - discount_perc) * (1 + vat_perc)), 0) FROM sales_invoice_lines) AS sales_total`);
    // one hash over every bank entry, invoice and journal line: any missing or changed row changes it
    const hash = crypto.createHash("sha256");
    for (const sql of [
      "SELECT id, bank_account_id, payment_date::text, in_amount, in_vat, out_amount, out_vat, COALESCE(description,'') AS d, COALESCE(sales_invoice_id,0) AS s, COALESCE(purchase_invoice_id,0) AS p, COALESCE(account_no,0) AS a FROM bank_transactions ORDER BY id",
      "SELECT id, invoice_number, date::text, customer_id FROM sales_invoices ORDER BY id",
      "SELECT id, invoice_number, date::text, supplier_id FROM purchase_invoices ORDER BY id",
      "SELECT id, date::text, account_no, debit, credit FROM journal_entries ORDER BY id",
    ]) {
      for (const r of (await db.query(sql)).rows) hash.update(JSON.stringify(Object.values(r)) + "\n");
    }
    console.log(
      `${slug.padEnd(24)} customers ${c.customers} suppliers ${c.suppliers} projects ${c.projects} | sales ${c.sales} purchases ${c.purchases} bank ${c.bank} journal ${c.journal} | ` +
        `in ${eur(m.money_in)} out ${eur(m.money_out)} purchases ${eur(m.purchase_total)} sales ${eur(m.sales_total)} | users ${c.users} | hash ${hash.digest("hex").slice(0, 16)}`
    );
    await db.close();
  } catch (e) {
    bad++;
    console.log(`${slug.padEnd(24)} COULD NOT BE READ: ${e instanceof Error ? e.message : e}`);
  }
}
if (bad) process.exitCode = 1;
