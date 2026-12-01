"use server";

// Balance Guard: notices when the books are out of balance, finds WHICH entries did it and WHEN it started, and
// suggests (and where it is safe, applies) the fix.
//
// The trial balance is assembled from the registers (see trial-balance-actions.ts): every entry posts an implied
// double entry, and almost all of them balance by construction. Debits can only differ from credits through:
//   1. journal lines whose debits and credits do not match (one line saved on its own, an old import, ...)
//   2. opening balances whose debits and credits do not match
//   3. a bank entry linked to nothing (it moves the bank but has no other side)
//   4. a reserved account missing in Settings (Clients, Suppliers, VAT charged / recoverable): invoices and payments are
//      then only half posted
// Each of those is summed here, entry by entry and month by month, with exactly the formulas the trial balance uses,
// so the total found equals the trial balance's own difference. Anything left over is reported as "not explained".

import { query, queryOne } from "@/lib/db";
import { requireSession, requireAdmin } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { assertYearOpen } from "@/lib/year-close";
import { revalidatePath } from "next/cache";
import { getTrialBalance } from "@/lib/actions/trial-balance-actions";
import { suggestOpposite, type Suggestion } from "@/lib/actions/suggestion-actions";

export type Part = "opening" | "journal" | "unlinked" | "settings";
const PART_LABEL: Record<Part, string> = {
  opening: "Opening balances",
  journal: "Journal entries",
  unlinked: "Bank entries linked to nothing",
  settings: "A reserved account missing in Settings",
};

export type MonthRow = { month: string; change: number; running: number };

export type Imbalance = {
  /** Debits minus credits across the whole ledger: 0 when the books balance. */
  total: number;
  parts: Record<Part, number>;
  months: MonthRow[];
  /** The first month in which the books went out of balance (and stayed or later returned). */
  startedIn: string | null;
};

const EPS = 0.005;
const zero = (): Record<Part, number> => ({ opening: 0, journal: 0, unlinked: 0, settings: 0 });

type Flags = { ar: boolean; ap: boolean; stp: boolean; ptp: boolean };

async function flags(): Promise<Flags> {
  const s = await queryOne<{ ar: number | null; ap: number | null; stp: number | null; ptp: number | null }>(
    `SELECT account_no_ar AS ar, account_no_ap AS ap, account_no_sales_tax_payable AS stp, account_no_purchase_tax_payable AS ptp
     FROM app_settings WHERE id = 1`
  );
  return { ar: s?.ar != null, ap: s?.ap != null, stp: s?.stp != null, ptp: s?.ptp != null };
}

