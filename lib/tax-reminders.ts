// Tax payment deadlines, worked out from the calendar. Nothing here touches the database (lib/actions/tax-reminder-actions.ts
// does that), so the rules can be read and tested on their own.
//
// The rules are the usual Portuguese ones. They are defaults: the company can switch a tax off, change its day of the month,
// or mark any single reminder as done / not applicable, and the accountant has the last word on the exact dates.
//   IVA   paid by the 25th of the 2nd month after the period (monthly regime: the month; quarterly regime: the quarter)
//   DMR   IRS withheld from pay, paid by the 20th of the month after
//   TSU   Social Security, paid by the 20th of the month after
//   IRC   payments on account: 31 July, 30 September, 15 December; the final payment (Modelo 22): 31 May

export type TaxKind = "iva" | "dmr" | "tsu" | "irc" | "custom";

export type TaxSettings = { tax: Exclude<TaxKind, "custom">; enabled: boolean; due_day: number | null; regime: "monthly" | "quarterly" | null };
export type CustomTax = { id: number; label: string; month: number; day: number };

export type Obligation = {
  /** Stable id of this deadline, e.g. "tsu:2026-11": what a "done" mark is stored against. */
  key: string;
  tax: TaxKind;
  /** What it is, e.g. "Social Security (TSU) 11.2026". */
  label: string;
  /** The day it must be paid by, YYYY-MM-DD. */
  due: string;
  /** How the payment is named in the books ("TSU 11.2026"), to find it again; null when it is found another way. */
  token: string | null;
  /** The period the payment is for (first and last day), or null for a date-only tax. */
  periodFrom: string | null;
  periodTo: string | null;
};

