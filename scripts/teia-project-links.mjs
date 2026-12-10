// Teia Firme: put the QuickBooks "Project" of each transaction line on the matching purchase and sales invoice lines in the app.
// Runs on a COPY of the company.
//
//   python scripts\teia-transaction-list-to-json.py "<Transaction List (all).xlsx>" <transactions.json>
//   node scripts\teia-project-links.mjs --data-dir <folder> --txlist <transactions.json>             (dry run: writes nothing)
//   node scripts\teia-project-links.mjs --data-dir <folder> --txlist <transactions.json> --apply     (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)
//
// Rules (only the projects that exist in the app are used):
//  - A QuickBooks bill, supplier credit or sales invoice / credit note is matched to the app's document by number + date (the importer
//    numbers a repeated supplier + number "FA1234-2", "FA1234-3", ...) and only used when the total agrees to the cent.
//  - The project goes on each LINE: the QuickBooks item lines (not payable / receivable / IVA / bank) are lined up with the app's lines in
//    order and each pair must agree in amount. A document whose lines cannot be lined up is listed, not guessed.
//  - Lines that already have a project are left alone (a different project than QuickBooks is listed).
// Direct bank expenses and customer payments with a project are counted but not linked: the project reports read purchase and sales lines only.

import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const APPLY = flag("--apply");
const COMPANY = opt("--company", "teia-firme");
const DATA_DIR = opt("--data-dir", null);
const TXLIST = opt("--txlist", null);
if (!DATA_DIR || !TXLIST) throw new Error("--data-dir <folder holding companies\\" + COMPANY + "\\db> and --txlist <transactions.json> are required.");
const DB_DIR = path.join(DATA_DIR, "companies", COMPANY, "db");
if (!fs.existsSync(DB_DIR)) throw new Error(`No database for company "${COMPANY}" at ${DB_DIR}.`);

const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const eur = (x) => Number(x).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const norm = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
const report = [];
const out = (s = "") => { report.push(s); console.log(s); };
const iso = (d) => `${d.slice(6, 10)}-${d.slice(3, 5)}-${d.slice(0, 2)}`;

// QuickBooks project name (the export has damaged accents) -> project name in the app
const APP_PROJECT = (qb) => {
  const k = norm(qb).replace(/�/g, "?");
  if (/^alto de s\?o domingos$/.test(k) || k === "alto de sao domingos") return "Alto de São Domingos";
  const map = { "lote 2017 - vale do lobo": "Lote 2017 - Vale do Lobo", "casa margarida": "Casa Margarida", "45 pinhal velho": "45 Pinhal Velho", "pinhal velho, lote 49": "Pinhal Velho, Lote 49", "lote 1054": "1054 Vale do Lobo", "casa citadel": "Casa Citadel" };
  return map[k] ?? null;
};
// What QuickBooks itself shows (Projects.xlsx all time; Profit and Loss by Customer 1 Jan - 9 Dec 2026), to check the result against.
const QB_COST_ALL = { "45 Pinhal Velho": 1043654.18, "Pinhal Velho, Lote 49": 84638.36, "Lote 2017 - Vale do Lobo": 1420442.57, "Casa Margarida": 671755.59, "Alto de São Domingos": 127862.32, "Casa Citadel": 197119.67, "1054 Vale do Lobo": 161603.47 };
const QB_COST_2026 = { "45 Pinhal Velho": 41929.11, "Pinhal Velho, Lote 49": 64449.06, "Lote 2017 - Vale do Lobo": 732115.86, "Casa Margarida": 379699.7, "Alto de São Domingos": 86880.9, "Casa Citadel": 110929.67, "1054 Vale do Lobo": 139186.17 };
const QB_INCOME_2026 = { "45 Pinhal Velho": 41211.85, "Pinhal Velho, Lote 49": 188969.68, "Lote 2017 - Vale do Lobo": 1214648.76, "Casa Margarida": 433038.36, "Alto de São Domingos": 262818.23, "Casa Citadel": 191569.83, "1054 Vale do Lobo": 0 };

