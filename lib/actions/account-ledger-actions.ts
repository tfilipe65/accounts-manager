"use server";

// What is inside one account: every posting that makes up the balance the trial balance shows for it.
//
// The trial balance (trial-balance-actions.ts) assembles each account's balance from ten sources and never stores a ledger.
// This lists the same ten sources line by line for ONE account, with the same date rules (documents dated before the latest
// opening balance are carried inside it and are not counted again), so the lines always add up to the trial balance figure.
// The page shows that comparison, so a difference between the two would be visible.

import { query, queryOne } from "@/lib/db";
import { requireSession } from "@/lib/auth";

export type LedgerLine = {
  date: string;
  kind: string; // Opening balance, Journal, Bank, Sales invoice, Purchase invoice, Payment, VAT ...
  party: string;
  ref: string;
  description: string;
  debit: number;
  credit: number;
  href: string | null;
};

export type AccountLedger = {
  account: { account_no: number; name: string; subgroup_no: number; subgroup_name: string; group_name: string; statement: "P&L" | "Balance Sheet"; normal_balance: "debit" | "credit" };
  /** What the account held at the start of the period (balance sheet accounts only; income and cost accounts start from zero each year). Debit minus credit. */
  broughtForward: number;
  lines: LedgerLine[];
  /** Debit minus credit over everything up to the cutoff, exactly the way the trial balance builds it (before the P&L year restart). */
  totalNet: number;
};

/**
 * @param fromDate first day of the period shown ("YYYY-MM-DD"); earlier postings are summed into the brought-forward line (balance
 *                 sheet accounts) or left out (income and cost accounts)
 * @param cutoff   last day shown, or null for "as of now"
 */
