"use server";

// Income / Expense reports and bank statements for a period.
//
// The invoice reports are built from invoice LINES (so they can be filtered and summarised by account
// or project). A document row sums only the lines that match the filters, shown with the paid and
// outstanding of the whole invoice. Proforma invoices never appear: they are quotes, not income.

import { query } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { listBankAccounts, type BankTransactionRow } from "@/lib/actions/banking-actions";

export type ReportKind = "income" | "expense";
export type GroupBy = "party" | "account" | "project" | "month";
export type StatusFilter = "all" | "paid" | "outstanding";

export type ReportParams = {
  kind: ReportKind;
  from: string;
  to: string;
  partyId: number | null;
  projectId: number | null;
  accountNo: number | null;
  status: StatusFilter;
  groupBy: GroupBy;
};

export type ReportDocument = {
  id: number;
  number: string;
  date: string;
  docType: string;
  party: string;
  /** The property (ID, else code) each line of the document is for. */
  property: string | null;
  net: number;
  vat: number;
  gross: number;
  invoiceGross: number;
  invoicePaid: number;
  invoiceOutstanding: number;
};
export type ReportGroup = { label: string; count: number; net: number; vat: number; gross: number };
export type InvoiceReport = {
  documents: ReportDocument[];
  groups: ReportGroup[];
  totals: { count: number; net: number; vat: number; gross: number; outstanding: number };
};

type LineRow = {
  id: number;
  number: string;
  date: string;
  doc_type: string;
  party: string;
  property: string | null;
  group_party: string;
  group_account: string;
  group_project: string;
  month: string;
  net: string;
  vat: string;
  gross: string;
  invoice_gross: string;
  invoice_paid: string;
};

