// Builds a brand-new company database exactly as the app does on first open (lib/db.ts: migrations, db/seed.sql,
// the chart of the business template, the company name, db/profiles/<slug>.sql), in a data folder of your choice.
// Used to prepare an import (scripts/import-teia-quickbooks.mjs) for a company whose server copy is still empty.
//
//   node scripts/build-fresh-company.mjs --data-dir <folder> --slug woodgrain --name Woodgrain --template W
//
// The company folder <data-dir>\companies\<slug>\db must not exist. The data folder also gets a companies.json entry
// for the company if it has none.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { PGlite } from "@electric-sql/pglite";

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const DATA = opt("--data-dir", null), SLUG = opt("--slug", null), NAME = opt("--name", null), TEMPLATE = opt("--template", null);
if (!DATA || !SLUG || !NAME || !TEMPLATE) throw new Error("Usage: node scripts/build-fresh-company.mjs --data-dir <folder> --slug <slug> --name <name> --template <C|W|I|K|P>");
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dbDir = path.join(DATA, "companies", SLUG, "db");
if (fs.existsSync(dbDir)) throw new Error(`${dbDir} already exists.`);
fs.mkdirSync(dbDir, { recursive: true });

const db = new PGlite(dbDir, { parsers: { 1082: (v) => v } });
await db.waitReady;
await db.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
const migDir = path.join(root, "db", "migrations");
for (const file of fs.readdirSync(migDir).filter((f) => f.endsWith(".sql")).sort())
  await db.exec(fs.readFileSync(path.join(migDir, file), "utf8") + `\nINSERT INTO _migrations (name) VALUES ('${file}');`);
const profileFile = path.join(root, "db", "profiles", `${SLUG}.sql`);
await db.exec(
  fs.readFileSync(path.join(root, "db", "seed.sql"), "utf8") + "\n" +
    fs.readFileSync(path.join(root, "db", "charts", `${TEMPLATE}.sql`), "utf8") +
    `\nUPDATE app_settings SET company_name = '${NAME.replace(/'/g, "''")}' WHERE id = 1;\n` +
    (fs.existsSync(profileFile) ? fs.readFileSync(profileFile, "utf8") : "") +
    `\nINSERT INTO _migrations (name) VALUES ('__seed__');`
);
await db.close();

const cj = path.join(DATA, "companies.json");
const list = fs.existsSync(cj) ? JSON.parse(fs.readFileSync(cj, "utf8")) : [];
if (!list.some((c) => c.slug === SLUG)) { list.push({ slug: SLUG, name: NAME, description: "" }); fs.writeFileSync(cj, JSON.stringify(list, null, 2)); }
console.log(`Built ${SLUG} (template ${TEMPLATE}) in ${dbDir}`);
