"use server";

// Reconciling against an uploaded bank statement. The file is read in the browser (lib/statement-parse.ts); the
// server finds what each statement line corresponds to in the register, and on Accept ticks the matched entries,
// creates the entries that were missing (bank charges, a lump sum paying several invoices...) and remembers
// the lines so none is reconciled twice.

import { revalidatePath } from "next/cache";
import { query } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { assertYearOpen } from "@/lib/year-close";
import { withOverdraftGuard } from "@/lib/overdraft";
import { SPLIT_SEPARATOR } from "@/lib/banking-group";
import { keywords } from "@/lib/statement-parse";
import { listBankTransactions, getReconciliationFigures } from "@/lib/actions/banking-actions";

export type ReviewLine = { date: string; description: string; amount: number; hash: string };

/** A register entry (or a whole split transaction) that is not yet ticked against a statement. */
export type EntryItem = { key: string; ids: number[]; date: string; description: string; label: string; amount: number };
export type PayableInvoice = { kind: "sales" | "purchase"; id: number; number: string; party: string; date: string; outstanding: number };
export type CategoryGuess = { account_no: number; name: string; vat_perc: number | null };
export type LumpGuess = { kind: "sales" | "purchase"; invoiceIds: number[] };

export type ReviewResult = {
  /** Lines reconciled by an earlier upload. */
  done: boolean[];
  items: EntryItem[];
  /** The register entry each line was matched with (an item key), or null. */
  matchKey: (string | null)[];
  guess: (CategoryGuess | null)[];
  /** Unpaid invoices that add up exactly to a line: probably a lump sum. */
  lump: (LumpGuess | null)[];
  invoices: PayableInvoice[];
  reconciledBalance: number;
  bookBalance: number;
};

const mv = (r: { in_amount: number; in_vat: number; out_amount: number; out_vat: number }) => r.in_amount + r.in_vat - r.out_amount - r.out_vat;
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a + "T00:00:00Z") - Date.parse(b + "T00:00:00Z")) / 86400000;