/** The imbalance of the whole ledger, by cause and by month (every entry, every year). */
export async function getBookImbalance(): Promise<Imbalance> {
  await requireSession();
  const f = await flags();
  const openingDate = (await queryOne<{ d: string | null }>("SELECT MAX(date)::text AS d FROM opening_balances"))?.d ?? null;
  const rows = await query<{ m: string; kind: Part; amount: string }>(
    `SELECT m::text AS m, kind, SUM(a) AS amount FROM (
       SELECT date_trunc('month', date)::date AS m, 'opening' AS kind, (debit - credit) AS a FROM opening_balances
       UNION ALL
       SELECT date_trunc('month', date)::date, 'journal', (debit - credit) FROM journal_entries
       UNION ALL
       SELECT date_trunc('month', payment_date)::date, 'unlinked', (in_amount + in_vat - out_amount - out_vat)
         FROM bank_transactions WHERE sales_invoice_id IS NULL AND purchase_invoice_id IS NULL AND account_no IS NULL
       -- 4. what does not cancel when a reserved account is missing (all of this is zero when they are all set)
       UNION ALL
       SELECT date_trunc('month', si.date)::date, 'settings',
              -(l.quantity * l.price_ex_vat * (1 - l.discount_perc))
              + $1::int * (l.quantity * l.price_ex_vat * (1 - l.discount_perc) * (1 + l.vat_perc))
              - $3::int * (l.quantity * l.price_ex_vat * (1 - l.discount_perc) * l.vat_perc)
         FROM sales_invoice_lines l JOIN sales_invoices si ON si.id = l.sales_invoice_id
         WHERE si.doc_type <> 'Proforma' AND ($5::date IS NULL OR si.date >= $5::date)
       UNION ALL
       SELECT date_trunc('month', pi.date)::date, 'settings',
              (l.amount_inc_vat / (1 + l.vat_perc))
              + $4::int * (l.amount_inc_vat - l.amount_inc_vat / (1 + l.vat_perc))
              - $2::int * l.amount_inc_vat
         FROM purchase_invoice_lines l JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id
         WHERE ($5::date IS NULL OR pi.date >= $5::date)
       UNION ALL
       SELECT date_trunc('month', payment_date)::date, 'settings', (in_amount + in_vat - out_amount - out_vat) * (1 - $1::int)
         FROM bank_transactions WHERE sales_invoice_id IS NOT NULL
       UNION ALL
       SELECT date_trunc('month', payment_date)::date, 'settings', -(out_amount + out_vat - in_amount - in_vat) * (1 - $2::int)
         FROM bank_transactions WHERE purchase_invoice_id IS NOT NULL
       UNION ALL
       SELECT date_trunc('month', payment_date)::date, 'settings', in_vat * (1 - $3::int) - out_vat * (1 - $4::int)
         FROM bank_transactions WHERE account_no IS NOT NULL
     ) x GROUP BY m, kind ORDER BY m`,
    [f.ar ? 1 : 0, f.ap ? 1 : 0, f.stp ? 1 : 0, f.ptp ? 1 : 0, openingDate]
  );

  const parts = zero();
  const byMonth = new Map<string, number>();
  for (const r of rows) {
    const a = Number(r.amount);
    parts[r.kind] += a;
    byMonth.set(r.m, (byMonth.get(r.m) ?? 0) + a);
  }
  let running = 0;
  const months: MonthRow[] = [];
  let startedIn: string | null = null;
  for (const m of [...byMonth.keys()].sort()) {
    const change = byMonth.get(m) ?? 0;
    running += change;
    if (Math.abs(change) >= EPS) months.push({ month: m.slice(0, 7), change, running });
    if (startedIn == null && Math.abs(running) >= EPS) startedIn = m.slice(0, 7);
  }
  const total = parts.opening + parts.journal + parts.unlinked + parts.settings;
  return { total: Math.abs(total) < EPS ? 0 : total, parts, months, startedIn };
}

// ---------------------------------------------------------------------------------------------------------------------

export type FixLine = {
  type: "journal-line";
  entryId: string | null;
  date: string;
  side: "debit" | "credit";
  amount: number;
  suggestions: Suggestion[];
};
export type Culprit = {
  key: string;
  kind: "journal" | "opening" | "unlinked";
  date: string;
  label: string;
  detail: string;
  debit: number;
  credit: number;
  /** What this entry adds to the imbalance (debit - credit; for a bank entry: what it moves the bank by). */
  diff: number;
  editHref: string | null;
  /** Why it cannot be edited here, when it cannot (payroll). */
  locked?: string;
  fix?: FixLine;
  /** For a bank entry linked to nothing: the accounts it most likely belongs to. */
  linkSuggestions?: Suggestion[];
};
export type MissingSetting = {
  field: "ar" | "ap" | "sales_tax" | "purchase_tax";
  label: string;
  /** The account that has the right role in the chart, offered as the fix. */
  candidate: { account_no: number; name: string } | null;
};
export type Cause = {
  part: Part;
  title: string;
  amount: number;
  explanation: string;
  culprits: Culprit[];
  missing?: MissingSetting[];
};
export type BalanceGuardReport = {
  balanced: boolean;
  total: number;
  /** The trial balance's own difference, as a cross-check. */
  trialBalanceDiff: number;
  /** Whether what was found accounts for the trial balance's difference. */
  explained: boolean;
  unexplained: number;
  parts: Record<Part, number>;
  months: MonthRow[];
  startedIn: string | null;
  /** One sentence naming the biggest culprit (also shown in the warning on every page). */
  headline: string | null;
  causes: Cause[];
};

/** One plain sentence about the biggest culprit. */
function headlineOf(x: Culprit): string {
  if (x.kind === "opening") return `${x.label} are out by ${money(x.diff)}`;
  return `${x.kind === "journal" ? "Journal entry" : "Bank entry"} "${x.label}" (${day(x.date)}) is out by ${money(x.diff)}`;
}

const money = (n: number) => Math.abs(n).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

