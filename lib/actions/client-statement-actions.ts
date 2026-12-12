"use server";

// Client Statement of Account (owners' money companies): everything that belongs to a property (or an owner, or all of
// them) in a period, paid or not:
//   * income documents and expense documents, as the Inc / Exp Report lists them (a bank payment of a document is not
//     repeated, the document already stands for it),
//   * the entries made straight to the property without a document: the owner's top-ups and withdrawals, bank fees.
// Money in for the owner is a plus (income, top-ups), money out a minus (expenses, withdrawals). With the balance brought
// forward and a running balance, and the top-up message when the property has a minimum balance.

import { query, queryOne } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { getInvoiceReport } from "@/lib/actions/report-actions";

export type StatementParams = { from: string; to: string; ownerId: number | null; projectId: number | null; accountNo: number | null; groupBy: "project" | "account" | "month" };

export type StatementKind = "income" | "expense" | "topup" | "withdrawal";

export type StatementRow = {
  key: string;
  kind: StatementKind;
  date: string;
  number: string;
  /** What the Type column shows: the kind of sales document, "Expense", "Top-up", "Withdrawal", "Bank income", "Bank expense". */
  typeLabel: string;
  property: string | null;
  /** The supplier of an expense, or what a bank entry says. */
  name: string | null;
  /** Money in for the owner as a plus, money out as a minus. */
  sNet: number;
  sVat: number;
  sGross: number;
  /** Of the whole invoice; null for a bank entry. */
  outstanding: number | null;
  balance: number;
};

export type StatementGroup = { label: string; count: number; income: number; expenses: number; topUps: number; withdrawals: number; balance: number };