export async function reviewStatement(bankAccountId: number, lines: ReviewLine[]): Promise<ReviewResult> {
  await requireSession();
  const hashes = lines.map((l) => l.hash);
  const doneRows = await query<{ line_hash: string }>("SELECT line_hash FROM bank_statement_lines WHERE bank_account_id = $1 AND line_hash = ANY($2::text[])", [bankAccountId, hashes]);
  const doneSet = new Set(doneRows.map((r) => r.line_hash));
  const done = lines.map((l) => doneSet.has(l.hash));

  // entries not yet ticked, around the statement's dates (a split transaction counts as one item)
  const dates = lines.map((l) => l.date).sort();
  const from = dates.length ? addDays(dates[0], -45) : "0000-01-01";
  const to = dates.length ? addDays(dates[dates.length - 1], 45) : "9999-12-31";
  const register = (await listBankTransactions(bankAccountId)).filter((r) => !r.reconciled && r.payment_date >= from && r.payment_date <= to);
  const byKey = new Map<string, EntryItem>();
  for (const r of register) {
    const key = r.split_id ? `s:${r.split_id}` : `t:${r.id}`;
    const heading = (r.description ?? "").split(SPLIT_SEPARATOR)[0];
    const item = byKey.get(key);
    if (item) {
      item.ids.push(r.id);
      item.amount += mv(r);
    } else {
      byKey.set(key, {
        key,
        ids: [r.id],
        date: r.payment_date,
        description: heading,
        label: r.split_id ? "Split transaction" : (r.link_label ?? ""),
        amount: mv(r),
      });
    }
  }
  const items = [...byKey.values()].map((i) => ({ ...i, amount: Math.round(i.amount * 100) / 100 }));

  // automatic matching: same amount, closest date, a similar description breaks ties
  const used = new Set<string>();
  const matchKey: (string | null)[] = lines.map(() => null);
  lines.forEach((l, i) => {
    if (done[i]) return;
    const kw = keywords(l.description);
    let best: { key: string; score: number } | null = null;
    for (const it of items) {
      if (used.has(it.key) || Math.abs(it.amount - l.amount) > 0.005) continue;
      const days = daysBetween(it.date, l.date);
      if (days > 10) continue;
      const itemKw = new Set(keywords(`${it.description} ${it.label}`));
      const overlap = kw.filter((w) => itemKw.has(w)).length;
      const score = days * 10 - overlap * 5;
      if (!best || score < best.score) best = { key: it.key, score };
    }
    if (best) {
      matchKey[i] = best.key;
      used.add(best.key);
    }
  });

  // what unmatched lines probably are: the account used for similar descriptions before
  const history = await query<{ description: string; account_no: number; name: string; vat_perc: string | null; mv: string }>(
    `SELECT bt.description, bt.account_no, a.name, bt.vat_perc, (bt.in_amount + bt.in_vat - bt.out_amount - bt.out_vat) AS mv
     FROM bank_transactions bt JOIN accounts a ON a.account_no = bt.account_no
     WHERE bt.account_no IS NOT NULL AND bt.description IS NOT NULL AND bt.transfer_id IS NULL
     ORDER BY bt.payment_date DESC, bt.id DESC LIMIT 4000`
  );
  const hist = history.map((h) => ({ kw: new Set(keywords(h.description)), account_no: h.account_no, name: h.name, vat: h.vat_perc != null ? Number(h.vat_perc) : null, sign: Number(h.mv) >= 0 ? 1 : -1 }));
  const guess: (CategoryGuess | null)[] = lines.map((l, i) => {
    if (done[i] || matchKey[i]) return null;
    const kw = keywords(l.description);
    if (kw.length === 0) return null;
    const sign = l.amount >= 0 ? 1 : -1;
    const scores = new Map<number, { score: number; name: string; vat: number | null }>();
    for (const h of hist) {
      if (h.sign !== sign) continue;
      const overlap = kw.filter((w) => h.kw.has(w)).length / kw.length;
      if (overlap < 0.5) continue;
      const cur = scores.get(h.account_no) ?? { score: 0, name: h.name, vat: h.vat };
      cur.score += overlap;
      scores.set(h.account_no, cur);
    }
    let top: [number, { score: number; name: string; vat: number | null }] | null = null;
    for (const e of scores.entries()) if (!top || e[1].score > top[1].score) top = e;
    return top ? { account_no: top[0], name: top[1].name, vat_perc: top[1].vat } : null;
  });

  // unpaid invoices, for lump sums
  const purchases = await query<{ id: number; invoice_number: string; party: string; date: string; outstanding: string }>(
    `SELECT pi.id, pi.invoice_number, s.name AS party, pi.date::text AS date, COALESCE(lt.gross, 0) - COALESCE(pt.paid, 0) AS outstanding
     FROM purchase_invoices pi JOIN suppliers s ON s.id = pi.supplier_id
     LEFT JOIN (SELECT purchase_invoice_id, SUM(amount_inc_vat) AS gross FROM purchase_invoice_lines GROUP BY 1) lt ON lt.purchase_invoice_id = pi.id
     LEFT JOIN (SELECT purchase_invoice_id, SUM(amount) AS paid FROM purchase_invoice_settlements GROUP BY 1) pt ON pt.purchase_invoice_id = pi.id
     WHERE pi.doc_type <> 'Credit Note' AND COALESCE(lt.gross, 0) - COALESCE(pt.paid, 0) >= 0.005
     ORDER BY s.name, pi.date, pi.invoice_number`
  );
  const sales = await query<{ id: number; invoice_number: string; party: string; date: string; outstanding: string }>(
    `SELECT si.id, si.invoice_number, c.name AS party, si.date::text AS date, COALESCE(lt.gross, 0) - COALESCE(pt.paid, 0) AS outstanding
     FROM sales_invoices si JOIN customers c ON c.id = si.customer_id
     LEFT JOIN (SELECT sales_invoice_id, SUM(quantity * price_ex_vat * (1 - discount_perc) * (1 + vat_perc)) AS gross FROM sales_invoice_lines GROUP BY 1) lt ON lt.sales_invoice_id = si.id
     LEFT JOIN (SELECT sales_invoice_id, SUM(amount) AS paid FROM sales_invoice_settlements GROUP BY 1) pt ON pt.sales_invoice_id = si.id
     WHERE si.doc_type NOT IN ('Proforma', 'Credit Note') AND COALESCE(lt.gross, 0) - COALESCE(pt.paid, 0) >= 0.005
     ORDER BY c.name, si.date, si.invoice_number`
  );
  const invoices: PayableInvoice[] = [
    ...purchases.map((r) => ({ kind: "purchase" as const, id: r.id, number: r.invoice_number, party: r.party, date: r.date, outstanding: Math.round(Number(r.outstanding) * 100) / 100 })),
    ...sales.map((r) => ({ kind: "sales" as const, id: r.id, number: r.invoice_number, party: r.party, date: r.date, outstanding: Math.round(Number(r.outstanding) * 100) / 100 })),
  ];
  const lump = lines.map((l, i) => (done[i] || matchKey[i] ? null : findLump(l.amount, invoices)));

  const figures = await getReconciliationFigures(bankAccountId);
  return { done, items, matchKey, guess, lump, invoices, reconciledBalance: figures.reconciledBalance, bookBalance: figures.bookBalance };
}

