"use server";

// Monthly VAT returns (see db/migrations/20261211120000_vat_returns.sql for the idea).
//   1. A payment to the tax office on the VAT settlement account is a return waiting to be posted.
//   2. Posting it writes the closing journal (output VAT cleared, input VAT deducted, amount owed on the settlement account)
//      and parks the input VAT the return did NOT deduct on a holding account, "VAT under review".
//   3. Confirming moves what is held from the holding account to the cost account.
// The figures of the documents are the same as the VAT report's (invoice-date based), counted from the opening balance date on,
// like the trial balance does.

import { revalidatePath } from "next/cache";
import { query, queryOne, withTransaction, type Queryable } from "@/lib/db";
import { requireSession, requireAdminForAction } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { assertYearOpen } from "@/lib/year-close";
import { accountNoByRole } from "@/lib/roles";
import {
  r2, ymOf, firstDay, lastDay, addMonths, monthAfter, isYm, periodLabel, defaultPeriod, averageRate, isUnusual,
  type Ym, type PendingItem, type AverageRate,
} from "@/lib/vat-returns";

type Run = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;
const direct: Run = (sql, params) => query(sql, params) as never;
const inTx = (tx: Queryable): Run => (async (sql: string, params?: unknown[]) => (await tx.query(sql, params)).rows) as Run;

export type VatReturnRow = {
  id: number;
  period_from: string;
  period_to: string;
  label: string;
  output_vat: number;
  input_vat: number;
  paid: number;
  deducted: number;
  not_deducted: number;
  confirmed_amount: number;
  /** What is still on the holding account for this return. */
  held: number;
  status: "held" | "confirmed";
  /** What the average rate would have guessed. */
  estimate: number;
  unusual: boolean;
};

export type VatReturnsOverview = {
  accounts: { output: number | null; input: number | null; settlement: number | null; holding: number | null; cost: number | null };
  accountNames: Record<number, string>;
  filing: "monthly" | "quarterly";
  openingDate: string | null;
  returns: VatReturnRow[];
  pending: PendingItem[];
  average: AverageRate;
  /** The months after the last return: not filed yet. */
  unfiled: { from: Ym; to: Ym; output: number; input: number; estimatedNotDeducted: number } | null;
  heldTotal: number;
  isLatest: number | null;
};

async function accounts(run: Run) {
  const s = (await run<{ st: number | null; pt: number | null; cost: number | null }>(
    "SELECT account_no_sales_tax_payable AS st, account_no_purchase_tax_payable AS pt, account_no_vat_cost AS cost FROM app_settings WHERE id = 1"
  ))[0];
  const role = async (r: string) => (await run<{ account_no: number }>("SELECT account_no FROM accounts WHERE role = $1 ORDER BY account_no LIMIT 1", [r]))[0]?.account_no ?? null;
  return {
    output: s?.st ?? (await role("vat_output")),
    input: s?.pt ?? (await role("vat_input")),
    settlement: await role("vat_settlement"),
    holding: await role("vat_review"),
    cost: s?.cost ?? null,
  };
}

const openingDateOf = async (run: Run) => (await run<{ d: string | null }>("SELECT MAX(date)::text AS d FROM opening_balances"))[0]?.d ?? null;

