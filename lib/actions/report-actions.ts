"use server";

// Income / Expense reports and bank statements for a period.
//
// The invoice reports are built from invoice LINES (so they can be filtered and summarised by account
// or project). A document row sums only the lines that match the filters, shown with the paid and
// outstanding of the whole invoice. Proforma invoices never appear: they are quotes, not income.

import { query } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { listBankAccounts } from "@/lib/actions/banking-actions";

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
  /** Only the properties of this owner (owners' money companies). Left out = everyone. */
  ownerId?: number | null;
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
  const owner = p.ownerId ?? null;
  const params = p.kind === "income" ? [p.from, p.to, p.partyId, p.projectId, p.accountNo, byId, owner] : [p.from, p.to, p.partyId, p.projectId, p.accountNo, owner];

  const sql =
    p.kind === "income"
      ? `SELECT si.id, si.invoice_number AS number, si.date::text AS date, si.doc_type,
                CASE WHEN $6::boolean AND pr.property_no IS NOT NULL THEN pr.property_no ELSE c.name END AS party,
                COALESCE(pr.property_no, pr.code) AS property,
                CASE WHEN $6::boolean AND pr.property_no IS NOT NULL THEN pr.property_no ELSE c.name END AS group_party,
                l.account_no || ' ' || a.name AS group_account,
                COALESCE(pr.code || ' - ' || pr.name, '(none)') AS group_project,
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
           AND ($7::int IS NULL OR pr.owner_customer_id = $7)
         ORDER BY si.date, si.invoice_number, l.line_no`
      : `SELECT pi.id, pi.invoice_number AS number, pi.date::text AS date, 'Invoice' AS doc_type, s.name AS party,
                COALESCE(pr.property_no, pr.code) AS property,
                s.name AS group_party,
                l.account_no || ' ' || a.name AS group_account,
                COALESCE(pr.code || ' - ' || pr.name, '(none)') AS group_project,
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
           AND ($6::int IS NULL OR pr.owner_customer_id = $6)
         ORDER BY pi.date, pi.invoice_number, l.line_no`;

  const lines = await query<LineRow>(sql, params);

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

export type MoneyRow = {
  id: number;
  date: string;
  description: string | null;
  link_label: string | null;
  party: string | null;
  property: string | null;
  bank: string;
  transfer: boolean;
  inn: number;
  out: number;
  balance: number;
};

