// Teia Firme: re-point 2026 supplier payments to the invoices (and credit notes) QuickBooks applied them to.
//
// WHY: the QuickBooks journal has no link between a Bill Payment and the bills it settles. The importer guessed (reference in the text,
// else exact amount, else oldest first) and applied credit notes to "the oldest invoice that can take them", which shifted cash
// allocations along a supplier's history. Payments whose text does not name the invoice (e.g. "PAG Varios") were therefore often tied
// to the wrong invoices. Each payment's real applications were read from the QuickBooks payment screens (read only) into a JSON file:
//   { "<Supplier>|<dd-mm-yyyy>|<total>": "<txnId>:<NUM>=<amount>,<NUM>=<amount>,..." }
//
// WHAT IT DOES, per payment found in that file (cash total of the payment never changes):
//   - the bank lines of the payment become one line per QuickBooks bill: bill amount applied less the credit notes applied to it
//   - each credit note QuickBooks applied in that payment is linked (credit_for_invoice_id) to one bill of the same payment
//   - payments that already agree with QuickBooks are left alone; payments it cannot match safely are skipped and listed
// Bank balances, supplier totals and the trial balance do not change; only which invoice each payment settles.
//
//   node teia-fix-2026-payment-allocation.mjs --data-dir <folder> --qb <qb-results.json>                 (dry run: writes nothing)
//   node teia-fix-2026-payment-allocation.mjs --data-dir <folder> --qb <file> --apply                    (write)
//   ... --make-backup <folder>   after a successful run also write the company as a dated backup (.tar.gz) to restore in the app
//   ... --report-dir <folder>    write the before/after report (default: next to the --qb file)
// Runs on a COPY (<folder>\companies\teia-firme\db).

import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import crypto from "crypto";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const APPLY = flag("--apply");
const COMPANY = opt("--company", "teia-firme");
const DATA_DIR = opt("--data-dir", null);
const QB_FILE = opt("--qb", null);
if (!DATA_DIR || !QB_FILE) throw new Error("--data-dir <folder holding companies/" + COMPANY + "/db> and --qb <qb-results.json> are required.");
const DB_DIR = path.join(DATA_DIR, "companies", COMPANY, "db");
if (!fs.existsSync(DB_DIR)) throw new Error(`No database at ${DB_DIR}.`);
const REPORT_DIR = opt("--report-dir", path.dirname(path.resolve(QB_FILE)));
const QB_OPEN_FILE = opt("--qb-open", null); // QuickBooks open-bills list, one per line: Supplier|due|bill amount|open balance (evidence for where a freed credit note belongs)
const FROM = opt("--from", "2024-01-01"), TO = "2026-11-25"; // payments read from QuickBooks are looked up in this window

const c2 = (x) => Math.round((Number(x) + Number.EPSILON) * 100) / 100;
const eur = (x) => Number(x).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const norm = (n) => String(n).trim().split(/\s+/)[0].toUpperCase().replace(/-\d+$/, ""); // first word only (older QuickBooks readings cut numbers at the first space)
const normFull = (n) => String(n).trim().replace(/\s+/g, " ").toUpperCase().replace(/-\d+$/, "");
const ddmm = (d) => String(d).split("-").reverse().join("-");
const report = [];
const out = (s = "") => { report.push(s); console.log(s); };

const qb = JSON.parse(fs.readFileSync(QB_FILE, "utf8"));

const db = new PGlite(DB_DIR, { parsers: { 1082: (v) => v } });
await db.waitReady;