async function journalCulprits(): Promise<Culprit[]> {
  const groups = await query<{
    entry_id: string | null; date: string; description: string | null; lines: string; debit: string; credit: string; first_id: number; payroll: boolean;
  }>(
    `SELECT entry_id, MIN(date)::text AS date, MIN(description) AS description, COUNT(*) AS lines, SUM(debit) AS debit, SUM(credit) AS credit,
            MIN(id) AS first_id, BOOL_OR(employee_id IS NOT NULL) AS payroll
     FROM journal_entries
     GROUP BY COALESCE(entry_id, 'no-entry-' || date::text), entry_id, CASE WHEN entry_id IS NULL THEN date END
     HAVING ABS(SUM(debit - credit)) >= ${EPS}
     ORDER BY ABS(SUM(debit - credit)) DESC, MIN(date) LIMIT 60`
  );
  const out: Culprit[] = [];
  for (const g of groups) {
    const debit = Number(g.debit);
    const credit = Number(g.credit);
    const diff = debit - credit;
    const n = Number(g.lines);
    const side: "debit" | "credit" = diff > 0 ? "credit" : "debit";
    // the biggest line on the heavier side: what usually goes on the other side of that account is the best guess
    const heavy = await queryOne<{ account_no: number }>(
      g.entry_id
        ? `SELECT account_no FROM journal_entries WHERE entry_id = $1 ORDER BY ${diff > 0 ? "debit" : "credit"} DESC LIMIT 1`
        : `SELECT account_no FROM journal_entries WHERE entry_id IS NULL AND date = $1::date ORDER BY ${diff > 0 ? "debit" : "credit"} DESC LIMIT 1`,
      [g.entry_id ?? g.date]
    );
    let suggestions: Suggestion[] = [];
    if (heavy && !g.payroll) {
      try {
        suggestions = await suggestOpposite({ kind: "journal", accountNo: heavy.account_no, side: diff > 0 ? "debit" : "credit" });
      } catch {
        suggestions = [];
      }
    }
    out.push({
      key: `j-${g.entry_id ?? "d" + g.date}`,
      kind: "journal",
      date: g.date,
      label: g.description || (n === 1 ? "Journal line" : "Journal entry"),
      detail: g.entry_id ? `${n} line${n === 1 ? "" : "s"}` : `${n} line${n === 1 ? "" : "s"} dated ${day(g.date)} entered one by one`,
      debit,
      credit,
      diff,
      editHref: g.payroll ? null : g.entry_id ? (n === 1 ? `/journal/${g.first_id}` : `/journal/entry/${g.entry_id}`) : `/journal/${g.first_id}`,
      locked: g.payroll ? "A payroll entry: its lines are made by the payroll run. Fix the payroll, or add the missing line in a normal journal entry." : undefined,
      fix: g.payroll ? undefined : { type: "journal-line", entryId: g.entry_id, date: g.date, side, amount: Math.abs(diff), suggestions: suggestions.slice(0, 3) },
    });
  }
  return out;
}

async function openingCulprits(): Promise<Culprit[]> {
  const groups = await query<{ date: string; lines: string; debit: string; credit: string; first_id: number }>(
    `SELECT date::text AS date, COUNT(*) AS lines, SUM(debit) AS debit, SUM(credit) AS credit, MIN(id) AS first_id
     FROM opening_balances GROUP BY date HAVING ABS(SUM(debit - credit)) >= ${EPS} ORDER BY date`
  );
  return groups.map((g) => ({
    key: `o-${g.date}`,
    kind: "opening" as const,
    date: g.date,
    label: `Opening balances of ${day(g.date)}`,
    detail: `${g.lines} line${Number(g.lines) === 1 ? "" : "s"}`,
    debit: Number(g.debit),
    credit: Number(g.credit),
    diff: Number(g.debit) - Number(g.credit),
    editHref: "/opening-balance?all=1",
  }));
}

async function unlinkedCulprits(): Promise<Culprit[]> {
  const rows = await query<{
    id: number; date: string; description: string | null; bank: string; bank_account_no: number; inn: string; out: string; split_id: string | null;
  }>(
    `SELECT bt.id, bt.payment_date::text AS date, bt.description, ba.name AS bank, ba.account_no AS bank_account_no,
            (bt.in_amount + bt.in_vat) AS inn, (bt.out_amount + bt.out_vat) AS out, bt.split_id
     FROM bank_transactions bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id
     WHERE bt.sales_invoice_id IS NULL AND bt.purchase_invoice_id IS NULL AND bt.account_no IS NULL
     ORDER BY ABS(bt.in_amount + bt.in_vat - bt.out_amount - bt.out_vat) DESC, bt.payment_date LIMIT 60`
  );
  const out: Culprit[] = [];
  for (const r of rows) {
    const inn = Number(r.inn);
    const o = Number(r.out);
    let linkSuggestions: Suggestion[] = [];
    try {
      // money in is a debit on the bank, so the other side is a credit somewhere, and the other way round
      linkSuggestions = (await suggestOpposite({ kind: "journal", accountNo: r.bank_account_no, side: inn > 0 ? "debit" : "credit" })).slice(0, 3);
    } catch {
      linkSuggestions = [];
    }
    out.push({
      key: `b-${r.id}`,
      kind: "unlinked",
      date: r.date,
      label: r.description || "Bank entry",
      detail: `${r.bank}: ${inn > 0 ? "money in" : "money out"}, linked to nothing`,
      debit: inn,
      credit: o,
      diff: inn - o,
      editHref: r.split_id ? `/banking/split/${r.split_id}` : `/banking/${r.id}`,
      linkSuggestions,
    });
  }
  return out;
}