/** One to five unpaid invoices of the same supplier (or client) that add up exactly to the line. */
function findLump(amount: number, invoices: PayableInvoice[]): LumpGuess | null {
  const kind = amount < 0 ? "purchase" : "sales";
  const target = Math.round(Math.abs(amount) * 100);
  const byParty = new Map<string, PayableInvoice[]>();
  for (const inv of invoices) if (inv.kind === kind) byParty.set(inv.party, [...(byParty.get(inv.party) ?? []), inv]);
  for (const list of byParty.values()) {
    const pool = list.slice(0, 20).map((inv) => ({ inv, cents: Math.round(inv.outstanding * 100) }));
    let found: PayableInvoice[] | null = null;
    const walk = (start: number, left: number, picked: PayableInvoice[]) => {
      if (found) return;
      if (left === 0 && picked.length > 0) {
        found = [...picked];
        return;
      }
      if (picked.length >= 5) return;
      for (let i = start; i < pool.length; i++) {
        if (pool[i].cents > left) continue;
        walk(i + 1, left - pool[i].cents, [...picked, pool[i].inv]);
        if (found) return;
      }
    };
    walk(0, target, []);
    if (found) return { kind, invoiceIds: (found as PayableInvoice[]).map((i) => i.id) };
  }
  return null;
}

// ------------------------------------------------------------------ accepting

export type NewPart = {
  kind: "account" | "sales" | "purchase" | "none";
  account_no: number | null;
  sales_invoice_id: number | null;
  purchase_invoice_id: number | null;
  employee_id: number | null;
  /** 0.23 for 23%; only used on an account part. */
  vat_perc: number;
  note: string | null;
  /** Including VAT. Positive goes the way of the statement line; negative goes the other way (a credit). */
  amount: number;
};

export type AcceptLine = {
  date: string;
  description: string;
  amount: number;
  balance: number | null;
  hash: string;
  /** Existing register entries this line is matched with. */
  entryIds: number[];
  /** Entries to create for what the register does not have yet. */
  parts: NewPart[];
};