export async function getInvoiceReport(p: ReportParams): Promise<InvoiceReport> {
  await requireSession();
  // In a company that holds owners' money, an income document shows the property's ID in place of the owner's name.
  const byId = !!(await query<{ p: boolean }>("SELECT property_required AS p FROM app_settings WHERE id = 1"))[0]?.p;
  const params = [p.from, p.to, p.partyId, p.projectId, p.accountNo, byId];

  const sql =
    p.kind === "income"
      ? `SELECT si.id, si.invoice_number AS number, si.date::text AS date, si.doc_type,
                CASE WHEN $6::boolean AND pr.property_no IS NOT NULL THEN pr.property_no ELSE c.name END AS party,
                COALESCE(pr.property_no, pr.code) AS property,
                CASE WHEN $6::boolean AND pr.property_no IS NOT NULL THEN pr.property_no ELSE c.name END AS group_party,
                l.account_no || ' ' || a.name AS group_account,
                COALESCE(pr.code || ' - ' || pr.name, '(no project)') AS group_project,
                to_char(si.date, 'YYYY-MM') AS month,
                l.quantity * l.price_ex_vat * (1 - l.discount_perc) AS net,
                l.quantity * l.price_ex_vat * (1 - l.discount_perc) * l.vat_perc AS vat,
                l.quantity * l.price_ex_vat * (1 - l.discount_perc) * (1 + l.vat_perc) AS gross,
                COALESCE(ig.gross, 0) AS invoice_gross, COALESCE(ip.paid, 0) AS invoice_paid
         FROM sales_invoice_lines l
         JOIN sales_invoices si ON si.id = l.sales_invoice_id
         JOIN customers c ON c.id = si.customer_id
         JOIN accounts a ON a.account_no = l.account_no
         LEFT JOIN projects pr ON pr.id = l.project_id
         LEFT JOIN (SELECT sales_invoice_id, SUM(quantity * price_ex_vat * (1 - discount_perc) * (1 + vat_perc)) AS gross
                    FROM sales_invoice_lines GROUP BY 1) ig ON ig.sales_invoice_id = si.id
         LEFT JOIN (SELECT sales_invoice_id, SUM(amount) AS paid FROM sales_invoice_settlements GROUP BY 1) ip
                ON ip.sales_invoice_id = si.id
         WHERE si.date >= $1::date AND si.date <= $2::date AND si.doc_type <> 'Proforma'
           AND ($3::int IS NULL OR si.customer_id = $3) AND ($4::int IS NULL OR l.project_id = $4) AND ($5::int IS NULL OR l.account_no = $5)
         ORDER BY si.date, si.invoice_number, l.line_no`
      : `SELECT pi.id, pi.invoice_number AS number, pi.date::text AS date, 'Invoice' AS doc_type, s.name AS party,
                COALESCE(pr.property_no, pr.code) AS property,
                s.name AS group_party,
                l.account_no || ' ' || a.name AS group_account,
                COALESCE(pr.code || ' - ' || pr.name, '(no project)') AS group_project,
                to_char(pi.date, 'YYYY-MM') AS month,
                l.amount_inc_vat / (1 + l.vat_perc) AS net,
                l.amount_inc_vat - l.amount_inc_vat / (1 + l.vat_perc) AS vat,
                l.amount_inc_vat AS gross,
                COALESCE(ig.gross, 0) AS invoice_gross, COALESCE(ip.paid, 0) AS invoice_paid
         FROM purchase_invoice_lines l
         JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id
         JOIN suppliers s ON s.id = pi.supplier_id
         JOIN accounts a ON a.account_no = l.account_no
         LEFT JOIN projects pr ON pr.id = l.project_id
         LEFT JOIN (SELECT purchase_invoice_id, SUM(amount_inc_vat) AS gross FROM purchase_invoice_lines GROUP BY 1) ig ON ig.purchase_invoice_id = pi.id
         LEFT JOIN (SELECT purchase_invoice_id, SUM(amount) AS paid FROM purchase_invoice_settlements GROUP BY 1) ip
                ON ip.purchase_invoice_id = pi.id
         WHERE pi.date >= $1::date AND pi.date <= $2::date
           AND ($3::int IS NULL OR pi.supplier_id = $3) AND ($4::int IS NULL OR l.project_id = $4) AND ($5::int IS NULL OR l.account_no = $5)
         ORDER BY pi.date, pi.invoice_number, l.line_no`;

  const lines = await query<LineRow>(sql, p.kind === "income" ? params : params.slice(0, 5));

  const keep = (r: LineRow): boolean => {
    const outstanding = Number(r.invoice_gross) - Number(r.invoice_paid);
    if (p.status === "paid") return outstanding < 0.005;
    if (p.status === "outstanding") return outstanding >= 0.005;
    return true;
  };

  const docs = new Map<number, ReportDocument>();
  const groups = new Map<string, ReportGroup>();
  const groupKey = (r: LineRow) => (p.groupBy === "party" ? r.group_party : p.groupBy === "account" ? r.group_account : p.groupBy === "project" ? r.group_project : r.month);
  const seenInGroup = new Set<string>();

  for (const r of lines.filter(keep)) {
    const net = Number(r.net);
    const vat = Number(r.vat);
    const gross = Number(r.gross);
    const doc = docs.get(r.id) ?? {
      id: r.id,
      number: r.number,
      date: r.date,
      docType: r.doc_type,
      party: r.party,
      property: r.property,
      net: 0,
      vat: 0,
      gross: 0,
      invoiceGross: Number(r.invoice_gross),
      invoicePaid: Number(r.invoice_paid),
      invoiceOutstanding: Number(r.invoice_gross) - Number(r.invoice_paid),
    };
    doc.net += net;
    doc.vat += vat;
    doc.gross += gross;
    if (r.property && doc.property && !doc.property.split(", ").includes(r.property)) doc.property += `, ${r.property}`;
    docs.set(r.id, doc);

    const key = groupKey(r);
    const g = groups.get(key) ?? { label: key, count: 0, net: 0, vat: 0, gross: 0 };
    g.net += net;
    g.vat += vat;
    g.gross += gross;
    if (!seenInGroup.has(`${key}|${r.id}`)) {
      seenInGroup.add(`${key}|${r.id}`);
      g.count += 1;
    }
    groups.set(key, g);
  }

  const documents = Array.from(docs.values());
  return {
    documents,
    groups: Array.from(groups.values()).sort((a, b) => (p.groupBy === "month" ? a.label.localeCompare(b.label) : b.net - a.net)),
    totals: {
      count: documents.length,
      net: documents.reduce((s, d) => s + d.net, 0),
      vat: documents.reduce((s, d) => s + d.vat, 0),
      gross: documents.reduce((s, d) => s + d.gross, 0),
      outstanding: documents.reduce((s, d) => s + d.invoiceOutstanding, 0),
    },
  };
}

export type BankStatement = {
  account: { id: number; name: string; account_no: number };
  opening: number;
  closing: number;
  rows: (BankTransactionRow & { balance: number })[];
  totalIn: number;
  totalOut: number;
};