const ROLE_FOR: Record<MissingSetting["field"], { role: string; label: string }> = {
  ar: { role: "accounts_receivable", label: "Clients (accounts receivable)" },
  ap: { role: "accounts_payable", label: "Suppliers (accounts payable)" },
  sales_tax: { role: "vat_output", label: "VAT charged (output VAT)" },
  purchase_tax: { role: "vat_input", label: "VAT recoverable (input VAT)" },
};

async function missingSettings(f: Flags): Promise<MissingSetting[]> {
  const wanted: MissingSetting["field"][] = [];
  if (!f.ar) wanted.push("ar");
  if (!f.ap) wanted.push("ap");
  if (!f.stp) wanted.push("sales_tax");
  if (!f.ptp) wanted.push("purchase_tax");
  const out: MissingSetting[] = [];
  for (const field of wanted) {
    const c = await queryOne<{ account_no: number; name: string }>("SELECT account_no, name FROM accounts WHERE role = $1 ORDER BY account_no LIMIT 1", [ROLE_FOR[field].role]);
    out.push({ field, label: ROLE_FOR[field].label, candidate: c ?? null });
  }
  return out;
}

/** The full picture: how far out, which entries, since when, and what to do about each. */
export async function getBalanceGuard(): Promise<BalanceGuardReport> {
  await requireSession();
  const imb = await getBookImbalance();
  const tb = await getTrialBalance();
  const trialBalanceDiff = tb.totalDebit - tb.totalCredit;
  const tbDiff = Math.abs(trialBalanceDiff) < EPS ? 0 : trialBalanceDiff;
  // the trial balance leaves out accounts whose balance rounds to zero: a few hundredths of a cent can differ
  const unexplained = Math.round((tbDiff - imb.total) * 100) / 100;
  const explained = Math.abs(unexplained) < 0.02;
  const balanced = imb.total === 0 && tbDiff === 0;

  const causes: Cause[] = [];
  if (Math.abs(imb.parts.journal) >= EPS) {
    causes.push({
      part: "journal",
      title: PART_LABEL.journal,
      amount: imb.parts.journal,
      explanation: "A journal entry must have as much on the debit side as on the credit side. These entries do not.",
      culprits: await journalCulprits(),
    });
  }
  if (Math.abs(imb.parts.opening) >= EPS) {
    causes.push({
      part: "opening",
      title: PART_LABEL.opening,
      amount: imb.parts.opening,
      explanation: "The opening balances are a balance sheet: what you own must equal what you owe plus the owners' share. Here they do not agree.",
      culprits: await openingCulprits(),
    });
  }
  if (Math.abs(imb.parts.unlinked) >= EPS) {
    causes.push({
      part: "unlinked",
      title: PART_LABEL.unlinked,
      amount: imb.parts.unlinked,
      explanation: "Every bank entry must say what it was for (an invoice or an account). These ones moved the bank but have no other side.",
      culprits: await unlinkedCulprits(),
    });
  }
  const f = await flags();
  if (!(f.ar && f.ap && f.stp && f.ptp)) {
    const missing = await missingSettings(f);
    causes.push({
      part: "settings",
      title: PART_LABEL.settings,
      amount: imb.parts.settings,
      explanation: "Invoices and their payments need these accounts to post both sides. While one is missing in Settings they are only half posted.",
      culprits: [],
      missing,
    });
  }

  // the single biggest finding, named in plain words
  let headline: string | null = null;
  const all = causes.flatMap((c) => c.culprits);
  const top = [...all].sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))[0];
  if (top) {
    headline = headlineOf(top);
  } else if (causes.find((c) => c.part === "settings")) {
    headline = `A reserved account is missing in Settings (${causes.find((c) => c.part === "settings")!.missing!.map((m) => m.label).join(", ")})`;
  }

  return { balanced, total: imb.total, trialBalanceDiff: tbDiff, explained, unexplained, parts: imb.parts, months: imb.months, startedIn: imb.startedIn, headline, causes: balanced ? [] : causes };
}

