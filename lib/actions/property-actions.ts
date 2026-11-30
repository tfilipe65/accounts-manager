"use server";

// Owners' money (the Client Account company). Every movement of money belongs to a property, and a property has an
// owner, so the balance of each owner's account is just the sum of the movements of that property. The property of a
// bank movement comes from the view bank_transaction_property: the property named on a direct entry, or the property
// on the lines of the invoice it pays. See db/migrations/20261201100000_property_on_entries.sql.

import { query, queryOne } from "@/lib/db";
import { requireSession } from "@/lib/auth";

export async function isPropertyMode(): Promise<boolean> {
  return !!(await queryOne<{ p: boolean }>("SELECT property_required AS p FROM app_settings WHERE id = 1"))?.p;
}

const MOVE = "(bt.in_amount + bt.in_vat - bt.out_amount - bt.out_vat)";

export type OwnerRow = {
  id: number;
  code: string;
  propertyNo: string | null;
  name: string;
  owner: string | null;
  minimum: number | null;
  received: number;
  paid: number;
  balance: number;
  /** Balance below the minimum the owner agreed to keep in the account. */
  below: boolean;
  /** What the owner needs to add to get back to the minimum. */
  topUp: number;
  lastMovement: string | null;
};

export type UnassignedItem = { id: number; date: string; description: string | null; bank: string; amount: number; why: string };

export type OwnersOverview = {
  rows: OwnerRow[];
  totals: { received: number; paid: number; balance: number };
  /** Entries that belong to no property (not a transfer between our own accounts): they must be fixed. */
  unassigned: UnassignedItem[];
  bankTotal: number;
  unassignedTotal: number;
  /** Bank + cash balance, less the owners' balances, less the unassigned entries. Anything but 0 means something is missing. */
  difference: number;
  asOf: string;
};

/** The balance of every property's account on a date (default: today). */
export async function getOwnersOverview(asOf?: string): Promise<OwnersOverview> {
  await requireSession();
  const date = asOf || new Date().toISOString().slice(0, 10);
  const rows = await query<{
    id: number; code: string; property_no: string | null; name: string; owner: string | null; minimum: string | null; received: string; paid: string; last: string | null;
  }>(
    `SELECT p.id, p.code, p.property_no, p.name, c.name AS owner, p.minimum_balance AS minimum,
            COALESCE(m.received, 0) AS received, COALESCE(m.paid, 0) AS paid, m.last
     FROM projects p
     LEFT JOIN customers c ON c.id = p.owner_customer_id
     LEFT JOIN (
       SELECT bp.project_id, SUM(bt.in_amount + bt.in_vat) AS received, SUM(bt.out_amount + bt.out_vat) AS paid, MAX(bt.payment_date)::text AS last
       FROM bank_transactions bt JOIN bank_transaction_property bp ON bp.bank_transaction_id = bt.id
       WHERE bp.project_id IS NOT NULL AND bt.payment_date <= $1::date
       GROUP BY bp.project_id
     ) m ON m.project_id = p.id
     ORDER BY p.code`,
    [date]
  );
  const owners: OwnerRow[] = rows.map((r) => {
    const received = Number(r.received);
    const paid = Number(r.paid);
    const balance = Math.round((received - paid) * 100) / 100;
    const minimum = r.minimum != null ? Number(r.minimum) : null;
    // an account with no movement for a year (an owner who has left) is not chased for a top-up
    const active = !!r.last && new Date(date).getTime() - new Date(r.last).getTime() < 366 * 86400000;
    const below = active && minimum != null && balance < minimum - 0.005;
    return {
      id: r.id,
      code: r.code,
      propertyNo: r.property_no,
      name: r.name,
      owner: r.owner,
      minimum,
      received,
      paid,
      balance,
      below,
      topUp: below && minimum != null ? Math.round((minimum - balance) * 100) / 100 : 0,
      lastMovement: r.last,
    };
  });

  const loose = await query<{ id: number; date: string; description: string | null; bank: string; amount: string; multi: boolean }>(
    `SELECT bt.id, bt.payment_date::text AS date, bt.description, ba.name AS bank, ${MOVE} AS amount,
            (bt.sales_invoice_id IS NOT NULL OR bt.purchase_invoice_id IS NOT NULL) AS multi
     FROM bank_transactions bt
     JOIN bank_accounts ba ON ba.id = bt.bank_account_id
     JOIN bank_transaction_property bp ON bp.bank_transaction_id = bt.id
     WHERE bp.project_id IS NULL AND bt.transfer_id IS NULL AND bt.payment_date <= $1::date
     ORDER BY bt.payment_date, bt.id`,
    [date]
  );
  const unassigned: UnassignedItem[] = loose.map((r) => ({
    id: r.id,
    date: r.date,
    description: r.description,
    bank: r.bank,
    amount: Number(r.amount),
    why: r.multi ? "Pays an invoice that has no property, or lines for different properties" : "No property chosen",
  }));

  const bank = await queryOne<{ total: string }>(
    `SELECT COALESCE((SELECT SUM(debit - credit) FROM opening_balances ob JOIN bank_accounts ba ON ba.account_no = ob.account_no WHERE ob.date <= $1::date), 0)
          + COALESCE((SELECT SUM(${MOVE}) FROM bank_transactions bt WHERE bt.payment_date <= $1::date), 0) AS total`,
    [date]
  );
  const bankTotal = Number(bank?.total ?? 0);
  const ownersTotal = owners.reduce((s, o) => s + o.balance, 0);
  const unassignedTotal = unassigned.reduce((s, u) => s + u.amount, 0);
  return {
    rows: owners,
    totals: { received: owners.reduce((s, o) => s + o.received, 0), paid: owners.reduce((s, o) => s + o.paid, 0), balance: ownersTotal },
    unassigned,
    bankTotal,
    unassignedTotal,
    difference: Math.round((bankTotal - ownersTotal - unassignedTotal) * 100) / 100,
    asOf: date,
  };
}

