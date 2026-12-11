// Reads the tax reminders for the current company: the deadlines (lib/tax-reminders.ts), and for each one whether the
// payment is already in the books. Computed once per page request, however many places on the page show it.

import { cache } from "react";
import { query, queryOne } from "@/lib/db";
import { accountNoByRole } from "@/lib/roles";
import {
  obligationsBetween,
  todayIso,
  daysBetween,
  SOON_DAYS,
  LOOK_AHEAD_DAYS,
  type CustomTax,
  type Obligation,
  type ReminderState,
  type TaxSettings,
} from "@/lib/tax-reminders";

export type Reminder = Obligation & {
  state: ReminderState;
  /** Days past the deadline (overdue) or days left (anything else). */
  days: number;
  note: string | null;
  markedBy: string | null;
};

export type TaxReminders = {
  /** Why nothing is being raised (an empty company), or null. */
  quiet: string | null;
  settings: TaxSettings[];
  custom: CustomTax[];
  since: string;
  today: string;
  /** Everything from `since` to 45 days ahead, soonest first. */
  reminders: Reminder[];
  overdue: number;
  soon: number;
};

const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10);

type Found = "paid" | "billed" | "none";

/** Is the payment of this deadline in the books? Looks for it by name ("TSU 11.2026"), and for IVA and IRC by account and date. */
async function findPayment(o: Obligation, accounts: { settlement: number | null; incomeTax: number | null }): Promise<Found> {
  let found: Found = "none";
  if (o.token) {
    const like = `%${o.token.replace(/\./g, "_")}%`;
    const r = await queryOne<{ bills: number; billed: string; paid: string; direct: string }>(
      `SELECT
         (SELECT COUNT(*)::int FROM purchase_invoices p WHERE p.invoice_number ILIKE $1) AS bills,
         (SELECT COALESCE(SUM(l.amount_inc_vat), 0) FROM purchase_invoice_lines l JOIN purchase_invoices p ON p.id = l.purchase_invoice_id WHERE p.invoice_number ILIKE $1) AS billed,
         (SELECT COALESCE(SUM(b.out_amount + b.out_vat - b.in_amount - b.in_vat), 0) FROM bank_transactions b JOIN purchase_invoices p ON p.id = b.purchase_invoice_id WHERE p.invoice_number ILIKE $1) AS paid,
         (SELECT COALESCE(SUM(b.out_amount + b.out_vat - b.in_amount - b.in_vat), 0) FROM bank_transactions b WHERE b.purchase_invoice_id IS NULL AND b.description ILIKE $1) AS direct`,
      [like]
    );
    if (r) {
      const billed = Number(r.billed), paid = Number(r.paid), direct = Number(r.direct);
      if (direct > 0.005 || (billed > 0 && paid > 0.005 && paid >= billed - 0.005)) return "paid";
      if (r.bills > 0) found = "billed";
    }
  }
  if (o.tax === "iva" && accounts.settlement != null && o.periodTo) {
    const from = addDays(o.periodTo, 1), to = addDays(o.due, 30);
    const r = await queryOne<{ bank: number; bills: number }>(
      `SELECT
         (SELECT COUNT(*)::int FROM bank_transactions WHERE account_no = $1::int AND out_amount > 0 AND payment_date BETWEEN $2 AND $3) AS bank,
         (SELECT COUNT(*)::int FROM purchase_invoice_lines l JOIN purchase_invoices p ON p.id = l.purchase_invoice_id WHERE l.account_no = $1::int AND p.date BETWEEN $2 AND $3) AS bills`,
      [accounts.settlement, from, to]
    );
    if (r && r.bank > 0) return "paid";
    if (r && r.bills > 0) found = "billed";
  }
  if (o.tax === "irc") {
    const from = addDays(o.due, -30), to = addDays(o.due, 20);
    const r = await queryOne<{ bank: number; bills: number }>(
      `WITH bills AS (
         SELECT p.id FROM purchase_invoices p
         WHERE p.date BETWEEN $2 AND $3
           AND (p.invoice_number ~* '(IRC|PPC)' OR EXISTS (SELECT 1 FROM purchase_invoice_lines l WHERE l.purchase_invoice_id = p.id AND l.account_no = $1::int))
       )
       SELECT
         (SELECT COUNT(*)::int FROM bank_transactions b WHERE b.out_amount > 0 AND b.payment_date BETWEEN $2 AND $3
            AND (b.account_no = $1::int OR b.description ~* '(IRC|PPC)' OR b.purchase_invoice_id IN (SELECT id FROM bills))) AS bank,
         (SELECT COUNT(*)::int FROM bills) AS bills`,
      [accounts.incomeTax, from, to]
    );
    if (r && r.bank > 0) return "paid";
    if (r && r.bills > 0) found = "billed";
  }
  return found;
}