export type AcceptInput = { bank_account_id: number; filename: string | null; closing_balance: number | null; lines: AcceptLine[] };

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export async function acceptStatement(input: AcceptInput): Promise<{ error?: string; matched?: number; created?: number }> {
  const session = await requireSession();
  if (input.lines.length === 0) return { error: "Tick at least one line." };

  // ---- check everything before writing anything
  const allIds = input.lines.flatMap((l) => l.entryIds);
  if (new Set(allIds).size !== allIds.length) return { error: "The same register entry is matched with two statement lines." };
  const entries = allIds.length
    ? await query<{ id: number; bank_account_id: number; reconciled: boolean; amount: string }>(
        "SELECT id, bank_account_id, reconciled, (in_amount + in_vat - out_amount - out_vat) AS amount FROM bank_transactions WHERE id = ANY($1::int[])",
        [allIds]
      )
    : [];
  const entryById = new Map(entries.map((e) => [e.id, e]));
  const hashes = input.lines.map((l) => l.hash);
  const existing = await query<{ line_hash: string }>("SELECT line_hash FROM bank_statement_lines WHERE bank_account_id = $1 AND line_hash = ANY($2::text[])", [input.bank_account_id, hashes]);
  if (existing.length > 0) return { error: "Some of these lines were already reconciled by an earlier upload. Upload the file again to refresh the list." };

  for (const [i, l] of input.lines.entries()) {
    const n = `Line ${i + 1} (${l.date}, ${l.description})`;
    let sum = 0;
    for (const id of l.entryIds) {
      const e = entryById.get(id);
      if (!e || e.bank_account_id !== input.bank_account_id) return { error: `${n}: a matched entry no longer exists.` };
      if (e.reconciled) return { error: `${n}: a matched entry has already been ticked.` };
      sum += Number(e.amount);
    }
    const sign = l.amount >= 0 ? 1 : -1;
    for (const p of l.parts) {
      if (!Number.isFinite(p.amount) || Math.abs(p.amount) < 0.005) return { error: `${n}: a part has no amount.` };
      if (p.kind === "none") return { error: `${n}: choose an account or an invoice. An entry linked to nothing moves the bank balance but has no other side, so the books go out of balance.` };
      if (p.kind === "account" && !p.account_no) return { error: `${n}: choose an account.` };
      if (p.kind === "sales" && !p.sales_invoice_id) return { error: `${n}: choose the sales invoice.` };
      if (p.kind === "purchase" && !p.purchase_invoice_id) return { error: `${n}: choose the purchase invoice.` };
      if (p.vat_perc < 0 || p.vat_perc >= 1) return { error: `${n}: the VAT rate must be between 0 and 99%.` };
      sum += sign * p.amount;
    }
    if (l.entryIds.length === 0 && l.parts.length === 0) return { error: `${n}: nothing to match it with.` };
    if (Math.abs(sum - l.amount) > 0.005) return { error: `${n}: the entries add up to ${r2(sum).toFixed(2)} but the statement shows ${r2(l.amount).toFixed(2)}.` };
    if (l.parts.length > 0) await assertYearOpen(l.date, session);
  }

  // ---- write it all in one go
  let created = 0;
  try {
    await withOverdraftGuard([input.bank_account_id], async (tx) => {
      const last = [...input.lines].sort((a, b) => a.date.localeCompare(b.date)).pop()!;
      const st = await tx.query<{ id: number }>(
        "INSERT INTO bank_statements (bank_account_id, filename, closing_balance, closing_date) VALUES ($1,$2,$3,$4) RETURNING id",
        [input.bank_account_id, input.filename, input.closing_balance, last.date]
      );
      const statementId = st.rows[0].id;
      for (const l of input.lines) {
        const ids = [...l.entryIds];
        if (l.entryIds.length > 0) await tx.query("UPDATE bank_transactions SET reconciled = true WHERE id = ANY($1::int[])", [l.entryIds]);
        const splitId = l.parts.length > 1 ? crypto.randomUUID() : null;
        for (const p of l.parts) {
          // a part goes the way of the statement line when positive, the other way when negative
          const sideOut = p.amount > 0 === l.amount < 0;
          const gross = Math.abs(p.amount);
          const isAccount = p.kind === "account";
          const net = isAccount ? r2(gross / (1 + p.vat_perc)) : gross;
          const vat = isAccount ? r2(gross - net) : 0;
          const base = l.description || null;
          const description = splitId && p.note ? `${base ?? ""}${SPLIT_SEPARATOR}${p.note}` : p.note || base;
          const row = await tx.query<{ id: number }>(
            `INSERT INTO bank_transactions
              (bank_account_id, payment_date, description, sales_invoice_id, purchase_invoice_id, account_no, employee_id, vat_perc,
               in_amount, in_vat, out_amount, out_vat, split_id, reconciled)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true) RETURNING id`,
            [
              input.bank_account_id,
              l.date,
              description,
              p.kind === "sales" ? p.sales_invoice_id : null,
              p.kind === "purchase" ? p.purchase_invoice_id : null,
              isAccount ? p.account_no : null,
              isAccount ? p.employee_id : null,
              isAccount && p.vat_perc > 0 ? p.vat_perc : null,
              sideOut ? 0 : net,
              sideOut ? 0 : vat,
              sideOut ? net : 0,
              sideOut ? vat : 0,
              splitId,
            ]
          );
          ids.push(row.rows[0].id);
          created++;
        }
        await tx.query(
          "INSERT INTO bank_statement_lines (statement_id, bank_account_id, line_date, description, amount, balance, line_hash, transaction_ids) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::int[])",
          [statementId, input.bank_account_id, l.date, l.description, l.amount, l.balance, l.hash, ids]
        );
      }
    });
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not save the reconciliation." };
  }
  revalidatePath("/banking");
  revalidatePath("/income");
  revalidatePath("/expense");
  return { matched: allIds.length, created };
}