export type MoneyStatement = {
  /** The one bank account or cash box, or null for all of them together. */
  account: { id: number; name: string; account_no: number } | null;
  broughtForward: number;
  rows: MoneyRow[];
  totalIn: number;
  totalOut: number;
  /** opening + income + top-ups - expenses - withdrawals + transfers in - transfers out = closing
      (top-ups and withdrawals: the owners' own money, owners' money companies only; transfers: only when one account is shown) */
  income: number;
  topUps: number;
  expenses: number;
  withdrawals: number;
  transfersIn: number;
  transfersOut: number;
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
 * The bank and cash statement: every movement of money in a period, with a running balance. For one bank account or cash
 * box, or (bankAccountId null) for all of them together, where transfers between our own accounts are left out because
 * they cancel. Optionally for one property only. Money in is split into income and the owners' top-ups, money out into
 * expenses and the owners' withdrawals.
 */
export async function getMoneyStatement(from: string, to: string, projectId: number | null, bankAccountId: number | null): Promise<MoneyStatement | null> {
  await requireSession();
  const dayBefore = new Date(Date.parse(from + "T00:00:00Z") - 86400000).toISOString().slice(0, 10);
  const banks = await listBankAccounts(dayBefore, true);
  const account = bankAccountId != null ? banks.find((b) => b.id === bankAccountId) : null;
  if (bankAccountId != null && !account) return null;

  const move = "(bt.in_amount + bt.in_vat - bt.out_amount - bt.out_vat)";
  let broughtForward: number;
  if (projectId == null) {
    broughtForward = account ? account.balance : banks.reduce((s, a) => s + a.balance, 0);
  } else {
    const r = await query<{ b: string }>(
      `SELECT COALESCE(SUM(${move}), 0) AS b FROM bank_transactions bt JOIN bank_transaction_property bp ON bp.bank_transaction_id = bt.id
       WHERE bp.project_id = $1 AND bt.payment_date < $2::date AND ($3::int IS NULL OR bt.bank_account_id = $3::int)`,
      [projectId, from, bankAccountId]
    );
    broughtForward = Number(r[0]?.b ?? 0);
  }
  const rows = await query<{
    id: number; date: string; description: string | null; link_label: string | null; party: string | null; property: string | null; bank: string; inn: string; out: string; own: boolean; transfer: boolean;
  }>(
    `SELECT bt.id, bt.payment_date::text AS date, bt.description, ba.name AS bank, COALESCE(pj.property_no, pj.code) AS property,
            -- owners' money: the owner's name is replaced by the property ID in the Property column
            COALESCE(CASE WHEN (SELECT property_required FROM app_settings WHERE id = 1) THEN NULL ELSE cu.name END, su.name) AS party,
            CASE WHEN bt.transfer_id IS NOT NULL THEN 'Transfer between accounts'
                 WHEN si.invoice_number IS NOT NULL THEN 'Sales invoice ' || si.invoice_number
                 WHEN pi.invoice_number IS NOT NULL THEN 'Purchase invoice ' || pi.invoice_number
                 WHEN a.account_no IS NOT NULL THEN a.account_no || ' ' || a.name END
              || CASE WHEN e.name IS NOT NULL THEN ' · ' || e.name ELSE '' END AS link_label,
            (bt.in_amount + bt.in_vat) AS inn, (bt.out_amount + bt.out_vat) AS out,
            COALESCE(a.role = 'client_money', false) AS own, (bt.transfer_id IS NOT NULL) AS transfer
     FROM bank_transactions bt
     JOIN bank_accounts ba ON ba.id = bt.bank_account_id
     LEFT JOIN bank_transaction_property bp ON bp.bank_transaction_id = bt.id
     LEFT JOIN projects pj ON pj.id = bp.project_id
     LEFT JOIN sales_invoices si ON si.id = bt.sales_invoice_id
     LEFT JOIN customers cu ON cu.id = si.customer_id
     LEFT JOIN purchase_invoices pi ON pi.id = bt.purchase_invoice_id
     LEFT JOIN suppliers su ON su.id = pi.supplier_id
     LEFT JOIN accounts a ON a.account_no = bt.account_no
     LEFT JOIN employees e ON e.id = bt.employee_id
     WHERE bt.payment_date >= $1::date AND bt.payment_date <= $2::date
       AND ($3::int IS NULL OR bp.project_id = $3::int)
       AND ($4::int IS NOT NULL OR bt.transfer_id IS NULL)
       AND ($4::int IS NULL OR bt.bank_account_id = $4::int)
     ORDER BY bt.payment_date, bt.id`,
    [from, to, projectId, bankAccountId]
  );
  let running = broughtForward;
  let totalIn = 0, totalOut = 0, income = 0, topUps = 0, expenses = 0, withdrawals = 0, transfersIn = 0, transfersOut = 0;
  const out: MoneyRow[] = rows.map((r) => {
    const inn = Number(r.inn);
    const o = Number(r.out);
    running = Math.round((running + inn - o) * 100) / 100;
    totalIn += inn;
    totalOut += o;
    if (r.transfer) { transfersIn += inn; transfersOut += o; }
    else if (r.own) { topUps += inn; withdrawals += o; }
    else { income += inn; expenses += o; }
    return { id: r.id, date: r.date, description: r.description, link_label: r.link_label, party: r.party, property: r.property, bank: r.bank, transfer: r.transfer, inn, out: o, balance: running };
  });

  let topUp: MoneyStatement["topUp"] = null;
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
  return {
    account: account ? { id: account.id, name: account.name, account_no: account.account_no } : null,
    broughtForward, rows: out, totalIn, totalOut, income, topUps, expenses, withdrawals, transfersIn, transfersOut, closing: running, topUp,
  };
}