export const getTaxReminders = cache(async (): Promise<TaxReminders> => {
  const [settings, custom, marks, since, settlement, incomeTax] = await Promise.all([
    query<TaxSettings>("SELECT tax, enabled, due_day, regime FROM tax_reminder_settings ORDER BY tax"),
    query<CustomTax>("SELECT id, label, month, day FROM tax_reminder_custom ORDER BY month, day, id"),
    query<{ key: string; status: "done" | "na"; note: string | null; marked_by: string | null }>("SELECT key, status, note, marked_by FROM tax_reminder_marks"),
    queryOne<{ d: string }>("SELECT tax_reminders_since::text AS d FROM app_settings WHERE id = 1"),
    accountNoByRole("vat_settlement"),
    accountNoByRole("income_tax"),
  ]);
  const today = todayIso();
  const from = since?.d ?? today;
  // A company with nothing in its books has nothing to pay: the calendar alone must not raise alarms. Social Security and
  // withholding only apply to a company with staff (employees, or earlier "TSU ..." / "DMR ..." bills or bank lines).
  const seen = await queryOne<{ active: boolean; payroll: boolean }>(
    `SELECT
       (EXISTS (SELECT 1 FROM bank_transactions) OR EXISTS (SELECT 1 FROM journal_entries) OR EXISTS (SELECT 1 FROM sales_invoices) OR EXISTS (SELECT 1 FROM purchase_invoices)) AS active,
       (EXISTS (SELECT 1 FROM employees) OR EXISTS (SELECT 1 FROM purchase_invoices WHERE invoice_number ~* '^(TSU|DMR) ')
        OR EXISTS (SELECT 1 FROM bank_transactions WHERE description ~* '(TSU|DMR) [0-9]{2}[./][0-9]{4}')) AS payroll`
  );
  const active = seen?.active ?? false;
  const payroll = seen?.payroll ?? false;
  const effective = settings.map((s) => ((s.tax === "tsu" || s.tax === "dmr") && !payroll ? { ...s, enabled: false } : s));
  // The year of the company's first entry: IRC payments on account and the final payment only start the year after it.
  const first = await queryOne<{ y: number | null }>(
    `SELECT EXTRACT(YEAR FROM MIN(d))::int AS y FROM (
       SELECT MIN(payment_date) AS d FROM bank_transactions UNION ALL SELECT MIN(date) FROM journal_entries
       UNION ALL SELECT MIN(date) FROM sales_invoices UNION ALL SELECT MIN(date) FROM purchase_invoices
       UNION ALL SELECT MIN(date) FROM opening_balances) x`
  );
  const obligations = active ? obligationsBetween(effective, custom, from, addDays(today, LOOK_AHEAD_DAYS), first?.y ?? null) : [];
  const markOf = new Map(marks.map((m) => [m.key, m]));
  const reminders: Reminder[] = await Promise.all(
    obligations.map(async (o): Promise<Reminder> => {
      const mark = markOf.get(o.key);
      const base = { ...o, note: mark?.note ?? null, markedBy: mark?.marked_by ?? null };
      if (mark) return { ...base, state: mark.status, days: daysBetween(o.due, today) };
      const found = await findPayment(o, { settlement, incomeTax });
      if (found === "paid") return { ...base, state: "paid", days: daysBetween(o.due, today) };
      const left = daysBetween(today, o.due);
      const state: ReminderState = left < 0 ? "overdue" : left <= SOON_DAYS ? "soon" : found === "billed" ? "billed" : "upcoming";
      // a bill that is entered but not paid keeps its colour when overdue or soon; the "billed" tag only softens a far-off one
      return { ...base, state, days: left < 0 ? -left : left };
    })
  );
  return {
    quiet: active ? null : "This company has no entries yet, so no tax reminders are raised. They start as soon as there are entries.",
    settings,
    custom,
    since: from,
    today,
    reminders,
    overdue: reminders.filter((r) => r.state === "overdue").length,
    soon: reminders.filter((r) => r.state === "soon").length,
  };
});
