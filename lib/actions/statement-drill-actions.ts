"use server";

// What is behind a number on the Income Statement / Profit & Loss: every ledger entry that makes up the clicked line,
// for the clicked month, quarter or whole year, and the means to correct the account an entry was booked to.
// The entries come from the same four places as getStatement() (pl-actions.ts): journal lines, bank entries booked
// straight to an account, and the lines of sales and purchase invoices, so the list always adds up to the number.

import { revalidatePath } from "next/cache";
import { query, queryOne, withTransaction } from "@/lib/db";
import { requireSession } from "@/lib/auth";
import { assertYearOpen } from "@/lib/year-close";
import { assertLineAccounts } from "@/lib/account-rules";

export type DrillSource = "journal" | "bank" | "sales" | "purchase";

export type DrillItem = {
  source: DrillSource;
  id: number;
  date: string;
  description: string;
  party: string | null;
  account_no: number;
  account_name: string;
  /** As the statement shows it: income positive, a cost positive, a refund or credit negative. */
  amount: number;
  /** Where the full edit page is. */
  openHref: string | null;
  /** A payroll line: its account is chosen by the payroll run, so it is not changed here. */
  locked: boolean;
};

export type DrillSection = { label: string; kind: "income" | "cost"; items: DrillItem[]; total: number };
export type DrillResult = { title: string; periodLabel: string; sections: DrillSection[]; result: number | null; resultLabel: string | null };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

type Row = {
  source: DrillSource;
  id: number;
  date: string;
  description: string | null;
  party: string | null;
  account_no: number;
  account_name: string;
  subgroup_no: number;
  group_no: number;
  role: string | null;
  net: string;
  ref: string | null;
  parent_id: number | null;
  employee_id: number | null;
};

const OTHER_INCOME = ["other_income", "interest_income"];
const OTHER_EXPENSE = ["other_expense", "interest_expense"];

type Pick = { label: string; kind: "income" | "cost"; test: (r: Row) => boolean };

function sectionsFor(scope: string): { title: string; picks: Pick[]; resultLabel: string | null } | null {
  const revenue: Pick = { label: "Revenue", kind: "income", test: (r) => r.role === "revenue" };
  const cos: Pick = { label: "Cost of sales", kind: "cost", test: (r) => r.group_no === 2 };
  const isOpex = (r: Row) => r.group_no === 3 && !OTHER_EXPENSE.includes(r.role ?? "") && r.role !== "income_tax";
  const opex: Pick = { label: "Operating expenses", kind: "cost", test: isOpex };
  const otherIncome: Pick = { label: "Other income & gains", kind: "income", test: (r) => OTHER_INCOME.includes(r.role ?? "") };
  const otherExp: Pick = { label: "Other expenses & losses", kind: "cost", test: (r) => OTHER_EXPENSE.includes(r.role ?? "") };
  const tax: Pick = { label: "Income tax", kind: "cost", test: (r) => r.role === "income_tax" };

  const m = scope.match(/^(opex|other-exp)-(\d+)$/);
  if (m) {
    const no = Number(m[2]);
    const base = m[1] === "opex" ? opex : otherExp;
    return { title: "", picks: [{ ...base, label: "", test: (r) => base.test(r) && r.subgroup_no === no }], resultLabel: null };
  }
  switch (scope) {
    case "revenue": return { title: "Revenue", picks: [revenue], resultLabel: null };
    case "cos": return { title: "Cost of sales", picks: [cos], resultLabel: null };
    case "opex": return { title: "Operating expenses", picks: [opex], resultLabel: null };
    case "other-income": return { title: "Other income & gains", picks: [otherIncome], resultLabel: null };
    case "other-expenses": return { title: "Other expenses & losses", picks: [otherExp], resultLabel: null };
    case "tax": return { title: "Income tax", picks: [tax], resultLabel: null };
    case "gross": return { title: "Gross profit", picks: [revenue, cos], resultLabel: "Gross profit" };
    case "operating": return { title: "Operating result", picks: [revenue, cos, opex], resultLabel: "Operating result" };
    case "before-tax": return { title: "Income before tax", picks: [revenue, cos, opex, otherIncome, otherExp], resultLabel: "Income before tax" };
    case "net": return { title: "Net income", picks: [revenue, cos, opex, otherIncome, otherExp, tax], resultLabel: "Net income" };
    default: return null;
  }
}