/** The VAT of the documents of these months: the same as the VAT report, but never before the opening balance date. */
async function documentVat(run: Run, from: string, to: string, openingDate: string | null): Promise<{ output: number; input: number }> {
  const start = openingDate && openingDate > from ? openingDate : from;
  const out = (await run<{ v: string | null }>(
    `SELECT SUM(vat) AS v FROM (
       SELECT sil.quantity * sil.price_ex_vat * (1 - sil.discount_perc) * sil.vat_perc AS vat
         FROM sales_invoice_lines sil JOIN sales_invoices si ON si.id = sil.sales_invoice_id
        WHERE si.doc_type <> 'Proforma' AND si.date BETWEEN $1::date AND $2::date
       UNION ALL SELECT in_vat FROM bank_transactions WHERE account_no IS NOT NULL AND in_vat <> 0 AND payment_date BETWEEN $1::date AND $2::date) x`,
    [start, to]
  ))[0]?.v;
  const inn = (await run<{ v: string | null }>(
    `SELECT SUM(vat) AS v FROM (
       SELECT pil.amount_inc_vat - pil.amount_inc_vat / (1 + pil.vat_perc) AS vat
         FROM purchase_invoice_lines pil JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
        WHERE pi.date BETWEEN $1::date AND $2::date
       UNION ALL SELECT out_vat FROM bank_transactions WHERE account_no IS NOT NULL AND out_vat <> 0 AND payment_date BETWEEN $1::date AND $2::date) x`,
    [start, to]
  ))[0]?.v;
  return { output: Number(out ?? 0), input: Number(inn ?? 0) };
}

async function pendingItems(run: Run, settlement: number | null): Promise<PendingItem[]> {
  if (settlement == null) return [];
  const bank = await run<{ id: number; d: string; amt: string; descr: string }>(
    `SELECT bt.id, bt.payment_date::text AS d, (bt.out_amount + bt.out_vat - bt.in_amount - bt.in_vat) AS amt, COALESCE(bt.description, '') AS descr
       FROM bank_transactions bt
      WHERE bt.account_no = $1 AND NOT EXISTS (SELECT 1 FROM vat_return_items i WHERE i.kind = 'bank' AND i.ref_id = bt.id)
      ORDER BY bt.payment_date, bt.id`,
    [settlement]
  );
  const bills = await run<{ id: number; d: string; amt: string; num: string; supplier: string }>(
    `SELECT l.id, pi.date::text AS d, l.amount_inc_vat AS amt, pi.invoice_number AS num, COALESCE(s.name, '') AS supplier
       FROM purchase_invoice_lines l JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id LEFT JOIN suppliers s ON s.id = pi.supplier_id
      WHERE l.account_no = $1 AND NOT EXISTS (SELECT 1 FROM vat_return_items i WHERE i.kind = 'bill' AND i.ref_id = l.id)
      ORDER BY pi.date, l.id`,
    [settlement]
  );
  const items: PendingItem[] = [
    ...bank.map((b): PendingItem => ({ key: `bank:${b.id}`, kind: "bank", ref: b.id, date: b.d, amount: r2(Number(b.amt)), text: b.descr.replace(/\s+/g, " ").trim() })),
    ...bills.map((b): PendingItem => ({ key: `bill:${b.id}`, kind: "bill", ref: b.id, date: b.d, amount: r2(Number(b.amt)), text: `${b.num} ${b.supplier}`.trim() })),
  ];
  return items.sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key));
}