/** For the warning on every page: nothing when the books balance, else how far out and the biggest culprit. */
export async function getImbalanceHeadline(): Promise<{ total: number; headline: string | null } | null> {
  try {
    const imb = await getBookImbalance();
    if (imb.total === 0) return null;
    const j = (await journalCulprits())[0];
    const o = (await openingCulprits())[0];
    const u = (await unlinkedCulprits())[0];
    const top = [j, o, u].filter((x): x is Culprit => !!x).sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))[0];
    const f = await flags();
    const settingsOff = !(f.ar && f.ap && f.stp && f.ptp);
    const headline = top
      ? headlineOf(top)
      : settingsOff
        ? "A reserved account is missing in Settings"
        : null;
    return { total: imb.total, headline };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Fixes

/** Adds the one journal line that makes an unbalanced journal entry balance. */
export async function addJournalBalancingLine(input: {
  entryId: string | null;
  date: string;
  account_no: number;
  side: "debit" | "credit";
  amount: number;
}): Promise<{ error?: string }> {
  const session = await requireSession();
  if (!(input.amount > 0)) return { error: "Nothing to add." };
  if (!Number.isInteger(input.account_no)) return { error: "Choose the account for the missing line." };
  const acc = await queryOne<{ account_no: number }>("SELECT account_no FROM accounts WHERE account_no = $1", [input.account_no]);
  if (!acc) return { error: "That account does not exist." };
  try {
    await assertYearOpen(input.date, session);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "That year is locked." };
  }
  // the entry must still be out of balance by exactly this much, so a double click or an old page cannot add it twice
  const now = await queryOne<{ diff: string }>(
    input.entryId
      ? "SELECT COALESCE(SUM(debit - credit), 0) AS diff FROM journal_entries WHERE entry_id = $1"
      : "SELECT COALESCE(SUM(debit - credit), 0) AS diff FROM journal_entries WHERE entry_id IS NULL AND date = $1::date",
    [input.entryId ?? input.date]
  );
  const diff = Number(now?.diff ?? 0);
  const needed = diff > 0 ? "credit" : "debit";
  if (Math.abs(Math.abs(diff) - input.amount) > 0.005 || needed !== input.side) {
    return { error: "This entry has changed since the page was opened. Reload the page to see what is missing now." };
  }
  await query(
    `INSERT INTO journal_entries (date, account_no, description, debit, credit, entry_id) VALUES ($1,$2,$3,$4,$5,$6)`,
    [input.date, input.account_no, "Balancing line (added by Balance Guard)", input.side === "debit" ? input.amount : 0, input.side === "credit" ? input.amount : 0, input.entryId]
  );
  await writeAudit(session, "balance-guard.journal-line", `${input.side} ${input.amount.toFixed(2)} on account ${input.account_no}, entry dated ${input.date}`);
  revalidatePath("/", "layout");
  return {};
}

const FIELD_COLUMN: Record<MissingSetting["field"], string> = {
  ar: "account_no_ar",
  ap: "account_no_ap",
  sales_tax: "account_no_sales_tax_payable",
  purchase_tax: "account_no_purchase_tax_payable",
};

/** Sets a missing reserved account in Settings to the account that has that role in the chart (administrator only). */
export async function fixReservedAccount(field: MissingSetting["field"]): Promise<{ error?: string }> {
  const admin = await requireAdmin();
  if (!(field in FIELD_COLUMN)) return { error: "Unknown setting." };
  const c = await queryOne<{ account_no: number; name: string }>("SELECT account_no, name FROM accounts WHERE role = $1 ORDER BY account_no LIMIT 1", [ROLE_FOR[field].role]);
  if (!c) return { error: `The chart has no ${ROLE_FOR[field].label} account. Add one in the Chart of Accounts, then choose it in Settings.` };
  await query(`UPDATE app_settings SET ${FIELD_COLUMN[field]} = $1 WHERE id = 1 AND ${FIELD_COLUMN[field]} IS NULL`, [c.account_no]);
  await writeAudit(admin, "balance-guard.setting", `${FIELD_COLUMN[field]} = ${c.account_no}`);
  revalidatePath("/", "layout");
  return {};
}