/** period: 1-12 (months view), 1-4 (quarters view), or 0 for the whole year. */
export async function listStatementTransactions(input: { year: number; scope: string; view: "months" | "quarters"; period: number }): Promise<DrillResult | null> {
  await requireSession();
  const def = sectionsFor(input.scope);
  if (!def || !Number.isInteger(input.year)) return null;
  if (!def.title) {
    const sg = await queryOne<{ name: string }>("SELECT name FROM account_subgroups WHERE subgroup_no = $1", [Number(input.scope.split("-").pop())]);
    def.title = sg?.name ?? "Entries";
  }

  let months: number[];
  let periodLabel: string;
  if (input.period >= 1 && input.view === "months" && input.period <= 12) {
    months = [input.period];
    periodLabel = `${MONTHS[input.period - 1]} ${input.year}`;
  } else if (input.period >= 1 && input.view === "quarters" && input.period <= 4) {
    months = [1, 2, 3].map((i) => (input.period - 1) * 3 + i);
    periodLabel = `Q${input.period} ${input.year}`;
  } else {
    months = Array.from({ length: 12 }, (_, i) => i + 1);
    periodLabel = `the whole of ${input.year}`;
  }

  const rows = await query<Row>(
    `
    SELECT x.*, a.name AS account_name, a.subgroup_no, sg.group_no, sg.role
    FROM (
      SELECT 'journal' AS source, je.id, je.date::text AS date, je.description, NULL::text AS party, je.account_no, (je.debit - je.credit) AS net,
             je.entry_id AS ref, NULL::int AS parent_id, je.employee_id
      FROM journal_entries je
      WHERE EXTRACT(YEAR FROM je.date) = $1 AND EXTRACT(MONTH FROM je.date) = ANY($2::int[])
      UNION ALL
      SELECT 'bank', bt.id, bt.payment_date::text, bt.description, NULL, bt.account_no, (bt.out_amount - bt.in_amount),
             bt.split_id, NULL, NULL
      FROM bank_transactions bt
      WHERE bt.account_no IS NOT NULL AND EXTRACT(YEAR FROM bt.payment_date) = $1 AND EXTRACT(MONTH FROM bt.payment_date) = ANY($2::int[])
      UNION ALL
      SELECT 'sales', sil.id, si.date::text, si.invoice_number || COALESCE(' · ' || NULLIF(sil.subject, ''), ''), c.name, sil.account_no,
             -(sil.quantity * sil.price_ex_vat * (1 - sil.discount_perc)), NULL, si.id, NULL
      FROM sales_invoice_lines sil
      JOIN sales_invoices si ON si.id = sil.sales_invoice_id JOIN customers c ON c.id = si.customer_id
      WHERE si.doc_type <> 'Proforma' AND EXTRACT(YEAR FROM si.date) = $1 AND EXTRACT(MONTH FROM si.date) = ANY($2::int[])
      UNION ALL
      SELECT 'purchase', pil.id, pi.date::text, pi.invoice_number || COALESCE(' · ' || NULLIF(pil.description, ''), ''), s.name, pil.account_no,
             (pil.amount_inc_vat / (1 + pil.vat_perc)), NULL, pi.id, NULL
      FROM purchase_invoice_lines pil
      JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id JOIN suppliers s ON s.id = pi.supplier_id
      WHERE EXTRACT(YEAR FROM pi.date) = $1 AND EXTRACT(MONTH FROM pi.date) = ANY($2::int[])
    ) x
    JOIN accounts a ON a.account_no = x.account_no
    JOIN account_subgroups sg ON sg.subgroup_no = a.subgroup_no
    WHERE sg.group_no IN (1, 2, 3, 9)
    ORDER BY x.date, x.id
    `,
    [input.year, months]
  );

  const openHref = (r: Row): string | null => {
    if (r.source === "journal") return r.ref && !r.employee_id ? `/journal/entry/${r.ref}` : r.employee_id ? null : `/journal/${r.id}`;
    if (r.source === "bank") return r.ref ? `/banking/split/${r.ref}` : `/banking/${r.id}`;
    if (r.source === "sales") return `/income/${r.parent_id}`;
    return `/expense/${r.parent_id}`;
  };

  const sections: DrillSection[] = def.picks.map((p) => {
    const sign = p.kind === "income" ? -1 : 1; // the ledger holds debit - credit
    const items: DrillItem[] = rows
      .filter(p.test)
      .map((r) => ({
        source: r.source,
        id: r.id,
        date: r.date,
        description: r.description ?? "",
        party: r.party,
        account_no: r.account_no,
        account_name: r.account_name,
        amount: sign * Number(r.net),
        openHref: openHref(r),
        locked: r.source === "journal" && r.employee_id != null,
      }));
    return { label: p.label, kind: p.kind, items, total: items.reduce((t, i) => t + i.amount, 0) };
  });
  const result = def.resultLabel ? sections.reduce((t, s) => t + (s.kind === "income" ? s.total : -s.total), 0) : null;
  return { title: def.title, periodLabel, sections, result, resultLabel: def.resultLabel };
}