export type StatementLine = {
  id: number;
  date: string;
  ref: string | null;
  description: string | null;
  payee: string | null;
  inn: number;
  out: number;
  balance: number;
  /** income (rent and bookings received), topup / withdrawal (the owner's own money in / out), expense (paid for the property) */
  kind: "income" | "topup" | "withdrawal" | "expense";
};

export type OwnerStatement = {
  property: { id: number; code: string; propertyNo: string | null; name: string; owner: string | null; minimum: number | null };
  from: string;
  to: string;
  broughtForward: number;
  lines: StatementLine[];
  closing: number;
  totalIn: number;
  totalOut: number;
  /** The period in four parts: opening + income + top-ups - expenses - withdrawals = closing. */
  income: number;
  topUps: number;
  expenses: number;
  withdrawals: number;
  topUpNeeded: number;
  pay: { company: string | null; bank: string | null; iban: string | null; bic: string | null };
};

/** The statement of account of one property for a period: balance brought forward, every movement, closing balance. */
export async function getOwnerStatement(projectId: number, from: string, to: string): Promise<OwnerStatement | null> {
  await requireSession();
  const property = await queryOne<{ id: number; code: string; property_no: string | null; name: string; owner: string | null; minimum: string | null }>(
    `SELECT p.id, p.code, p.property_no, p.name, c.name AS owner, p.minimum_balance AS minimum
     FROM projects p LEFT JOIN customers c ON c.id = p.owner_customer_id WHERE p.id = $1`,
    [projectId]
  );
  if (!property) return null;
  const bf = await queryOne<{ b: string }>(
    `SELECT COALESCE(SUM(${MOVE}), 0) AS b
     FROM bank_transactions bt JOIN bank_transaction_property bp ON bp.bank_transaction_id = bt.id
     WHERE bp.project_id = $1 AND bt.payment_date < $2::date`,
    [projectId, from]
  );
  const rows = await query<{
    id: number; date: string; ref: string | null; description: string | null; payee: string | null; inn: string; out: string; own: boolean;
  }>(
    `SELECT bt.id, bt.payment_date::text AS date,
            COALESCE(si.invoice_number, pi.invoice_number) AS ref,
            bt.description,
            COALESCE(CASE WHEN cu.name IS NOT NULL THEN COALESCE(pj.property_no, cu.name) END, su.name, a.name) AS payee,
            (bt.in_amount + bt.in_vat) AS inn, (bt.out_amount + bt.out_vat) AS out,
            COALESCE(a.role = 'client_money', false) AS own
     FROM bank_transactions bt
     JOIN bank_transaction_property bp ON bp.bank_transaction_id = bt.id
     LEFT JOIN projects pj ON pj.id = bp.project_id
     LEFT JOIN sales_invoices si ON si.id = bt.sales_invoice_id
     LEFT JOIN customers cu ON cu.id = si.customer_id
     LEFT JOIN purchase_invoices pi ON pi.id = bt.purchase_invoice_id
     LEFT JOIN suppliers su ON su.id = pi.supplier_id
     LEFT JOIN accounts a ON a.account_no = bt.account_no
     WHERE bp.project_id = $1 AND bt.payment_date >= $2::date AND bt.payment_date <= $3::date
     ORDER BY bt.payment_date, bt.id`,
    [projectId, from, to]
  );
  const broughtForward = Math.round(Number(bf?.b ?? 0) * 100) / 100;
  let running = broughtForward;
  const lines: StatementLine[] = rows.map((r) => {
    const inn = Number(r.inn);
    const out = Number(r.out);
    running = Math.round((running + inn - out) * 100) / 100;
    // a sales number repeated across owners had the property code added when it was imported: show the number as it was
    let ref = r.ref;
    if (ref) {
      const suffix = ` ${property.code}`;
      const at = ref.lastIndexOf(suffix);
      if (at > 0 && ["", ...Array.from({ length: 9 }, (_, i) => `-${i + 2}`)].includes(ref.slice(at + suffix.length))) ref = ref.slice(0, at);
    }
    // the owner's own money in / out (top-ups, withdrawals) is kept apart from income and expenses of the property
    const kind: StatementLine["kind"] = r.own ? (inn > 0 ? "topup" : "withdrawal") : inn > 0 ? "income" : "expense";
    return { id: r.id, date: r.date, ref, description: r.description, payee: r.payee, inn, out, balance: running, kind };
  });
  const minimum = property.minimum != null ? Number(property.minimum) : null;
  const settings = await queryOne<{ company_name: string | null; bank_name: string | null; iban: string | null; bic: string | null }>(
    "SELECT company_name, bank_name, iban, bic FROM app_settings WHERE id = 1"
  );
  return {
    property: { id: property.id, code: property.code, propertyNo: property.property_no, name: property.name, owner: property.owner, minimum },
    from,
    to,
    broughtForward,
    lines,
    closing: running,
    totalIn: lines.reduce((s, l) => s + l.inn, 0),
    totalOut: lines.reduce((s, l) => s + l.out, 0),
    income: lines.filter((l) => l.kind === "income").reduce((s, l) => s + l.inn - l.out, 0),
    topUps: lines.filter((l) => l.kind === "topup").reduce((s, l) => s + l.inn - l.out, 0),
    expenses: lines.filter((l) => l.kind === "expense").reduce((s, l) => s + l.out - l.inn, 0),
    withdrawals: lines.filter((l) => l.kind === "withdrawal").reduce((s, l) => s + l.out - l.inn, 0),
    topUpNeeded: minimum != null && running < minimum ? Math.round((minimum - running) * 100) / 100 : 0,
    pay: { company: settings?.company_name ?? null, bank: settings?.bank_name ?? null, iban: settings?.iban ?? null, bic: settings?.bic ?? null },
  };
}