class DryRun extends Error {}
const skipped = [];   // { key, why }
const changes = [];   // per payment
let invChanged = [];
const overList = [];
const rereadExtra = new Set();
const unlinked = [];
const orphanList = []; // credit notes left open because no single bill can hold them
const expectedOver = new Set(); // invoices that hold cash QuickBooks left unapplied while the supplier has no open invoice left
try {
  await db.transaction(async (tx) => {
    const Q = async (sql, p = []) => (await tx.query(sql, p)).rows;

    const sups = await Q("SELECT id, name FROM suppliers");
    const supByName = new Map(sups.map((s) => [s.name, s.id]));
    const supName = new Map(sups.map((s) => [s.id, s.name]));
    const invs = await Q(`SELECT pi.id, pi.invoice_number num, pi.date, pi.supplier_id sid, pi.doc_type, pi.credit_for_invoice_id cf,
        COALESCE((SELECT SUM(amount_inc_vat) FROM purchase_invoice_lines l WHERE l.purchase_invoice_id = pi.id), 0) gross
      FROM purchase_invoices pi`);
    for (const i of invs) { i.gross = c2(i.gross); i.n = norm(i.num); i.nf = normFull(i.num); }
    const invById = new Map(invs.map((i) => [i.id, i]));
    const bySupNorm = new Map(); // sid|norm|type -> [inv]
    for (const i of invs) { const t = i.doc_type === "Credit Note" ? "C" : "I"; for (const k of [`${i.sid}|${i.n}|${t}`, `${i.sid}|F|${i.nf}|${t}`]) (bySupNorm.get(k) || bySupNorm.set(k, []).get(k)).push(i); }

    const settledSql = `SELECT pi.id, COALESCE((SELECT SUM(amount) FROM purchase_invoice_settlements s WHERE s.purchase_invoice_id = pi.id), 0) settled FROM purchase_invoices pi`;
    const before = new Map((await Q(settledSql)).map((r) => [r.id, c2(r.settled)]));
    const bankBefore = new Map((await Q(`SELECT bank_account_id b, ROUND(SUM(in_amount+in_vat-out_amount-out_vat),2) t FROM bank_transactions GROUP BY 1`)).map((r) => [r.b, Number(r.t)]));
    const supBefore = new Map((await Q(`SELECT pi.supplier_id s, ROUND(SUM(l.amount_inc_vat),2) g FROM purchase_invoices pi JOIN purchase_invoice_lines l ON l.purchase_invoice_id = pi.id GROUP BY 1`)).map((r) => [r.s, Number(r.g)]));
    const cashBefore = new Map((await Q(`SELECT pi.supplier_id s, ROUND(SUM(b.out_amount+b.out_vat-b.in_amount-b.in_vat),2) t FROM bank_transactions b JOIN purchase_invoices pi ON pi.id = b.purchase_invoice_id GROUP BY 1`)).map((r) => [r.s, Number(r.t)]));
    const creditsBefore = new Map((await Q(`SELECT supplier_id s, ROUND(SUM(CASE WHEN credit_for_invoice_id IS NOT NULL THEN 1 ELSE 0 END),0) n FROM purchase_invoices WHERE doc_type='Credit Note' GROUP BY 1`)).map((r) => [r.s, Number(r.n)]));

    // app payments in the period, grouped as a payment (split_id, else single line)
    const lines = await Q(`SELECT b.id, b.bank_account_id, b.payment_date d, b.description, b.split_id, b.reconciled, b.purchase_invoice_id pid,
          ROUND((b.out_amount+b.out_vat-b.in_amount-b.in_vat)::numeric,2) amt
        FROM bank_transactions b WHERE b.purchase_invoice_id IS NOT NULL AND b.payment_date BETWEEN $1 AND $2 ORDER BY b.id`, [FROM, TO]);
    const groups = new Map();
    for (const l of lines) {
      const sid = invById.get(l.pid).sid;
      const k = l.split_id || "s" + l.id;
      const g = groups.get(k) || { k, sid, d: l.d, bank: l.bank_account_id, split: l.split_id, lines: [] };
      g.lines.push({ ...l, amt: Number(l.amt) }); groups.set(k, g);
    }
    const byKey = new Map();
    for (const g of groups.values()) {
      g.total = c2(g.lines.reduce((s, l) => s + l.amt, 0));
      g.key = `${supName.get(g.sid)}|${ddmm(g.d)}|${g.total.toFixed(2)}`;
      (byKey.get(g.key) || byKey.set(g.key, []).get(g.key)).push(g);
    }

    const plans = [];
    for (const [key, raw] of Object.entries(qb)) {
      const skip = (why) => skipped.push({ key, why });
      if (typeof raw === "string" ? raw.startsWith("ERR") : !raw.lines || !raw.lines.length) { skip("QuickBooks screen could not be read"); continue; }
      let gs = byKey.get(key.split("#")[0]) || []; // "supplier|dd-mm-yyyy|total#2" lets two same-day same-amount payments both be given
      if (gs.length > 1) { // tell them apart by the invoice the payment was named after ("PAG FA2970")
        const first = String(typeof raw === "string" ? "" : (raw.lines[0] || {}).num || "").toUpperCase();
        const named = first ? gs.filter((g) => g.lines.some((l) => String(l.description).split(" — ")[0].toUpperCase().includes(first))) : [];
        if (named.length === 1) gs = named;
      }
      if (gs.length !== 1) { skip(gs.length ? `${gs.length} payments in the app share the same supplier, date and total` : "no matching payment in the app"); continue; }
      const g = gs[0];
      // either the short text form "<id>:<NUM>=<amt>,..." or { id, lines: [{ kind: "B"|"C", num, date: "dd-mm-yyyy", amt }] } (dates make duplicate numbers unambiguous)
      const q = typeof raw === "string"
        ? (raw.slice(raw.indexOf(":") + 1) ? raw.slice(raw.indexOf(":") + 1).split(",").map((s) => { const i = s.lastIndexOf("="); return { num: s.slice(0, i), amt: c2(s.slice(i + 1)) }; }) : [])
        : raw.lines.map((l) => ({ num: l.num, amt: c2(l.amt), kind: l.kind, date: l.date ? ddmm(l.date) : null }));
      if (!q.length) { skip("QuickBooks shows nothing applied"); continue; }
      if (g.lines.some((l) => l.reconciled)) { skip("a line of this payment is reconciled"); continue; }
      if (g.lines.some((l) => l.amt < 0)) { skip("payment contains a refund line"); continue; }

      // classify QuickBooks lines
      const bills = [], creds = [];
      let bad = null;
      for (const x of q) {
        const n = typeof raw === "string" ? norm(x.num) : normFull(x.num);
        const pre = typeof raw === "string" ? `${g.sid}|${n}` : `${g.sid}|F|${n}`;
        const ci = bySupNorm.get(`${pre}|I`) || [], cc = bySupNorm.get(`${pre}|C`) || [];
        if (x.kind === "C" && cc.length) creds.push({ ...x, n, cands: cc });
        else if (x.kind === "B" && ci.length) bills.push({ ...x, n, cands: ci });
        else if (/^NC/i.test(x.num) && cc.length) creds.push({ ...x, n, cands: cc });
        else if (ci.length) bills.push({ ...x, n, cands: ci });
        else if (cc.length) creds.push({ ...x, n, cands: cc });
        else { bad = `${x.num} is not an invoice of this supplier in the app`; break; }
      }
      if (bad) { skip(bad); continue; }
      if (typeof raw === "string" && ([...bills, ...creds].some((x) => x.cands.length > 1) || g.lines.some((l) => /\s/.test(invById.get(l.pid).num)))) rereadExtra.add(key);
      const preferred = new Set(g.lines.map((l) => l.pid));
      const used = new Set();
      const pick = (x, isCredit) => {
        let free = x.cands.filter((c) => !used.has(c.id));
        if (x.date) { const byDate = free.filter((c) => c.date === x.date); if (byDate.length) free = byDate; }
        const big = free.filter((c) => Math.abs(c.gross) >= x.amt - 0.005);
        if (!big.length) return { err: `${x.num} ${eur(x.amt)}: no invoice in the app is large enough (${free.map((c) => c.num + " " + eur(c.gross)).join(", ") || "none"})` };
        let c = null;
        if (big.length === 1) c = big[0];
        else {
          const ex = big.filter((i) => Math.abs(Math.abs(i.gross) - x.amt) < 0.005);
          if (ex.length === 1) c = ex[0];
          else { const pf = big.filter((i) => preferred.has(i.id)); if (pf.length === 1) c = pf[0]; }
        }
        if (!c) return { err: `${x.num} ${eur(x.amt)}: several invoices fit (${big.map((i) => i.num + " " + eur(i.gross)).join(", ")})` };
        used.add(c.id); return { inv: c };
      };
      const mb = [], mc = [];
      for (const x of bills) { const r = pick(x, false); if (r.err) { bad = r.err; break; } mb.push({ inv: r.inv, amt: x.amt, credit: 0, creditNotes: [] }); }
      if (bad) { skip(bad); continue; }
      for (const x of creds) { const r = pick(x, true); if (r.err) { bad = r.err; break; } mc.push({ inv: r.inv, amt: x.amt, partial: Math.abs(Math.abs(r.inv.gross) - x.amt) > 0.005 }); }
      if (bad) { skip(bad); continue; }
      // credit notes go on the largest bill that can hold them
      const orphans = [];
      for (const cn of mc.sort((a, b) => b.amt - a.amt)) {
        const host = mb.filter((b) => c2(b.amt - b.credit) >= cn.amt - 0.005).sort((a, b) => b.amt - b.credit - (a.amt - a.credit) || a.inv.date.localeCompare(b.inv.date))[0];
        if (cn.partial || !host) { cn.host = null; orphans.push(cn); continue; } // larger than every bill: cannot be tied to one invoice, stays an open credit
        host.credit = c2(host.credit + cn.amt); host.creditNotes.push(cn.inv); cn.host = host.inv;
      }
      if (bad) { skip(bad); continue; }
      const newLines = mb.map((b) => ({ inv: b.inv, amt: c2(b.amt - b.credit), bill: b.amt, credit: b.credit, creditNotes: b.creditNotes })).filter((l) => l.amt > 0.004);
      // a credit note bigger than every bill stays open (unlinked); QuickBooks closed the bills with it, so the same amount stays open on the largest bills of this payment
      let orphanNote = "";
      if (orphans.length) {
        let ex = c2(orphans.reduce((s, c) => s + c.amt, 0)); const open = [];
        for (const l of [...newLines].sort((a, b) => b.amt - a.amt)) { if (ex <= 0.004) break; const t = Math.min(l.amt, ex); l.amt = c2(l.amt - t); ex = c2(ex - t); open.push(`${l.inv.num} ${eur(t)}`); }
        for (let k = newLines.length - 1; k >= 0; k--) if (newLines[k].amt <= 0.004) newLines.splice(k, 1);
        orphanNote = `credit note ${orphans.map((c) => c.inv.num + " " + eur(c.amt) + (c.partial ? ` (only part of its ${eur(-c.inv.gross)} was used)` : "")).join(", ")} left open and unlinked (${orphans.some((c) => c.partial) ? "used only in part in QuickBooks / " : ""}too large for any one bill); QuickBooks closed these bills with it, the app shows open: ${open.join(", ")}`;
        orphanList.push({ key, note: orphanNote });
      }
      const total = c2(newLines.reduce((s, l) => s + l.amt, 0));
      let unapplied = 0;
      if (Math.abs(total - g.total) > 0.005) {
        // QuickBooks can leave part of a payment unapplied to any bill; that cash still left the bank and must stay on the supplier
        if (typeof raw !== "string" && total < g.total) unapplied = c2(g.total - total);
        else { skip(`QuickBooks bills less credit notes come to ${eur(total)} but the payment is ${eur(g.total)} (part unapplied or unread)`); continue; }
      }

      // already identical?
      const A = new Map(); for (const l of g.lines) A.set(l.pid, c2((A.get(l.pid) || 0) + l.amt));
      const B = new Map(); for (const l of newLines) B.set(l.inv.id, l.amt);
      const same = A.size === B.size && [...A].every(([k, v]) => B.has(k) && Math.abs(B.get(k) - v) < 0.005) &&
        mc.every((c) => (c.host ? c.inv.cf === c.host.id : c.inv.cf == null));
      if (same) { skip("already agrees with QuickBooks"); continue; }
      plans.push({ key, g, newLines, credits: mc, unapplied });
    }

    // ---- apply the plans
    for (const p of plans) {
      const { g, newLines, credits } = p;
      const baseDesc = String(g.lines[0].description).split(" — ")[0];
      const old = g.lines.map((l) => `${invById.get(l.pid).num} ${eur(l.amt)}`).join(", ");
      for (const c of credits) { await tx.query("UPDATE purchase_invoices SET credit_for_invoice_id = $2, updated_at = now() WHERE id = $1", [c.inv.id, c.host ? c.host.id : null]); }
      const nl = newLines.sort((a, b) => a.inv.date.localeCompare(b.inv.date) || a.inv.num.localeCompare(b.inv.num, "en", { numeric: true }));
      const splitId = nl.length > 1 || p.unapplied > 0 ? (g.split || crypto.randomUUID()) : null;
      p.splitId = splitId; p.baseDesc = baseDesc; p.ids = [];
      const base = g.lines[0];
      for (let i = 0; i < nl.length; i++) {
        const l = nl[i];
        const desc = nl.length > 1 || g.lines.length > 1 ? `${baseDesc} — ${l.inv.num}${l.credit ? ` (${eur(l.bill)} less credit note ${l.creditNotes.map((c) => c.num).join(", ")})` : ""}` : baseDesc;
        if (i < g.lines.length) {
          await tx.query(`UPDATE bank_transactions SET purchase_invoice_id = $2, out_amount = $3, out_vat = 0, in_amount = 0, in_vat = 0, description = $4, split_id = $5 WHERE id = $1`, [g.lines[i].id, l.inv.id, l.amt, desc, splitId]);
          p.ids.push(g.lines[i].id);
        } else {
          const ins = await tx.query(`INSERT INTO bank_transactions (bank_account_id, payment_date, description, purchase_invoice_id, out_amount, out_vat, in_amount, in_vat, split_id, reconciled) VALUES ($1,$2,$3,$4,$5,0,0,0,$6,false) RETURNING id`,
            [base.bank_account_id, base.d, desc, l.inv.id, l.amt, splitId]);
          p.ids.push(ins.rows[0].id);
        }
      }
      for (let i = nl.length; i < g.lines.length; i++) await tx.query("DELETE FROM bank_transactions WHERE id = $1", [g.lines[i].id]);
      changes.push({ key: p.key, sup: supName.get(g.sid), d: g.d, total: g.total, old, now: nl.map((l) => `${l.inv.num} ${eur(l.amt)}${l.credit ? ` (bill ${eur(l.bill)} - credit ${l.creditNotes.map((c) => c.num).join("+")} ${eur(l.credit)})` : ""}`).join(", "),
        credits: credits.map((c) => `${c.inv.num} ${eur(c.amt)}: ${invById.get(c.inv.cf)?.num ?? "none"} -> ${c.host ? c.host.num : "left open"}`).join("; ") });
    }

    // ---- the part of a payment QuickBooks left unapplied stays on the supplier: it goes on the oldest invoice that still has room
    for (const p of plans.filter((x) => x.unapplied > 0)) {
      const sid = p.g.sid;
      const cur = new Map((await Q(settledSql)).map((r) => [r.id, c2(r.settled)]));
      let left = p.unapplied; const placed = [];
      const was = new Set(p.g.lines.map((l) => l.pid)); // where the payment had a line before comes first, then oldest first
      const open = invs.filter((i) => i.sid === sid && i.doc_type === "Invoice").sort((a, b) => (was.has(b.id) - was.has(a.id)) || a.date.localeCompare(b.date) || a.id - b.id);
      for (const i of open) {
        if (left <= 0.004) break;
        const room = c2(i.gross - (cur.get(i.id) ?? 0)); if (room <= 0.004) continue;
        const take = Math.min(room, left);
        await tx.query(`INSERT INTO bank_transactions (bank_account_id, payment_date, description, purchase_invoice_id, out_amount, out_vat, in_amount, in_vat, split_id, reconciled) VALUES ($1,$2,$3,$4,$5,0,0,0,$6,false)`,
          [p.g.bank, p.g.d, `${p.baseDesc} — ${i.num} (cash QuickBooks left unapplied to any bill)`, i.id, take, p.splitId]);
        left = c2(left - take); placed.push(`${i.num} ${eur(take)}`);
      }
      if (left > 0.004) {
        // every invoice of this supplier is already fully settled: the supplier has been paid more than it billed (QuickBooks shows that as a supplier credit)
        const host = open.find((i) => was.has(i.id)) || open[open.length - 1];
        if (!host) throw new Error(`${supName.get(sid)} ${p.key}: supplier has no invoice to hold the unapplied ${eur(left)}.`);
        await tx.query(`INSERT INTO bank_transactions (bank_account_id, payment_date, description, purchase_invoice_id, out_amount, out_vat, in_amount, in_vat, split_id, reconciled) VALUES ($1,$2,$3,$4,$5,0,0,0,$6,false)`,
          [p.g.bank, p.g.d, `${p.baseDesc} — ${host.num} (cash QuickBooks left unapplied: supplier paid more than billed)`, host.id, left, p.splitId]);
        placed.push(`${host.num} ${eur(left)} (OVERPAID)`); expectedOver.add(host.id); left = 0;
      }
      await tx.query("UPDATE bank_transactions SET split_id = $2 WHERE id = ANY($1)", [p.ids, p.splitId]);
      const c = changes.find((x) => x.key === p.key); c.now += `, UNAPPLIED in QuickBooks ${eur(p.unapplied)} kept on: ${placed.join(", ")}`;
    }

    // ---- a credit note whose link was only the importer's guess and that now double-settles an invoice (QuickBooks pays that invoice in cash)
    //      is left unapplied: it shows as an open credit from the supplier instead of settling the wrong invoice
    {
      const cur = new Map((await Q(settledSql)).map((r) => [r.id, c2(r.settled)]));
      const relinked = new Set(plans.flatMap((p) => p.credits.map((c) => c.inv.id)));
      for (const [id, v] of cur) {
        const i = invById.get(id); if (i.doc_type === "Credit Note" || expectedOver.has(id)) continue;
        const e = c2(v - i.gross); if (e <= 0.005 || e <= c2((before.get(id) ?? 0) - i.gross) + 0.005) continue;
        const cns = await Q("SELECT id, invoice_number num, date, (SELECT SUM(amount_inc_vat) FROM purchase_invoice_lines l WHERE l.purchase_invoice_id = purchase_invoice_id) amt FROM purchase_invoices WHERE doc_type = 'Credit Note' AND credit_for_invoice_id = $1", [id]);
        const pool = [];
        for (const c of cns) { if (relinked.has(c.id)) continue; const a = c2(-(await Q("SELECT SUM(amount_inc_vat) a FROM purchase_invoice_lines WHERE purchase_invoice_id = $1", [c.id]))[0].a); pool.push({ ...c, a }); }
        // the credit note(s) whose amounts add up to the excess: one, else two, else three
        let combo = null;
        const n = pool.length;
        for (let x = 0; x < n && !combo; x++) if (Math.abs(pool[x].a - e) < 0.005) combo = [pool[x]];
        for (let x = 0; x < n && !combo; x++) for (let y = x + 1; y < n && !combo; y++) if (Math.abs(pool[x].a + pool[y].a - e) < 0.005) combo = [pool[x], pool[y]];
        for (let x = 0; x < n && !combo; x++) for (let y = x + 1; y < n && !combo; y++) for (let z = y + 1; z < n && !combo; z++) if (Math.abs(pool[x].a + pool[y].a + pool[z].a - e) < 0.005) combo = [pool[x], pool[y], pool[z]];
        if (combo) for (const c of combo) {
          await tx.query("UPDATE purchase_invoices SET credit_for_invoice_id = NULL, updated_at = now() WHERE id = $1", [c.id]);
          unlinked.push({ id: c.id, sid: i.sid, sup: supName.get(i.sid), cn: c.num, date: c.date, amt: c.a, was: i.num, now: "" });
        }
      }
    }

    // ---- a freed credit note goes back onto the invoice QuickBooks closed with it: an invoice of the same supplier that is open by exactly the credit amount
    //      and for which QuickBooks shows no open bill (same supplier and bill amount). A credit "X-2" prefers invoice "X". Ambiguous or no evidence: stays open and is reported.
    if (QB_OPEN_FILE) {
      const nk = (t) => String(t).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const qbOpenSet = new Set(fs.readFileSync(QB_OPEN_FILE, "utf8").split(/\r?\n/).filter(Boolean).map((l) => { const [sp, , amt] = l.split("|"); return nk(sp) + "|" + c2(String(amt).replace(/[€,\s]/g, "")).toFixed(2); }));
      const cur = new Map((await Q(settledSql)).map((r) => [r.id, c2(r.settled)]));
      for (const u of unlinked) {
        const cands = [...invById.values()].filter((i) => i.sid === u.sid && i.doc_type !== "Credit Note" && Math.abs(c2(i.gross - (cur.get(i.id) ?? 0)) - u.amt) < 0.005 && !qbOpenSet.has(nk(supName.get(i.sid)) + "|" + c2(i.gross).toFixed(2)));
        const stem = normFull(u.cn);
        const host = cands.find((i) => normFull(i.num) === stem) || (cands.length === 1 ? cands[0] : null);
        if (!host) { u.now = cands.length ? "stays open (" + cands.length + " invoices fit: " + cands.slice(0, 4).map((i) => i.num).join(", ") + ")" : "stays open (no invoice open by this amount that QuickBooks shows as paid)"; continue; }
        await tx.query("UPDATE purchase_invoices SET credit_for_invoice_id = $2, updated_at = now() WHERE id = $1", [u.id, host.id]);
        cur.set(host.id, c2((cur.get(host.id) ?? 0) + u.amt)); u.now = "applied to " + host.num;
      }
    }

    // ---- checks (inside the transaction; a failure rolls everything back)
    const after = new Map((await Q(settledSql)).map((r) => [r.id, c2(r.settled)]));
    const bankAfter = new Map((await Q(`SELECT bank_account_id b, ROUND(SUM(in_amount+in_vat-out_amount-out_vat),2) t FROM bank_transactions GROUP BY 1`)).map((r) => [r.b, Number(r.t)]));
    for (const [b, t] of bankBefore) if (Math.abs((bankAfter.get(b) ?? 0) - t) > 0.005) throw new Error(`Bank account ${b} balance changed (${t} -> ${bankAfter.get(b)}).`);
    const cashAfter = new Map((await Q(`SELECT pi.supplier_id s, ROUND(SUM(b.out_amount+b.out_vat-b.in_amount-b.in_vat),2) t FROM bank_transactions b JOIN purchase_invoices pi ON pi.id = b.purchase_invoice_id GROUP BY 1`)).map((r) => [r.s, Number(r.t)]));
    for (const [s, t] of cashBefore) if (Math.abs((cashAfter.get(s) ?? 0) - t) > 0.005) throw new Error(`Cash paid to supplier ${supName.get(s)} changed (${t} -> ${cashAfter.get(s)}).`);
    // supplier balance (invoices less all settlements) must not move
    const supSet = (m) => { const r = new Map(); for (const [id, v] of m) { const s = invById.get(id).sid; r.set(s, c2((r.get(s) || 0) + v)); } return r; };
    const sb = supSet(before), sa = supSet(after);
    for (const [s, v] of sb) if (Math.abs((sa.get(s) ?? 0) - v) > 0.005) throw new Error(`Supplier ${supName.get(s)}: total settled changed (${v} -> ${sa.get(s)}).`);
    // no invoice newly over-settled or negative
    const newOver = [];
    for (const [id, v] of after) {
      const i = invById.get(id); if (i.doc_type === "Credit Note") continue;
      const was = before.get(id);
      if (v > i.gross + 0.005 && v > was + 0.005 && !expectedOver.has(id)) newOver.push(`${supName.get(i.sid)} ${i.num} gross ${eur(i.gross)} settled ${eur(v)}`);
      if (v < -0.005 && v < was - 0.005) newOver.push(`${supName.get(i.sid)} ${i.num} settled ${eur(v)}`);
    }
    if (newOver.length && !flag("--allow-over")) throw new Error("Invoices left over-settled (add --allow-over to list them in the report):\n  " + newOver.slice(0,15).join("\n  ") + (newOver.length>15?`\n  ... ${newOver.length} in all`:""));
    if (newOver.length) {
      const ids = [...after].filter(([id, v]) => { const i = invById.get(id); return i.doc_type !== "Credit Note" && v > i.gross + 0.005 && v > before.get(id) + 0.005 && !expectedOver.has(id); }).map(([id]) => id);
      const src = await Q(`SELECT b.purchase_invoice_id id, b.id bank_id, b.payment_date d, b.split_id, b.description, ROUND((b.out_amount+b.out_vat-b.in_amount-b.in_vat)::numeric,2) amt, (SELECT ROUND(SUM(x.out_amount+x.out_vat-x.in_amount-x.in_vat)::numeric,2) FROM bank_transactions x WHERE x.purchase_invoice_id IS NOT NULL AND COALESCE(x.split_id,chr(115)||x.id)=COALESCE(b.split_id,chr(115)||b.id)) gtotal FROM bank_transactions b WHERE b.purchase_invoice_id = ANY($1) ORDER BY b.payment_date, b.id`, [ids]);
      const crs = await Q(`SELECT cn.id cnid, cn.supplier_id sid, cn.credit_for_invoice_id id, cn.invoice_number num, cn.date d FROM purchase_invoices cn WHERE cn.doc_type='Credit Note' AND cn.credit_for_invoice_id = ANY($1)`, [ids]);
      const named = await Q(`SELECT cn.id cnid, b.payment_date d, (SELECT ROUND(SUM(x.out_amount+x.out_vat-x.in_amount-x.in_vat)::numeric,2) FROM bank_transactions x WHERE x.purchase_invoice_id IS NOT NULL AND COALESCE(x.split_id,chr(115)||x.id)=COALESCE(b.split_id,chr(115)||b.id)) gtotal FROM purchase_invoices cn JOIN purchase_invoices pi ON pi.supplier_id = cn.supplier_id JOIN bank_transactions b ON b.purchase_invoice_id = pi.id AND b.description ILIKE chr(37)||cn.invoice_number||chr(37) WHERE cn.id = ANY($1)`, [crs.map((c) => c.cnid)]);
      for (const id of ids) {
        const i = invById.get(id);
        overList.push({ sup: supName.get(i.sid), num: i.num, date: i.date, gross: i.gross, before: before.get(id), after: after.get(id),
          conflicts: [...src.filter((s) => s.id === id).map((s) => `${supName.get(i.sid)}|${ddmm(s.d)}|${Number(s.gtotal).toFixed(2)}`), ...crs.filter((c) => c.id === id).flatMap((c) => named.filter((n) => n.cnid === c.cnid).map((n) => `${supName.get(i.sid)}|${ddmm(n.d)}|${Number(n.gtotal).toFixed(2)}`))],
          sources: [...src.filter((s) => s.id === id).map((s) => `${s.d} ${eur(s.amt)} (payment ${eur(s.gtotal)}) [${s.description}]`), ...crs.filter((c) => c.id === id).map((c) => `credit note ${c.num} ${c.d}`)].join(" | ") });
      }
    }
    for (const [id, v] of after) {
      const i = invById.get(id);
      if (Math.abs(v - before.get(id)) > 0.005 && i.doc_type !== "Credit Note") invChanged.push({ sup: supName.get(i.sid), num: i.num, date: i.date, gross: i.gross, before: before.get(id), after: v });
    }

    out(`Payments in file: ${Object.keys(qb).length}   re-pointed: ${plans.length}   skipped: ${skipped.length}`);
    out(`Invoices whose paid amount changes: ${invChanged.length}`);
    out(`Bank balances, cash paid per supplier and supplier totals: unchanged (checked).`);
    if (!APPLY) throw new DryRun();
  });
} catch (e) {
  if (!(e instanceof DryRun)) { console.error("\nSTOPPED: " + String(e.message).slice(0, 2000)); await db.close(); process.exit(1); }
  console.log("\nDry run: nothing written. Add --apply to write.");
}

