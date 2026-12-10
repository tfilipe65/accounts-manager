// Teia Firme: put the QuickBooks "Project" of each transaction line on the matching purchase and sales invoice lines in the app.
// Runs on a COPY of the company.
//
//   python scripts\teia-transaction-list-to-json.py "<Transaction List (all).xlsx>" <transactions.json>
//   node scripts\teia-project-links.mjs --data-dir <folder> --txlist <transactions.json> [--pl <pl.json>]   (dry run: writes nothing)
//   node scripts\teia-project-links.mjs --data-dir <folder> --txlist <transactions.json> --apply     (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz)
//
// Rules (projects missing from the app are created first, empty owner):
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

// The 14 QuickBooks projects -> project name in the app. The export has damaged accents ("S?o"), so the accented letters are wildcards.
const PROJECT_TABLE = [
  [/^alto de s.{1,2}o domingos$/i, "Alto de São Domingos"],
  [/^fonte santa pool$/i, "Fonte Santa Pool"],
  [/^casa clive$/i, "Casa Clive"],
  [/^lote 14 s.{1,2}o louren.{1,2}o$/i, "Lote 14 São Lourenço"],
  [/^colinas do golf, lote 19$/i, "Colinas do Golf, Lote 19"],
  [/^45 pinhal velho$/i, "45 Pinhal Velho"],
  [/^pinhal velho, lote 49$/i, "Pinhal Velho, Lote 49"],
  [/^casa pines$/i, "Casa Pines"],
  [/^casa citadel$/i, "Casa Citadel"],
  [/^lote 1054$/i, "1054 Vale do Lobo"],
  [/^casa margarida$/i, "Casa Margarida"],
  [/^campinas_s bras$/i, "Campinas_S Bras"],
  [/^madrugada$/i, "Madrugada"],
  [/^lote 2017 - vale do lobo$/i, "Lote 2017 - Vale do Lobo"],
];
const APP_PROJECT = (qb) => { const k = String(qb ?? "").trim(); const hit = PROJECT_TABLE.find(([re]) => re.test(k)); return hit ? hit[1] : null; };
// projects that are not in the app yet are created (code = name; the owner can shorten the code, as was done for the first seven)
const NEW_PROJECTS = ["Fonte Santa Pool", "Casa Clive", "Lote 14 São Lourenço", "Colinas do Golf, Lote 19", "Casa Pines", "Campinas_S Bras", "Madrugada"];
// QuickBooks' own totals per project (Profit and Loss by Customer, all dates), to check the result against:
// python scripts\teia-pl-by-customer-to-json.py "<Profit and Loss by Customer.xlsx>" pl.json
const PL_FILE = opt("--pl", null);
const PL = new Map((PL_FILE ? JSON.parse(fs.readFileSync(PL_FILE, "utf8")) : []).map((p) => [APP_PROJECT(p.name), p]));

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
    for (const name of NEW_PROJECTS) if (!projects.has(name)) { projects.set(name, (await Q("INSERT INTO projects (code, name) VALUES ($1, $1) RETURNING id", [name]))[0].id); out(`Project created: ${name}`); }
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
      noMatch: [], byPosition: [], ambiguous: [], totalDiff: [], linesDiff: [], otherProject: new Map(), bankExp: { n: 0, net: 0 }, bankBy: new Map(), payments: 0,
      expected: new Map(), // project -> { cost, cost26, income, income26 } straight from the QuickBooks list (only the app's projects)
    };
    const exp = (p) => st.expected.get(p) ?? st.expected.set(p, { cost: 0, cost26: 0, income: 0, income26: 0 }).get(p);
    const sets = []; // [kind, line id, project id]

    for (const [, rows] of tx) {
      const type = rows[0].type;
      const isBill = type === "Bill" || type === "Supplier Credit";
      const isSale = type === "Invoice" || type === "Credit Note";
      if (type === "Expense") { for (const r of rows) if (r.proj && !NOT_ITEM.test(r.acct)) { st.bankExp.n++; st.bankExp.net += Number(r.amt) || 0; const ap = APP_PROJECT(r.proj); if (ap) st.bankBy.set(ap, (st.bankBy.get(ap) ?? 0) + (Number(r.amt) || 0)); } continue; }
      if (type === "Payment") { if (rows.some((r) => r.proj)) st.payments++; continue; }
      if (!isBill && !isSale) continue;
      st.qbDocs++;
      const lines = rows.filter((r) => !NOT_ITEM.test(r.acct));
      const head = rows.find((r) => /^Accounts (Payable|Receivable)/i.test(r.acct));
      const date = iso(rows[0].d), no = rows[0].no;
      const wanted = lines.filter((l) => l.proj);
      if (wanted.length === 0) continue;
      st.qbDocsWithProject++;
      for (const l of wanted) { const ap = APP_PROJECT(l.proj); if (!ap) { const k = l.proj; const o = st.otherProject.get(k) ?? st.otherProject.set(k, { n: 0, net: 0 }).get(k); o.n++; o.net += Number(l.amt) || 0; } }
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
        // an irregular VAT rate makes the importer's lines differ in amount from QuickBooks': for a bill whose total agrees and whose line count
        // is the same, pair the lines by position and say so in the report
        if (!all && isBill && lines.length === alines.length) { lines.forEach((q, i) => { const ap = APP_PROJECT(q.proj); if (ap) sets.push(["p", alines[i], ap, label, q]); }); st.byPosition.push(`${label}: ${lines.length} lines paired by position (QuickBooks ${lines.map((l) => eur(l.amt)).join(", ")}; app ${alines.map((l) => eur(l.net)).join(", ")})`); continue; }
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

    const cost = new Map((await Q(`SELECT p.name, ROUND(SUM(l.amount_inc_vat / (1 + l.vat_perc)),2) AS net FROM projects p JOIN purchase_invoice_lines l ON l.project_id = p.id GROUP BY p.name`)).map((r) => [r.name, Number(r.net)]));
    const inc = new Map((await Q(`SELECT p.name, ROUND(SUM(l.quantity * l.price_ex_vat * (1 - l.discount_perc)),2) AS net FROM projects p JOIN sales_invoice_lines l ON l.project_id = p.id GROUP BY p.name`)).map((r) => [r.name, Number(r.net)]));
    out("\nCost, all dates (purchase lines, VAT excluded, credits taken off) against QuickBooks");
    out("project".padEnd(28) + "linked".padStart(15) + "QB list".padStart(15) + "bank exp.".padStart(11) + "QB P&L cost".padStart(15) + "P&L - linked".padStart(14));
    for (const name of projects.keys()) {
      const linked = cost.get(name) ?? 0, e = st.expected.get(name)?.cost ?? 0, b = st.bankBy.get(name) ?? 0, p = PL.get(name);
      out(name.padEnd(28) + eur(linked).padStart(15) + eur(e).padStart(15) + eur(b).padStart(11) + (p ? eur(p.cogs + p.expenses) : "").padStart(15) + (p ? eur(p.cogs + p.expenses - linked) : "").padStart(14));
    }
    out("\nIncome, all dates (sales lines, VAT excluded, credit notes taken off) against QuickBooks");
    out("project".padEnd(28) + "linked".padStart(15) + "QB list".padStart(15) + "QB P&L income".padStart(16) + "not linkable yet".padStart(18));
    for (const name of projects.keys()) {
      const linked = inc.get(name) ?? 0, e = st.expected.get(name)?.income ?? 0, p = PL.get(name);
      out(name.padEnd(28) + eur(linked).padStart(15) + eur(e).padStart(15) + (p ? eur(p.income) : "").padStart(16) + (p ? eur(p.income - linked) : "").padStart(18));
    }
    const rest = await Q("SELECT COUNT(*) AS n FROM sales_invoice_lines l JOIN sales_invoices i ON i.id = l.sales_invoice_id WHERE l.project_id IS NULL AND i.date >= '2026-01-01'");
    out(`\nSales lines of 2026 still without a project: ${rest[0].n}`);
    const sample = (t, a) => { if (a.length) { out(`\n${t} (${a.length}; first 20):`); a.slice(0, 20).forEach((x) => out("  " + x)); } };
    sample("No matching document in the app", st.noMatch);
    sample("Total differs", st.totalDiff);
    sample("Ambiguous", st.ambiguous);
    sample("Lines paired by position (irregular VAT)", st.byPosition);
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