export async function getVatReturnsOverview(): Promise<VatReturnsOverview> {
  await requireSession();
  const run = direct;
  const acc = await accounts(run);
  const filing = ((await run<{ p: string }>("SELECT vat_return_period AS p FROM app_settings WHERE id = 1"))[0]?.p ?? "monthly") as "monthly" | "quarterly";
  const openingDate = await openingDateOf(run);
  const raw = await run<Record<string, string | number>>("SELECT * FROM vat_returns ORDER BY period_to DESC, id DESC");
  const base = raw.map((r) => ({
    id: Number(r.id), period_from: String(r.period_from), period_to: String(r.period_to), output_vat: Number(r.output_vat), input_vat: Number(r.input_vat),
    paid: Number(r.paid), deducted: Number(r.deducted), not_deducted: Number(r.not_deducted), confirmed_amount: Number(r.confirmed_amount), status: r.status as "held" | "confirmed",
  }));
  const average = averageRate(base);
  const returns: VatReturnRow[] = base.map((r) => {
    const estimate = r2(average.rate * r.input_vat);
    return { ...r, label: periodLabel(r.period_from, r.period_to), held: r2(r.not_deducted - r.confirmed_amount), estimate, unusual: isUnusual(r.not_deducted, estimate, r.input_vat) };
  });
  const pending = await pendingItems(run, acc.settlement);
  const last = base[0];
  let unfiled: VatReturnsOverview["unfiled"] = null;
  if (last) {
    const from = monthAfter(last.period_to);
    const today = new Date().toISOString().slice(0, 10);
    const to = ymOf(today);
    if (from <= to) {
      const v = await documentVat(run, firstDay(from), lastDay(to), openingDate);
      unfiled = { from, to, output: r2(v.output), input: r2(v.input), estimatedNotDeducted: r2(v.input * average.rate) };
    }
  }
  const names = await run<{ account_no: number; name: string }>("SELECT account_no, name FROM accounts WHERE account_no = ANY($1::int[])", [Object.values(acc).filter((n): n is number => n != null)]);
  return {
    accounts: acc,
    accountNames: Object.fromEntries(names.map((n) => [n.account_no, n.name])),
    filing, openingDate, returns, pending, average, unfiled,
    heldTotal: r2(returns.reduce((s, r) => s + r.held, 0)),
    isLatest: last ? last.id : null,
  };
}

export type ReturnPreview = {
  error?: string;
  from?: Ym;
  to?: Ym;
  label?: string;
  paid?: number;
  output?: number;
  input?: number;
  deducted?: number;
  notDeducted?: number;
  estimate?: number;
  items?: PendingItem[];
};

async function lastReturnEnd(run: Run): Promise<string | null> {
  return (await run<{ d: string | null }>("SELECT MAX(period_to)::text AS d FROM vat_returns"))[0]?.d ?? null;
}

async function figures(run: Run, keys: string[], from: string, to: string): Promise<ReturnPreview & { acc?: Awaited<ReturnType<typeof accounts>> }> {
  if (!isYm(from) || !isYm(to)) return { error: "Choose the first and last month of the return." };
  if (to < from) return { error: "The last month cannot be before the first month." };
  const acc = await accounts(run);
  if (acc.settlement == null || acc.output == null || acc.input == null) return { error: "The chart of accounts needs the VAT accounts (roles vat_output, vat_input, vat_settlement)." };
  const all = await pendingItems(run, acc.settlement);
  const chosen = keys.map((k) => all.find((i) => i.key === k));
  if (chosen.length === 0 || chosen.some((c) => !c)) return { error: "One of the payments is no longer waiting. Reload the page." };
  const items = chosen as PendingItem[];
  const lastEnd = await lastReturnEnd(run);
  if (lastEnd && firstDay(from) <= lastEnd) return { error: `A return up to ${lastEnd.slice(5, 7)}.${lastEnd.slice(0, 4)} is already posted. This one must start in ${monthAfter(lastEnd)}, or later.` };
  const v = await documentVat(run, firstDay(from), lastDay(to), await openingDateOf(run));
  const paid = r2(items.reduce((s, i) => s + i.amount, 0));
  const output = r2(v.output);
  const input = r2(v.input);
  const deducted = r2(output - paid);
  const notDeducted = r2(input - deducted);
  const rows = await run<{ input_vat: string; not_deducted: string }>("SELECT input_vat, not_deducted FROM vat_returns");
  const avg = averageRate(rows.map((r) => ({ input_vat: Number(r.input_vat), not_deducted: Number(r.not_deducted) })));
  return { from, to, label: periodLabel(firstDay(from), lastDay(to)), paid, output, input, deducted, notDeducted, estimate: r2(avg.rate * input), items, acc };
}

/** What posting these payments for these months would do. Writes nothing. */
export async function previewVatReturn(keys: string[], from: string, to: string): Promise<ReturnPreview> {
  await requireSession();
  const { acc: _acc, ...p } = await figures(direct, keys, from, to);
  void _acc;
  return p;
}