/** Book one entry to another account (the correction of a wrong classification). Only the account changes. */
export async function reclassifyEntry(input: { source: DrillSource; id: number; accountNo: number }): Promise<{ error?: string }> {
  const session = await requireSession();
  const { source, id, accountNo } = input;
  if (!Number.isInteger(id) || !Number.isInteger(accountNo)) return { error: "Choose an account." };
  const acct = await queryOne<{ account_no: number; name: string }>("SELECT account_no, name FROM accounts WHERE account_no = $1", [accountNo]);
  if (!acct) return { error: "That account does not exist." };
  try {
    if (source === "journal") {
      const row = await queryOne<{ date: string; employee_id: number | null }>("SELECT date::text, employee_id FROM journal_entries WHERE id = $1", [id]);
      if (!row) return { error: "That entry no longer exists." };
      if (row.employee_id) return { error: "This is a payroll line: its account comes from the payroll run." };
      await assertYearOpen(row.date, session);
      await query("UPDATE journal_entries SET account_no = $2 WHERE id = $1", [id, accountNo]);
    } else if (source === "bank") {
      const row = await queryOne<{ date: string; account_no: number | null }>("SELECT payment_date::text AS date, account_no FROM bank_transactions WHERE id = $1", [id]);
      if (!row || row.account_no == null) return { error: "That entry no longer exists." };
      await assertYearOpen(row.date, session);
      await query("UPDATE bank_transactions SET account_no = $2 WHERE id = $1", [id, accountNo]);
    } else if (source === "sales") {
      const row = await queryOne<{ date: string }>("SELECT si.date::text AS date FROM sales_invoice_lines l JOIN sales_invoices si ON si.id = l.sales_invoice_id WHERE l.id = $1", [id]);
      if (!row) return { error: "That invoice line no longer exists." };
      await assertYearOpen(row.date, session);
      await withTransaction(async (client) => {
        await assertLineAccounts(client, "income", [accountNo]);
        await client.query("UPDATE sales_invoice_lines SET account_no = $2 WHERE id = $1", [id, accountNo]);
      });
    } else {
      const row = await queryOne<{ date: string }>("SELECT pi.date::text AS date FROM purchase_invoice_lines l JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id WHERE l.id = $1", [id]);
      if (!row) return { error: "That invoice line no longer exists." };
      await assertYearOpen(row.date, session);
      await withTransaction(async (client) => {
        await assertLineAccounts(client, "expense", [accountNo]);
        await client.query("UPDATE purchase_invoice_lines SET account_no = $2 WHERE id = $1", [id, accountNo]);
      });
    }
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not change the account." };
  }
  for (const p of ["/income-statement", "/profit-and-loss", "/statement-lines", "/summary", "/trial-balance", "/banking", "/income", "/expense", "/journal", "/"]) revalidatePath(p);
  return {};
}