export async function getAccountLedger(accountNo: number, fromDate: string, cutoff: string | null): Promise<AccountLedger | null> {
  await requireSession();
  const account = await queryOne<AccountLedger["account"]>(
    `SELECT a.account_no, a.name, sg.subgroup_no, sg.name AS subgroup_name, g.name AS group_name, g.statement, sg.normal_balance
     FROM accounts a JOIN account_subgroups sg ON sg.subgroup_no = a.subgroup_no JOIN account_groups g ON g.group_no = sg.group_no
     WHERE a.account_no = $1`,
    [accountNo]
  );
  if (!account) return null;

  const settings = await queryOne<{ ar: number | null; ap: number | null; st: number | null; pt: number | null }>(
    "SELECT account_no_ar AS ar, account_no_ap AS ap, account_no_sales_tax_payable AS st, account_no_purchase_tax_payable AS pt FROM app_settings WHERE id = 1"
  );
  const openingDate = (await queryOne<{ d: string | null }>("SELECT MAX(date)::text AS d FROM opening_balances"))?.d ?? null;

  // Every branch returns one signed amount, debit minus credit, exactly as the trial balance adds them up.
  const rows = await query<{ d: string; kind: string; party: string | null; ref: string | null; description: string | null; net: string; href: string | null }>(
    `
    WITH bank AS (
      SELECT bt.id, bt.payment_date AS d, bt.description, bt.in_amount, bt.in_vat, bt.out_amount, bt.out_vat, bt.account_no, bt.sales_invoice_id,
             bt.purchase_invoice_id, bt.split_id, ba.account_no AS bank_ledger_no, ba.name AS bank_name,
             COALESCE(c.name, s.name, e.name) AS party, COALESCE(si.invoice_number, pi.invoice_number) AS ref,
             CASE WHEN bt.split_id IS NOT NULL THEN '/banking/split/' || bt.split_id ELSE '/banking/' || bt.id END AS href
      FROM bank_transactions bt
      JOIN bank_accounts ba ON ba.id = bt.bank_account_id
      LEFT JOIN sales_invoices si ON si.id = bt.sales_invoice_id LEFT JOIN customers c ON c.id = si.customer_id
      LEFT JOIN purchase_invoices pi ON pi.id = bt.purchase_invoice_id LEFT JOIN suppliers s ON s.id = pi.supplier_id
      LEFT JOIN employees e ON e.id = bt.employee_id
      WHERE $6::date IS NULL OR bt.payment_date <= $6::date
    ),
    sinv AS (
      SELECT si.id, si.date, si.invoice_number, si.doc_type, c.name AS party,
             SUM(sil.quantity * sil.price_ex_vat * (1 - sil.discount_perc) * (1 + sil.vat_perc)) AS gross,
             SUM(sil.quantity * sil.price_ex_vat * (1 - sil.discount_perc) * sil.vat_perc) AS vat
      FROM sales_invoices si JOIN customers c ON c.id = si.customer_id JOIN sales_invoice_lines sil ON sil.sales_invoice_id = si.id
      WHERE si.doc_type <> 'Proforma' AND ($6::date IS NULL OR si.date <= $6::date) AND ($7::date IS NULL OR si.date >= $7::date)
      GROUP BY si.id, si.date, si.invoice_number, si.doc_type, c.name
    ),
    pinv AS (
      SELECT pi.id, pi.date, pi.invoice_number, s.name AS party,
             SUM(pil.amount_inc_vat) AS gross, SUM(pil.amount_inc_vat - pil.amount_inc_vat / (1 + pil.vat_perc)) AS vat
      FROM purchase_invoices pi JOIN suppliers s ON s.id = pi.supplier_id JOIN purchase_invoice_lines pil ON pil.purchase_invoice_id = pi.id
      WHERE ($6::date IS NULL OR pi.date <= $6::date) AND ($7::date IS NULL OR pi.date >= $7::date)
      GROUP BY pi.id, pi.date, pi.invoice_number, s.name
    )
    SELECT * FROM (
      SELECT date::text AS d, 'Opening balance' AS kind, NULL AS party, NULL AS ref, description, debit - credit AS net, '/opening-balance/' || id AS href
        FROM opening_balances WHERE account_no = $1 AND ($6::date IS NULL OR date <= $6::date)
      UNION ALL
      SELECT date::text, 'Journal', NULL, NULL, description, debit - credit, '/journal/' || id
        FROM journal_entries WHERE account_no = $1 AND ($6::date IS NULL OR date <= $6::date)
      UNION ALL
      SELECT d::text, 'Bank', party, ref, description, in_amount + in_vat - out_amount - out_vat, href FROM bank WHERE bank_ledger_no = $1
      UNION ALL
      SELECT d::text, 'Bank entry', party, ref, description, out_amount - in_amount, href FROM bank WHERE account_no = $1
      UNION ALL
      SELECT si.date::text, CASE WHEN si.doc_type = 'Credit Note' THEN 'Sales credit note' ELSE 'Sales invoice' END, c.name, si.invoice_number, sil.subject,
             -(sil.quantity * sil.price_ex_vat * (1 - sil.discount_perc)), '/income/' || si.id
        FROM sales_invoice_lines sil JOIN sales_invoices si ON si.id = sil.sales_invoice_id JOIN customers c ON c.id = si.customer_id
        WHERE sil.account_no = $1 AND si.doc_type <> 'Proforma' AND ($6::date IS NULL OR si.date <= $6::date) AND ($7::date IS NULL OR si.date >= $7::date)
      UNION ALL
      SELECT pi.date::text, 'Purchase invoice', s.name, pi.invoice_number, pil.description, pil.amount_inc_vat / (1 + pil.vat_perc), '/expense/' || pi.id
        FROM purchase_invoice_lines pil JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id JOIN suppliers s ON s.id = pi.supplier_id
        WHERE pil.account_no = $1 AND ($6::date IS NULL OR pi.date <= $6::date) AND ($7::date IS NULL OR pi.date >= $7::date)
      UNION ALL
      SELECT date::text, 'Sales invoice (receivable)', party, invoice_number, NULL, gross, '/income/' || id FROM sinv WHERE $1::int = $2::int
      UNION ALL
      SELECT d::text, 'Payment from client', party, ref, description, -(in_amount + in_vat - out_amount - out_vat), href FROM bank WHERE $1::int = $2::int AND sales_invoice_id IS NOT NULL
      UNION ALL
      SELECT date::text, 'Purchase invoice (payable)', party, invoice_number, NULL, -gross, '/expense/' || id FROM pinv WHERE $1::int = $3::int
      UNION ALL
      SELECT d::text, 'Payment to supplier', party, ref, description, out_amount + out_vat - in_amount - in_vat, href FROM bank WHERE $1::int = $3::int AND purchase_invoice_id IS NOT NULL
      UNION ALL
      SELECT date::text, 'VAT on sales invoice', party, invoice_number, NULL, -vat, '/income/' || id FROM sinv WHERE $1::int = $4::int
      UNION ALL
      SELECT d::text, 'VAT on bank entry', party, ref, description, -in_vat, href FROM bank WHERE $1::int = $4::int AND account_no IS NOT NULL
      UNION ALL
      SELECT date::text, 'VAT on purchase invoice', party, invoice_number, NULL, vat, '/expense/' || id FROM pinv WHERE $1::int = $5::int
      UNION ALL
      SELECT d::text, 'VAT on bank entry', party, ref, description, out_vat, href FROM bank WHERE $1::int = $5::int AND account_no IS NOT NULL
    ) x
    WHERE ABS(net) >= 0.000001
    ORDER BY d, kind, ref
    `,
    [accountNo, settings?.ar ?? 0, settings?.ap ?? 0, settings?.st ?? 0, settings?.pt ?? 0, cutoff, openingDate]
  );

  let broughtForward = 0;
  let totalNet = 0;
  const lines: LedgerLine[] = [];
  for (const r of rows) {
    const net = Number(r.net);
    totalNet += net;
    if (r.d < fromDate) {
      if (account.statement === "Balance Sheet") broughtForward += net;
      continue;
    }
    lines.push({
      date: r.d,
      kind: r.kind,
      party: r.party ?? "",
      ref: r.ref ?? "",
      description: r.description ?? "",
      debit: net > 0 ? net : 0,
      credit: net < 0 ? -net : 0,
      href: r.href,
    });
  }
  return { account, broughtForward, lines, totalNet };
}