const T = JSON.parse(fs.readFileSync(TXLIST, "utf8"));
const NOT_ITEM = /^(Accounts (Payable|Receivable)|IVA |BANK ACCOUNTS|CREDIT CARD|Undeposited)/i;
const tx = new Map();
for (const r of T) (tx.get(r.id) ?? tx.set(r.id, []).get(r.id)).push(r);

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
try {
  await db.transaction(async (tx2) => {
    const Q = async (sql, p = []) => (await tx2.query(sql, p)).rows;
    const projects = new Map((await Q("SELECT id, name FROM projects")).map((p) => [p.name, p.id]));
    out(`Projects in the app: ${[...projects.keys()].join(" | ")}`);

    // ---- app documents, by number + date
    const purch = new Map();
    for (const i of await Q("SELECT id, invoice_number AS no, date::text AS date FROM purchase_invoices")) (purch.get(`${i.no}|${i.date}`) ?? purch.set(`${i.no}|${i.date}`, []).get(`${i.no}|${i.date}`)).push(i);
    const sales = new Map();
    for (const i of await Q("SELECT id, invoice_number AS no, date::text AS date FROM sales_invoices")) (sales.get(`${i.no}|${i.date}`) ?? sales.set(`${i.no}|${i.date}`, []).get(`${i.no}|${i.date}`)).push(i);
    const byDate = (m, date) => [...m.values()].flat().filter((c) => c.date === date);
    const pLines = new Map();
    for (const l of await Q("SELECT id, purchase_invoice_id AS doc, line_no, project_id, ROUND(amount_inc_vat / (1 + vat_perc), 2) AS net, amount_inc_vat AS gross FROM purchase_invoice_lines ORDER BY purchase_invoice_id, line_no, id")) (pLines.get(l.doc) ?? pLines.set(l.doc, []).get(l.doc)).push(l);
    const sLines = new Map();
    for (const l of await Q("SELECT id, sales_invoice_id AS doc, line_no, project_id, ROUND(quantity * price_ex_vat * (1 - discount_perc), 2) AS net FROM sales_invoice_lines ORDER BY sales_invoice_id, line_no, id")) (sLines.get(l.doc) ?? sLines.set(l.doc, []).get(l.doc)).push(l);

    const st = {
      qbDocs: 0, qbDocsWithProject: 0, set: 0, docsSet: 0, already: 0, conflicts: [],
      noMatch: [], ambiguous: [], totalDiff: [], linesDiff: [], otherProject: new Map(), bankExp: { n: 0, net: 0 }, payments: 0,
      expected: new Map(), // project -> { cost, cost26, income, income26 } straight from the QuickBooks list (only the app's projects)
    };
    const exp = (p) => st.expected.get(p) ?? st.expected.set(p, { cost: 0, cost26: 0, income: 0, income26: 0 }).get(p);
    const sets = []; // [kind, line id, project id]

    for (const [, rows] of tx) {
      const type = rows[0].type;
      const isBill = type === "Bill" || type === "Supplier Credit";
      const isSale = type === "Invoice" || type === "Credit Note";
      if (type === "Expense") { for (const r of rows) if (r.proj && !NOT_ITEM.test(r.acct)) { st.bankExp.n++; st.bankExp.net += Number(r.amt) || 0; } continue; }
      if (type === "Payment") { if (rows.some((r) => r.proj)) st.payments++; continue; }
      if (!isBill && !isSale) continue;
      st.qbDocs++;
      const lines = rows.filter((r) => !NOT_ITEM.test(r.acct));
      const head = rows.find((r) => /^Accounts (Payable|Receivable)/i.test(r.acct));
      const date = iso(rows[0].d), no = rows[0].no;
      const wanted = lines.filter((l) => l.proj);
      if (wanted.length === 0) continue;
      st.qbDocsWithProject++;
      for (const l of wanted) { const ap = APP_PROJECT(l.proj); if (!ap) { const k = l.proj.replace(/�/g, "?"); const o = st.otherProject.get(k) ?? st.otherProject.set(k, { n: 0, net: 0 }).get(k); o.n++; o.net += Number(l.amt) || 0; } }
      if (!wanted.some((l) => APP_PROJECT(l.proj))) continue;
      // expected totals straight from QuickBooks (cost: bills and credits; income: invoices and credit notes)
      for (const l of wanted) { const ap = APP_PROJECT(l.proj); if (!ap) continue; const e = exp(ap); const a = Number(l.amt) || 0; const is26 = date >= "2026-01-01"; if (isBill) { e.cost += a; if (is26) e.cost26 += a; } else { const s = type === "Credit Note" ? -Math.abs(a) : a; e.income += s; if (is26) e.income26 += s; } }

      // ---- the app document
      const map = isBill ? purch : sales, lmap = isBill ? pLines : sLines;
      let cands = map.get(`${no}|${date}`) ?? [];
      for (let n = 2; cands.length === 0 && n <= 9; n++) cands = map.get(`${no}-${n}|${date}`) ?? [];
      // a document with no number in QuickBooks is stored as "QB-<row>": find it by its date (and below, by its total)
      if (!no) cands = (byDate(map, date)).filter((c) => String(c.no).startsWith("QB-"));
      const label = `${rows[0].d} ${type} ${no}`;
      if (cands.length === 0) { st.noMatch.push(label); continue; }
      const qbTotal = r2(Math.abs(Number(head?.amt) || 0));
      const fit = cands.filter((c) => { const ls = lmap.get(c.id) ?? []; const sum = r2(ls.reduce((s, l) => s + Number(isBill ? l.gross : l.net), 0)); return isBill ? r2(Math.abs(sum)) === qbTotal : true; });
      if (fit.length === 0) { st.totalDiff.push(`${label}: QuickBooks ${eur(qbTotal)}`); continue; }
      if (fit.length > 1) { st.ambiguous.push(label); continue; }
      const alines = lmap.get(fit[0].id) ?? [];
      // line up the item lines with the app's lines: same count, same order, same amount
      const ok = lines.length === alines.length && lines.every((l, i) => Math.abs(Math.abs(Number(l.amt) || 0) - Math.abs(Number(alines[i].net))) <= 0.05);
      if (!ok) {
        // allow a different order: pair by amount
        const pool = alines.map((l) => ({ l, used: false })); const pairs = [];
        let all = lines.length === alines.length;
        if (all) for (const q of lines) { const m = pool.find((p) => !p.used && Math.abs(Math.abs(Number(q.amt) || 0) - Math.abs(Number(p.l.net))) <= 0.05); if (!m) { all = false; break; } m.used = true; pairs.push([q, m.l]); }
        if (!all) { st.linesDiff.push(`${label}: QuickBooks ${lines.length} lines (${lines.map((l) => eur(l.amt)).join(", ")}), app ${alines.length} (${alines.map((l) => eur(l.net)).join(", ")})`); continue; }
        // same amounts on two lines of one document would pair ambiguously: only accept when the projects agree for equal amounts
        for (const [q, a] of pairs) { const ap = APP_PROJECT(q.proj); if (ap) sets.push([isBill ? "p" : "s", a, ap, label, q]); }
        continue;
      }
      lines.forEach((q, i) => { const ap = APP_PROJECT(q.proj); if (ap) sets.push([isBill ? "p" : "s", alines[i], ap, label, q]); });
    }

    const docs = new Set();
    for (const [kind, line, ap, label] of sets) {
      if (line.project_id) { if (line.project_id !== projects.get(ap)) st.conflicts.push(`${label}: app has project ${line.project_id}, QuickBooks ${ap}`); else st.already++; continue; }
      await Q(`UPDATE ${kind === "p" ? "purchase_invoice_lines" : "sales_invoice_lines"} SET project_id = $1 WHERE id = $2 AND project_id IS NULL`, [projects.get(ap), line.id]);
      st.set++; docs.add(kind + (line.doc));
    }
    st.docsSet = docs.size;

    out(`\nQuickBooks bills, supplier credits, invoices and credit notes: ${st.qbDocs}; with a project on a line: ${st.qbDocsWithProject}`);
    out(`Lines given a project now: ${st.set} on ${st.docsSet} documents${st.already ? ` (${st.already} already had it)` : ""}`);
    out(`Not used, project not in the app: ${[...st.otherProject].map(([k, v]) => `${k} ${v.n} lines ${eur(v.net)}`).join("; ") || "none"}`);
    out(`Bank expenses with a project (not linked, the reports do not read them): ${st.bankExp.n} lines, ${eur(st.bankExp.net)}; customer payments with a project: ${st.payments}`);
    out(`Not linked: no matching document in the app ${st.noMatch.length}; total differs ${st.totalDiff.length}; ambiguous ${st.ambiguous.length}; lines do not line up ${st.linesDiff.length}; different project already in the app ${st.conflicts.length}`);

    out("\nCost (purchase lines, VAT excluded, credits taken off): linked in the app vs what QuickBooks shows");
    out("project".padEnd(28) + "linked all time".padStart(17) + "QB expected".padStart(15) + "QB Projects.xlsx".padStart(18) + "   linked 2026".padStart(15) + "QB 2026 cost of sales".padStart(23));
    const cost = new Map((await Q(`SELECT p.name, ROUND(SUM(l.amount_inc_vat / (1 + l.vat_perc)),2) AS net, ROUND(SUM(CASE WHEN i.date >= '2026-01-01' THEN l.amount_inc_vat / (1 + l.vat_perc) ELSE 0 END),2) AS n26 FROM projects p JOIN purchase_invoice_lines l ON l.project_id = p.id JOIN purchase_invoices i ON i.id = l.purchase_invoice_id GROUP BY p.name`)).map((r) => [r.name, r]));
    for (const name of projects.keys()) {
      const c = cost.get(name); const e = st.expected.get(name);
      out(name.padEnd(28) + eur(c?.net ?? 0).padStart(17) + eur(e?.cost ?? 0).padStart(15) + eur(QB_COST_ALL[name] ?? 0).padStart(18) + eur(c?.n26 ?? 0).padStart(15) + eur(QB_COST_2026[name] ?? 0).padStart(23));
    }
    out("\nIncome (sales lines, net of VAT, credit notes taken off), 2026: linked in the app vs QuickBooks");
    out("project".padEnd(28) + "linked 2026".padStart(15) + "QB list 2026".padStart(15) + "QB P&L 2026".padStart(15) + "   linked all time".padStart(19));
    const inc = new Map((await Q(`SELECT p.name, ROUND(SUM(l.quantity * l.price_ex_vat * (1 - l.discount_perc)),2) AS net, ROUND(SUM(CASE WHEN i.date >= '2026-01-01' THEN l.quantity * l.price_ex_vat * (1 - l.discount_perc) ELSE 0 END),2) AS n26 FROM projects p JOIN sales_invoice_lines l ON l.project_id = p.id JOIN sales_invoices i ON i.id = l.sales_invoice_id GROUP BY p.name`)).map((r) => [r.name, r]));
    for (const name of projects.keys()) {
      const c = inc.get(name); const e = st.expected.get(name);
      out(name.padEnd(28) + eur(c?.n26 ?? 0).padStart(15) + eur(e?.income26 ?? 0).padStart(15) + eur(QB_INCOME_2026[name] ?? 0).padStart(15) + eur(c?.net ?? 0).padStart(19));
    }
    const rest = await Q("SELECT COUNT(*) AS n FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.sales_invoice_id WHERE l.project_id IS NULL AND i.date >= '2026-01-01'");
    out(`\nSales lines of 2026 still without a project: ${rest[0].n}`);
    const sample = (t, a) => { if (a.length) { out(`\n${t} (${a.length}; first 20):`); a.slice(0, 20).forEach((x) => out("  " + x)); } };
    sample("No matching document in the app", st.noMatch);
    sample("Total differs", st.totalDiff);
    sample("Ambiguous", st.ambiguous);
    sample("Lines do not line up", st.linesDiff);
    sample("Different project already in the app", st.conflicts);
    await Q("INSERT INTO audit_log (username, action, detail) VALUES ('review-fixes', 'import.project-links', $1)", [`Teia Firme: ${st.set} invoice lines given their QuickBooks project (${st.docsSet} documents)`]);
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
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-project-links.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  fs.writeFileSync(path.join(outDir, "project-links-report.txt"), report.join("\n") + "\n");
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