const p2 = (n: number) => String(n).padStart(2, "0");
export const isoDay = (y: number, m: number, d: number) => `${y}-${p2(m)}-${p2(d)}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** A day of the month that may not exist (the 31st of June): the last day of that month instead. */
const clampDay = (y: number, m: number, d: number) => isoDay(y, m, Math.min(d, daysIn(y, m)));
/** The year and month `n` months after (y, m); n may be negative. */
const addMonths = (y: number, m: number, n: number) => {
  const t = y * 12 + (m - 1) + n;
  return { y: Math.floor(t / 12), m: (t % 12) + 1 };
};

/** How many months run from `first` to the month of `to`, with room to spare. */
const monthsSpan = (first: { y: number; m: number }, to: string) => Number(to.slice(0, 4)) * 12 + Number(to.slice(5, 7)) - (first.y * 12 + first.m) + 4;

export const todayIso = () => {
  const d = new Date();
  return isoDay(d.getFullYear(), d.getMonth() + 1, d.getDate());
};
export const daysBetween = (fromIso: string, toIso: string) => Math.round((Date.parse(toIso) - Date.parse(fromIso)) / 86400000);

/**
 * Every deadline that falls from `from` to `to` (YYYY-MM-DD, both included), for the taxes that are switched on,
 * oldest first.
 */
export function obligationsBetween(settings: TaxSettings[], custom: CustomTax[], from: string, to: string, firstEntryYear: number | null = null): Obligation[] {
  const out: Obligation[] = [];
  const keep = (o: Obligation) => {
    if (o.due >= from && o.due <= to) out.push(o);
  };
  const on = (tax: TaxSettings["tax"]) => settings.find((s) => s.tax === tax && s.enabled);
  const fromY = Number(from.slice(0, 4)), toY = Number(to.slice(0, 4));

  // monthly taxes: the period is the month, the deadline falls `lag` months later. Start 4 months early, so no period is missed.
  const monthly = (tax: "dmr" | "tsu", word: string, name: string, lag: number, defaultDay: number) => {
    const s = on(tax);
    if (!s) return;
    const first = addMonths(fromY, Number(from.slice(5, 7)), -(lag + 1));
    for (let i = 0; i < monthsSpan(first, to); i++) {
      const { y, m } = addMonths(first.y, first.m, i);
      const due = addMonths(y, m, lag);
      keep({
        key: `${tax}:${y}-${p2(m)}`,
        tax,
        label: `${name} ${p2(m)}.${y}`,
        due: clampDay(due.y, due.m, s.due_day ?? defaultDay),
        token: `${word} ${p2(m)}.${y}`,
        periodFrom: isoDay(y, m, 1),
        periodTo: isoDay(y, m, daysIn(y, m)),
      });
    }
  };
  monthly("dmr", "DMR", "IRS withheld (DMR)", 1, 20);
  monthly("tsu", "TSU", "Social Security (TSU)", 1, 20);

  // IVA: monthly regime = every month, quarterly regime = every 3rd month
  const iva = on("iva");
  if (iva) {
    const quarterly = iva.regime === "quarterly";
    const first = addMonths(fromY, Number(from.slice(5, 7)), -4);
    for (let i = 0; i < monthsSpan(first, to); i++) {
      const { y, m } = addMonths(first.y, first.m, i);
      if (quarterly && m % 3 !== 0) continue;
      const due = addMonths(y, m, 2);
      keep({
        key: `iva:${y}-${p2(m)}`,
        tax: "iva",
        label: quarterly ? `IVA quarter ending ${p2(m)}.${y}` : `IVA ${p2(m)}.${y}`,
        due: clampDay(due.y, due.m, iva.due_day ?? 25),
        token: quarterly ? `IVA ${p2(m)}T.${y}` : `IVA ${p2(m)}.${y}`,
        periodFrom: quarterly ? isoDay(addMonths(y, m, -2).y, addMonths(y, m, -2).m, 1) : isoDay(y, m, 1),
        periodTo: isoDay(y, m, daysIn(y, m)),
      });
    }
  }

  // IRC: three payments on account and the final payment, every year. Both look back at a tax year with activity: the payments
  // on account are worked out from the previous year's tax and the final payment settles the previous year, so a company
  // whose first entries are in year F has nothing of this kind to pay before year F+1.
  if (on("irc")) {
    for (let y = Math.max(fromY - 1, firstEntryYear == null ? -Infinity : firstEntryYear + 1); y <= toY + 1; y++) {
      keep({ key: `irc:${y}:final`, tax: "irc", label: `IRC ${y - 1} final payment (Modelo 22)`, due: isoDay(y, 5, 31), token: null, periodFrom: null, periodTo: null });
      keep({ key: `irc:${y}:ppc1`, tax: "irc", label: `IRC ${y} payment on account, 1st (July)`, due: isoDay(y, 7, 31), token: null, periodFrom: null, periodTo: null });
      keep({ key: `irc:${y}:ppc2`, tax: "irc", label: `IRC ${y} payment on account, 2nd (September)`, due: isoDay(y, 9, 30), token: null, periodFrom: null, periodTo: null });
      keep({ key: `irc:${y}:ppc3`, tax: "irc", label: `IRC ${y} payment on account, 3rd (December)`, due: isoDay(y, 12, 15), token: null, periodFrom: null, periodTo: null });
    }
  }

  // yearly taxes someone typed in
  for (const c of custom) {
    for (let y = fromY; y <= toY; y++) {
      keep({ key: `custom:${c.id}:${y}`, tax: "custom", label: `${c.label} ${y}`, due: clampDay(y, c.month, c.day), token: null, periodFrom: null, periodTo: null });
    }
  }

  return out.sort((a, b) => (a.due === b.due ? a.label.localeCompare(b.label) : a.due.localeCompare(b.due)));
}

export type ReminderState = "overdue" | "soon" | "upcoming" | "paid" | "billed" | "done" | "na";

/** The days within which a deadline counts as "soon" (amber), and how far ahead the reminders look. */
export const SOON_DAYS = 7;
export const LOOK_AHEAD_DAYS = 45;