/** A bank or cash statement for a period: the balance before it, every line, and the balance after. */
export async function getBankStatement(bankAccountId: number, from: string, to: string): Promise<BankStatement | null> {
  await requireSession();
  const dayBefore = new Date(Date.parse(from + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
  const accounts = await listBankAccounts(dayBefore, true);
  const account = accounts.find((a) => a.id === bankAccountId);
  if (!account) return null;

  const rows = await query<{
    id: number;
    payment_date: string;
    description: string | null;
    link_label: string | null;
    employee_name: string | null;
    transfer_id: string | null;
    reconciled: boolean;
    in_amount: string;
    in_vat: string;
    out_amount: string;
    out_vat: string;
  }>(
    `SELECT bt.id, bt.payment_date::text AS payment_date, bt.description, bt.transfer_id, bt.reconciled, e.name AS employee_name,
            CASE WHEN bt.transfer_id IS NOT NULL THEN 'Transfer between accounts'
                 WHEN si.invoice_number IS NOT NULL THEN 'Sales invoice ' || si.invoice_number
                 WHEN pi.invoice_number IS NOT NULL THEN 'Purchase invoice ' || pi.invoice_number
                 WHEN a.account_no IS NOT NULL THEN a.account_no || ' ' || a.name END AS link_label,
            bt.in_amount, bt.in_vat, bt.out_amount, bt.out_vat
     FROM bank_transactions bt
     LEFT JOIN sales_invoices si ON si.id = bt.sales_invoice_id
     LEFT JOIN purchase_invoices pi ON pi.id = bt.purchase_invoice_id
     LEFT JOIN accounts a ON a.account_no = bt.account_no
     LEFT JOIN employees e ON e.id = bt.employee_id
     WHERE bt.bank_account_id = $1 AND bt.payment_date >= $2::date AND bt.payment_date <= $3::date
     ORDER BY bt.payment_date, bt.id`,
    [bankAccountId, from, to]
  );

  let running = account.balance;
  let totalIn = 0;
  let totalOut = 0;
  const out = rows.map((r) => {
    const inn = Number(r.in_amount) + Number(r.in_vat);
    const outAmt = Number(r.out_amount) + Number(r.out_vat);
    running += inn - outAmt;
    totalIn += inn;
    totalOut += outAmt;
    return {
      id: r.id,
      payment_date: r.payment_date,
      description: r.description,
      link_label: r.link_label,
      employee_name: r.employee_name,
      transfer_id: r.transfer_id,
      split_id: null,
      account_no: null,
      sales_invoice_id: null,
      purchase_invoice_id: null,
      employee_id: null,
      property: null,
      reconciled: r.reconciled,
      vat_perc: null,
      in_amount: Number(r.in_amount),
      in_vat: Number(r.in_vat),
      out_amount: Number(r.out_amount),
      out_vat: Number(r.out_vat),
      balance: running,
    };
  });
  return { account: { id: account.id, name: account.name, account_no: account.account_no }, opening: account.balance, closing: running, rows: out, totalIn, totalOut };
}

export type AllInOneRow = {
  id: number;
  date: string;
  description: string | null;
  link_label: string | null;
  party: string | null;
  property: string | null;
  bank: string;
  inn: number;
  out: number;
  balance: number;
};

export type AllInOneStatement = {
  broughtForward: number;
  rows: AllInOneRow[];
  totalIn: number;
  totalOut: number;
  /** opening + income + top-ups - expenses - withdrawals = closing (top-ups and withdrawals: the owners' own money, owners' money companies only) */
  income: number;
  topUps: number;
  expenses: number;
  withdrawals: number;
  closing: number;
  /** For one property with a minimum balance: what the owner must add to get back to it, and where to pay. */
  topUp: {
    code: string;
    propertyNo: string | null;
    minimum: number;
    needed: number;
    pay: { company: string | null; bank: string | null; iban: string | null; bic: string | null };
  } | null;
};

/**
 * One statement of everything that moved money, across every bank account and cash box (transfers between our own
 * accounts left out, they cancel). Optionally for one property only. Money in, money out and a running balance.
 */
export async function getAllInOneStatement(from: string, to: string, projectId: number | null): Promise<AllInOneStatement> {
  await requireSession();
  const dayBefore = new Date(Date.parse(from + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
  const move = "(bt.in_amount + bt.in_vat - bt.out_amount - bt.out_vat)";
  let broughtForward: number;
  if (projectId == null) {
    broughtForward = (await listBankAccounts(dayBefore, true)).reduce((s, a) => s + a.balance, 0);
  } else {
    const r = await query<{ b: string }>(
      `SELECT COALESCE(SUM(${move}), 0) AS b FROM bank_transactions bt JOIN bank_transaction_property bp ON bp.bank_transaction_id = bt.id
       WHERE bp.project_id = $1 AND bt.transfer_id IS NULL AND bt.payment_date < $2::date`,
      [projectId, from]
    );
    broughtForward = Number(r[0]?.b ?? 0);
  }
  const rows = await query<{
    id: number; date: string; description: string | null; link_label: string | null; party: string | null; property: string | null; bank: string; inn: string; out: string; own: boolean;
  }>(
    `SELECT bt.id, bt.payment_date::text AS date, bt.description, ba.name AS bank, COALESCE(pj.property_no, pj.code) AS property,
            -- owners' money: the owner's name is replaced by the property ID in the Property column
            COALESCE(CASE WHEN (SELECT property_required FROM app_settings WHERE id = 1) THEN NULL ELSE cu.name END, su.name) AS party,
            CASE WHEN si.invoice_number IS NOT NULL THEN 'Sales invoice ' || si.invoice_number
                 WHEN pi.invoice_number IS NOT NULL THEN 'Purchase invoice ' || pi.invoice_number
                 WHEN a.account_no IS NOT NULL THEN a.account_no || ' ' || a.name END AS link_label,
            (bt.in_amount + bt.in_vat) AS inn, (bt.out_amount + bt.out_vat) AS out,
            COALESCE(a.role = 'client_money', false) AS own
     FROM bank_transactions bt
     JOIN bank_accounts ba ON ba.id = bt.bank_account_id
     LEFT JOIN bank_transaction_property bp ON bp.bank_transaction_id = bt.id
     LEFT JOIN projects pj ON pj.id = bp.project_id
     LEFT JOIN sales_invoices si ON si.id = bt.sales_invoice_id
     LEFT JOIN customers cu ON cu.id = si.customer_id
     LEFT JOIN purchase_invoices pi ON pi.id = bt.purchase_invoice_id
     LEFT JOIN suppliers su ON su.id = pi.supplier_id
     LEFT JOIN accounts a ON a.account_no = bt.account_no
     WHERE bt.transfer_id IS NULL AND bt.payment_date >= $1::date AND bt.payment_date <= $2::date AND ($3::int IS NULL OR bp.project_id = $3::int)
     ORDER BY bt.payment_date, bt.id`,
    [from, to, projectId]
  );
  let running = broughtForward;
  let totalIn = 0;
  let totalOut = 0;
  let income = 0, topUps = 0, expenses = 0, withdrawals = 0;
  const out: AllInOneRow[] = rows.map((r) => {
    const inn = Number(r.inn);
    const o = Number(r.out);
    running = Math.round((running + inn - o) * 100) / 100;
    totalIn += inn;
    totalOut += o;
    if (r.own) { topUps += inn; withdrawals += o; }
    else { income += inn; expenses += o; }
    return { id: r.id, date: r.date, description: r.description, link_label: r.link_label, party: r.party, property: r.property, bank: r.bank, inn, out: o, balance: running };
  });
  let topUp: AllInOneStatement["topUp"] = null;
  if (projectId != null) {
    const pr = await query<{ code: string; property_no: string | null; minimum: string | null }>("SELECT code, property_no, minimum_balance AS minimum FROM projects WHERE id = $1", [projectId]);
    if (pr[0]?.minimum != null) {
      const st = await query<{ company_name: string | null; bank_name: string | null; iban: string | null; bic: string | null }>(
        "SELECT company_name, bank_name, iban, bic FROM app_settings WHERE id = 1"
      );
      const minimum = Number(pr[0].minimum);
      topUp = {
        code: pr[0].code,
        propertyNo: pr[0].property_no,
        minimum,
        needed: running < minimum ? Math.round((minimum - running) * 100) / 100 : 0,
        pay: { company: st[0]?.company_name ?? null, bank: st[0]?.bank_name ?? null, iban: st[0]?.iban ?? null, bic: st[0]?.bic ?? null },
      };
    }
  }
  return { broughtForward, rows: out, totalIn, totalOut, income, topUps, expenses, withdrawals, closing: running, topUp };
}