// ---- report files
fs.mkdirSync(REPORT_DIR, { recursive: true });
const csv = (rows) => rows.map((r) => r.map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
fs.writeFileSync(path.join(REPORT_DIR, "fix-payments-changed.csv"), "﻿" + csv([["Supplier", "Payment date", "Cash paid", "Applied to before", "Applied to now (as QuickBooks)", "Credit notes relinked (was -> now)"], ...changes.sort((a, b) => a.sup.localeCompare(b.sup) || a.d.localeCompare(b.d)).map((c) => [c.sup, c.d, c.total.toFixed(2), c.old, c.now, c.credits])]));
fs.writeFileSync(path.join(REPORT_DIR, "fix-payments-skipped.csv"), "﻿" + csv([["Payment (supplier|date|total)", "Why not changed"], ...skipped.map((s) => [s.key, s.why])]));
fs.writeFileSync(path.join(REPORT_DIR, "fix-invoices-status.csv"), "﻿" + csv([["Supplier", "Invoice", "Date", "Gross", "Paid before", "Paid after", "Open before", "Open after"], ...invChanged.sort((a, b) => a.sup.localeCompare(b.sup) || a.date.localeCompare(b.date)).map((r) => [r.sup, r.num, r.date, r.gross.toFixed(2), r.before.toFixed(2), r.after.toFixed(2), c2(r.gross - r.before).toFixed(2), c2(r.gross - r.after).toFixed(2)])]));
if (overList.length) fs.writeFileSync(path.join(REPORT_DIR, "fix-over-settled.csv"), "﻿" + csv([["Supplier", "Invoice", "Date", "Gross", "Paid before", "Paid after", "Everything settling it after"], ...overList.map((r) => [r.sup, r.num, r.date, r.gross.toFixed(2), r.before.toFixed(2), r.after.toFixed(2), r.sources])]));
fs.writeFileSync(path.join(REPORT_DIR, "fix-next-targets.json"), JSON.stringify([...new Set(overList.flatMap((o) => o.conflicts))].filter((k) => !(k in qb)), null, 1));
const reread = [...rereadExtra, ...skipped.map((s) => s.key)].filter((k, i, a) => a.indexOf(k) === i && typeof qb[k] === "string").filter((k) => rereadExtra.has(k) || skipped.some((s) => s.key === k && /several invoices fit|come to|is not an invoice|large enough/.test(s.why)));
const reread0 = skipped.filter((s) => /several invoices fit|come to|is not an invoice|large enough/.test(s.why)).map((s) => s.key);
fs.writeFileSync(path.join(REPORT_DIR, "fix-reread.json"), JSON.stringify(reread, null, 1));
fs.writeFileSync(path.join(REPORT_DIR, "fix-credits-left-open.csv"), "\uFEFF" + csv([["Payment (supplier|date|total)", "What was done"], ...orphanList.map((o) => [o.key, o.note])]));
fs.writeFileSync(path.join(REPORT_DIR, "fix-credits-unlinked.csv"), "\uFEFF" + csv([["Supplier", "Credit note", "Date", "Amount", "Was applied to invoice (importer guess)", "Now"], ...unlinked.map((u) => [u.sup, u.cn, u.date, u.amt.toFixed(2), u.was, u.now || "stays open as an open credit"])]));
const reasons = {}; for (const s of skipped) { const k = s.why.replace(/[0-9][0-9.,]*/g, "#").slice(0, 60); reasons[k] = (reasons[k] || 0) + 1; }
console.log("Skipped by reason:\n" + Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, v]) => `  ${v}  ${k}`).join("\n"));
console.log("Reports written to " + REPORT_DIR);

const outDir = opt("--make-backup", null);
if (APPLY && outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const p = (v) => String(v).padStart(2, "0");
  const t = new Date();
  const file = `${COMPANY}_${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}_${p(t.getHours())}${p(t.getMinutes())}-payments-fix.tar.gz`;
  const blob = await db.dumpDataDir("gzip");
  fs.writeFileSync(path.join(outDir, file), Buffer.from(await blob.arrayBuffer()));
  console.log(`Backup file written: ${path.join(outDir, file)}`);
}
await db.close();