/** The first month a new return may cover, and the default period for the payment. */
export async function defaultPeriodFor(item: PendingItem): Promise<{ from: Ym; to: Ym }> {
  await requireSession();
  const filing = ((await queryOne<{ p: string }>("SELECT vat_return_period AS p FROM app_settings WHERE id = 1"))?.p ?? "monthly") as "monthly" | "quarterly";
  const lastEnd = await lastReturnEnd(direct);
  const opening = await openingDateOf(direct);
  let earliest: Ym | null = lastEnd ? monthAfter(lastEnd) : null;
  if (!earliest && opening) earliest = ymOf(opening);
  return defaultPeriod(item, filing, earliest);
}

/** Looks up or creates the holding account ("VAT under review") next to the input VAT account. */
async function ensureHoldingAccount(tx: Queryable, inputAccount: number): Promise<number> {
  const run = inTx(tx);
  const existing = (await run<{ account_no: number }>("SELECT account_no FROM accounts WHERE role = 'vat_review' ORDER BY account_no LIMIT 1"))[0]?.account_no;
  if (existing != null) return existing;
  const sg = (await run<{ subgroup_no: number }>("SELECT subgroup_no FROM accounts WHERE account_no = $1", [inputAccount]))[0]?.subgroup_no;
  if (sg == null) throw new Error("The VAT recoverable account is not in the chart of accounts.");
  const max = (await run<{ m: number }>("SELECT MAX(account_no) AS m FROM accounts WHERE subgroup_no = $1", [sg]))[0]?.m ?? inputAccount;
  const no = Math.max(max, inputAccount) + 1;
  await run("INSERT INTO accounts (account_no, name, subgroup_no, role) VALUES ($1, 'VAT under review (input VAT not deducted by the returns, not yet confirmed as cost)', $2, 'vat_review')", [no, sg]);
  return no;
}

const insertLine = (run: Run, date: string, account: number, description: string, debit: number, credit: number, entry: string) =>
  run("INSERT INTO journal_entries (date, account_no, description, vat_perc, debit, credit, entry_id) VALUES ($1,$2,$3,NULL,$4,$5,$6)", [date, account, description, debit, credit, entry]);

/** Posts one return: the closing journal and the holding entry. */
export async function postVatReturn(keys: string[], from: string, to: string): Promise<{ error?: string; id?: number }> {
  const session = await requireSession();
  try {
    if (!isYm(to)) throw new Error("Choose the last month of the return.");
    await assertYearOpen(lastDay(to), session); // before the transaction: it uses the database connection too
    const id = await withTransaction(async (tx) => {
      const run = inTx(tx);
      const f = await figures(run, keys, from, to);
      if (f.error || !f.acc) throw new Error(f.error ?? "Cannot work out the return.");
      const date = lastDay(to);
      const { output, input, paid, deducted, notDeducted } = f as Required<Pick<ReturnPreview, "output" | "input" | "paid" | "deducted" | "notDeducted">>;
      const label = f.label as string;
      const holding = await ensureHoldingAccount(tx, f.acc.input as number);
      const closing = crypto.randomUUID();
      const review = Math.abs(notDeducted) > 0.004 ? crypto.randomUUID() : null;
      const d1 = `VAT return ${label}: output VAT cleared, input VAT deducted, amount owed to the tax office`;
      if (Math.abs(output) > 0.004) await insertLine(run, date, f.acc.output as number, d1, output > 0 ? output : 0, output < 0 ? -output : 0, closing);
      if (Math.abs(deducted) > 0.004) await insertLine(run, date, f.acc.input as number, d1, deducted < 0 ? -deducted : 0, deducted > 0 ? deducted : 0, closing);
      if (Math.abs(paid) > 0.004) await insertLine(run, date, f.acc.settlement as number, d1, paid < 0 ? -paid : 0, paid > 0 ? paid : 0, closing);
      if (review) {
        const d2 = `VAT under review - return ${label}: input VAT not deducted by the return, waiting to be confirmed as cost`;
        await insertLine(run, date, holding, d2, notDeducted > 0 ? notDeducted : 0, notDeducted < 0 ? -notDeducted : 0, review);
        await insertLine(run, date, f.acc.input as number, d2, notDeducted < 0 ? -notDeducted : 0, notDeducted > 0 ? notDeducted : 0, review);
      }
      const ret = (await run<{ id: number }>(
        `INSERT INTO vat_returns (period_from, period_to, output_vat, input_vat, paid, deducted, not_deducted, confirmed_amount, status, closing_entry_id, review_entry_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8,$9,$10) RETURNING id`,
        [firstDay(from), date, output, input, paid, deducted, notDeducted, review ? "held" : "confirmed", closing, review]
      ))[0].id;
      for (const it of f.items as PendingItem[]) await run("INSERT INTO vat_return_items (return_id, kind, ref_id, amount) VALUES ($1,$2,$3,$4)", [ret, it.kind, it.ref, it.amount]);
      await run("INSERT INTO audit_log (user_id, username, action, detail) VALUES ($1,$2,'vat-return.post',$3)", [session.id > 0 ? session.id : null, session.username, `VAT return ${label}: paid ${paid.toFixed(2)}, not deducted ${notDeducted.toFixed(2)} held`]);
      return ret;
    });
    revalidatePath("/", "layout");
    return { id };
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not post the return." };
  }
}