export type ClientStatement = {
  rows: StatementRow[];
  groups: StatementGroup[];
  broughtForward: number;
  closing: number;
  totals: { count: number; income: number; expenses: number; topUps: number; withdrawals: number; net: number; vat: number; gross: number; outstanding: number };
  /** For one property with a minimum balance: what the owner must add to get back to it, and where to pay. */
  topUp: {
    code: string;
    propertyNo: string | null;
    name: string;
    minimum: number;
    needed: number;
    pay: { company: string | null; bank: string | null; iban: string | null; bic: string | null };
  } | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100 + 0; // + 0 turns a -0 into 0
const ORDER: Record<StatementKind, number> = { income: 0, topup: 1, expense: 2, withdrawal: 3 };
const EARLIEST = "1900-01-01";

type BankRow = {
  id: number; date: string; description: string | null; property: string | null; net: string; vat: string; own: boolean;
  group_project: string; group_account: string; month: string;
};

export async function getClientStatement(p: StatementParams): Promise<ClientStatement> {
  await requireSession();
  const dayBefore = new Date(Date.parse(p.from + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
  const base = { partyId: null, projectId: p.projectId, accountNo: p.accountNo, status: "all" as const, groupBy: p.groupBy, ownerId: p.ownerId };
  const [inc, exp, incBefore, expBefore, bank] = await Promise.all([
    getInvoiceReport({ ...base, kind: "income", from: p.from, to: p.to }),
    getInvoiceReport({ ...base, kind: "expense", from: p.from, to: p.to }),
    getInvoiceReport({ ...base, kind: "income", from: EARLIEST, to: dayBefore }),
    getInvoiceReport({ ...base, kind: "expense", from: EARLIEST, to: dayBefore }),
    // entries made straight to a property (no document, not a transfer between our own accounts), up to the end of the period
    query<BankRow>(
      `SELECT bt.id, bt.payment_date::text AS date, bt.description, COALESCE(pj.property_no, pj.code) AS property,
              (bt.in_amount - bt.out_amount) AS net, (bt.in_vat - bt.out_vat) AS vat,
              COALESCE(a.role = 'client_money', false) AS own,
              COALESCE(pj.code || ' - ' || pj.name, '(none)') AS group_project,
              COALESCE(bt.account_no || ' ' || a.name, '(none)') AS group_account,
              to_char(bt.payment_date, 'YYYY-MM') AS month
       FROM bank_transactions bt
       JOIN projects pj ON pj.id = bt.project_id
       LEFT JOIN accounts a ON a.account_no = bt.account_no
       WHERE bt.sales_invoice_id IS NULL AND bt.purchase_invoice_id IS NULL AND bt.transfer_id IS NULL
         AND bt.payment_date <= $1::date
         AND ($2::int IS NULL OR bt.project_id = $2) AND ($3::int IS NULL OR pj.owner_customer_id = $3) AND ($4::int IS NULL OR bt.account_no = $4)
       ORDER BY bt.payment_date, bt.id`,
      [p.to, p.projectId, p.ownerId, p.accountNo]
    ),
  ]);

  const bankBefore = bank.filter((b) => b.date < p.from);
  const bankIn = bank.filter((b) => b.date >= p.from);
  const broughtForward = r2(incBefore.totals.gross - expBefore.totals.gross + bankBefore.reduce((s, b) => s + Number(b.net) + Number(b.vat), 0));

  const rows: Omit<StatementRow, "balance">[] = [
    ...inc.documents.map((d) => ({ key: `i${d.id}`, kind: "income" as const, date: d.date, number: d.number, typeLabel: d.docType, property: d.property, name: null, sNet: d.net, sVat: d.vat, sGross: d.gross, outstanding: d.invoiceOutstanding })),
    ...exp.documents.map((d) => ({ key: `e${d.id}`, kind: "expense" as const, date: d.date, number: d.number, typeLabel: "Expense", property: d.property, name: d.party, sNet: 0 - d.net, sVat: 0 - d.vat, sGross: 0 - d.gross, outstanding: d.invoiceOutstanding })),
    ...bankIn.map((b) => {
      const net = Number(b.net), vat = Number(b.vat), gross = net + vat;
      const kind: StatementKind = b.own ? (gross >= 0 ? "topup" : "withdrawal") : gross >= 0 ? "income" : "expense";
      const typeLabel = kind === "topup" ? "Top-up" : kind === "withdrawal" ? "Withdrawal" : kind === "income" ? "Bank income" : "Bank expense";
      return { key: `b${b.id}`, kind, date: b.date, number: "", typeLabel, property: b.property, name: b.description, sNet: net, sVat: vat, sGross: gross, outstanding: null };
    }),
  ].sort((a, b) => a.date.localeCompare(b.date) || ORDER[a.kind] - ORDER[b.kind] || a.number.localeCompare(b.number, undefined, { numeric: true }));

  let running = broughtForward;
  const out: StatementRow[] = rows.map((r) => {
    running = r2(running + r.sGross);
    return { ...r, balance: running };
  });

  // the summary table: one line per property, account or month
  const byLabel = new Map<string, StatementGroup>();
  const add = (label: string, count: number, gross: number, kind: StatementKind) => {
    const g = byLabel.get(label) ?? { label, count: 0, income: 0, expenses: 0, topUps: 0, withdrawals: 0, balance: 0 };
    g.count += count;
    if (kind === "income") g.income += gross;
    else if (kind === "expense") g.expenses += gross;
    else if (kind === "topup") g.topUps += gross;
    else g.withdrawals += gross;
    byLabel.set(label, g);
  };
  for (const g of inc.groups) add(g.label, g.count, g.gross, "income");
  for (const g of exp.groups) add(g.label, g.count, g.gross, "expense");
  for (const b of bankIn) {
    const gross = Number(b.net) + Number(b.vat);
    const kind: StatementKind = b.own ? (gross >= 0 ? "topup" : "withdrawal") : gross >= 0 ? "income" : "expense";
    add(p.groupBy === "project" ? b.group_project : p.groupBy === "account" ? b.group_account : b.month, 1, Math.abs(gross), kind);
  }
  const groups = Array.from(byLabel.values()).map((g) => ({
    ...g, income: r2(g.income), expenses: r2(g.expenses), topUps: r2(g.topUps), withdrawals: r2(g.withdrawals),
    balance: r2(g.income - g.expenses + g.topUps - g.withdrawals),
  }));
  const size = (g: StatementGroup) => Math.abs(g.income) + Math.abs(g.expenses) + Math.abs(g.topUps) + Math.abs(g.withdrawals);
  groups.sort((a, b) => (p.groupBy === "month" ? a.label.localeCompare(b.label) : size(b) - size(a)));

  // income and top-ups as they are, expenses and withdrawals as positive amounts taken away (a credit note lowers its own kind)
  const sum = (k: StatementKind) => r2(out.filter((r) => r.kind === k).reduce((s, r) => s + (k === "income" || k === "topup" ? r.sGross : -r.sGross), 0));
  const closing = out.length ? out[out.length - 1].balance : broughtForward;

  // the top-up message: for one property that has a minimum balance (or an owner who has only that one property)
  let topUp: ClientStatement["topUp"] = null;
  if (p.accountNo == null) {
    const props = await query<{ id: number; code: string; property_no: string | null; name: string; minimum: string | null }>(
      `SELECT id, code, property_no, name, minimum_balance AS minimum FROM projects
       WHERE ($1::int IS NOT NULL AND id = $1) OR ($1::int IS NULL AND $2::int IS NOT NULL AND owner_customer_id = $2)`,
      [p.projectId, p.ownerId]
    );
    const prop = props.length === 1 ? props[0] : null;
    if (prop && prop.minimum != null) {
      const st = await queryOne<{ company_name: string | null; bank_name: string | null; iban: string | null; bic: string | null }>("SELECT company_name, bank_name, iban, bic FROM app_settings WHERE id = 1");
      const minimum = Number(prop.minimum);
      topUp = {
        code: prop.code, propertyNo: prop.property_no, name: prop.name, minimum,
        needed: closing < minimum ? r2(minimum - closing) : 0,
        pay: { company: st?.company_name ?? null, bank: st?.bank_name ?? null, iban: st?.iban ?? null, bic: st?.bic ?? null },
      };
    }
  }

  return {
    rows: out,
    groups,
    broughtForward,
    closing,
    totals: {
      count: out.length,
      income: sum("income"),
      expenses: sum("expense"),
      topUps: sum("topup"),
      withdrawals: sum("withdrawal"),
      net: r2(out.reduce((s, r) => s + r.sNet, 0)),
      vat: r2(out.reduce((s, r) => s + r.sVat, 0)),
      gross: r2(out.reduce((s, r) => s + r.sGross, 0)),
      outstanding: r2(out.reduce((s, r) => s + (r.outstanding ?? 0), 0)),
    },
    topUp,
  };
}