/** Sets a payment aside: it is not a VAT return (for example a bill that settles the opening balance). */
export async function setAsideVatItem(key: string, note: string): Promise<{ error?: string }> {
  const session = await requireSession();
  const m = key.match(/^(bank|bill):(\d+)$/);
  if (!m) return { error: "Unknown item." };
  const items = await pendingItems(direct, (await accounts(direct)).settlement);
  const it = items.find((i) => i.key === key);
  if (!it) return { error: "That item is no longer waiting." };
  await query("INSERT INTO vat_return_items (return_id, kind, ref_id, amount, note) VALUES (NULL,$1,$2,$3,$4)", [it.kind, it.ref, it.amount, note.trim() || "Not a VAT return"]);
  await writeAudit(session, "vat-return.set-aside", `${key} ${it.amount.toFixed(2)} ${it.date}`);
  revalidatePath("/", "layout");
  return {};
}

/** Moves what a return held from the holding account to the cost account. */
export async function confirmVatReturn(returnId: number, amount?: number): Promise<{ error?: string }> {
  const session = await requireSession();
  try {
    const when = await queryOne<{ d: string }>("SELECT period_to::text AS d FROM vat_returns WHERE id = $1", [returnId]);
    if (!when) throw new Error("That return no longer exists.");
    await assertYearOpen(when.d, session); // before the transaction: it uses the database connection too
    await withTransaction(async (tx) => {
      const run = inTx(tx);
      const acc = await accounts(run);
      if (acc.cost == null) throw new Error("Choose the cost account first (administrator).");
      if (acc.holding == null) throw new Error("There is no holding account yet.");
      const r = (await run<Record<string, string>>("SELECT * FROM vat_returns WHERE id = $1 FOR UPDATE", [returnId]))[0];
      if (!r) throw new Error("That return no longer exists.");
      const held = r2(Number(r.not_deducted) - Number(r.confirmed_amount));
      const move = amount == null ? held : r2(amount);
      if (Math.abs(held) < 0.005) throw new Error("Nothing is held for this return.");
      if (Math.abs(move) < 0.005 || Math.sign(move) !== Math.sign(held) || Math.abs(move) > Math.abs(held) + 0.005) throw new Error(`Enter an amount up to ${held.toFixed(2)}.`);
      const date = String(r.period_to);
      const label = periodLabel(String(r.period_from), String(r.period_to));
      const entry = crypto.randomUUID();
      const desc = `VAT not deducted - return ${label}: confirmed as cost`;
      await insertLine(run, date, acc.cost, desc, move > 0 ? move : 0, move < 0 ? -move : 0, entry);
      await insertLine(run, date, acc.holding, desc, move < 0 ? -move : 0, move > 0 ? move : 0, entry);
      const confirmed = r2(Number(r.confirmed_amount) + move);
      const done = Math.abs(Number(r.not_deducted) - confirmed) < 0.005;
      await run("UPDATE vat_returns SET confirmed_amount = $2, status = $3 WHERE id = $1", [returnId, confirmed, done ? "confirmed" : "held"]);
      await run("INSERT INTO audit_log (user_id, username, action, detail) VALUES ($1,$2,'vat-return.confirm',$3)", [session.id > 0 ? session.id : null, session.username, `VAT return ${label}: ${move.toFixed(2)} moved to account ${acc.cost}`]);
    });
    revalidatePath("/", "layout");
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not confirm." };
  }
}

/** Confirms everything still held. */
export async function confirmAllVatReturns(): Promise<{ error?: string; confirmed?: number }> {
  await requireSession();
  const rows = await query<{ id: number }>("SELECT id FROM vat_returns WHERE status = 'held' ORDER BY period_to, id");
  let n = 0;
  for (const r of rows) {
    const e = await confirmVatReturn(r.id);
    if (e.error) return { error: `${e.error} (${n} done before it stopped)`, confirmed: n };
    n++;
  }
  return { confirmed: n };
}

/** Takes the latest return back: its journals go and its payments wait again. Only while nothing of it has been confirmed. */
export async function undoVatReturn(returnId: number): Promise<{ error?: string }> {
  const session = await requireSession();
  try {
    const when = await queryOne<{ d: string }>("SELECT period_to::text AS d FROM vat_returns WHERE id = $1", [returnId]);
    if (!when) throw new Error("That return no longer exists.");
    await assertYearOpen(when.d, session); // before the transaction: it uses the database connection too
    await withTransaction(async (tx) => {
      const run = inTx(tx);
      const r = (await run<Record<string, string>>("SELECT * FROM vat_returns WHERE id = $1 FOR UPDATE", [returnId]))[0];
      if (!r) throw new Error("That return no longer exists.");
      const latest = (await run<{ id: number }>("SELECT id FROM vat_returns ORDER BY period_to DESC, id DESC LIMIT 1"))[0]?.id;
      if (latest !== returnId) throw new Error("Only the latest return can be taken back.");
      if (Math.abs(Number(r.confirmed_amount)) > 0.004) throw new Error("Part of this return was already moved to costs. Take that back in the journal first.");
      for (const e of [r.closing_entry_id, r.review_entry_id]) if (e) await run("DELETE FROM journal_entries WHERE entry_id = $1", [e]);
      await run("DELETE FROM vat_returns WHERE id = $1", [returnId]); // its items go with it, so the payments wait again
      await run("INSERT INTO audit_log (user_id, username, action, detail) VALUES ($1,$2,'vat-return.undo',$3)", [session.id > 0 ? session.id : null, session.username, `VAT return ${periodLabel(String(r.period_from), String(r.period_to))} taken back`]);
    });
    revalidatePath("/", "layout");
    return {};
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not take the return back." };
  }
}

/** Administrator: which cost account the confirmed VAT goes to. */
export async function setVatCostAccount(accountNo: number): Promise<{ error?: string }> {
  const admin = await requireAdminForAction();
  if (!Number.isInteger(accountNo) || !(await queryOne("SELECT 1 FROM accounts WHERE account_no = $1", [accountNo]))) return { error: "That account does not exist." };
  await query("UPDATE app_settings SET account_no_vat_cost = $1 WHERE id = 1", [accountNo]);
  await writeAudit(admin, "vat-return.cost-account", String(accountNo));
  revalidatePath("/vat-returns");
  return {};
}

void addMonths;
