// Monthly VAT returns: the pure parts (periods, labels, the average-rate estimate). No database here.
// The server actions that read and post are in lib/actions/vat-return-actions.ts.

export const r2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;

/** A month as "YYYY-MM". */
export type Ym = string;

export type PendingItem = {
  /** "bank:123" or "bill:45": what the page and the actions pass around. */
  key: string;
  kind: "bank" | "bill";
  ref: number;
  date: string;
  /** Positive = paid to / owed to the tax office; negative = received from it. */
  amount: number;
  text: string;
};

export const ymOf = (date: string): Ym => date.slice(0, 7);
export const firstDay = (ym: Ym) => `${ym}-01`;
export function lastDay(ym: Ym): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
}
export function addMonths(ym: Ym, n: number): Ym {
  const t = Number(ym.slice(0, 4)) * 12 + (Number(ym.slice(5, 7)) - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}
/** The month after a calendar day "YYYY-MM-DD". */
export const monthAfter = (date: string): Ym => addMonths(ymOf(date), 1);
export const isYm = (s: unknown): s is Ym => typeof s === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

/** "01.2025" or "12.2023..01.2024". */
export function periodLabel(from: string, to: string): string {
  const f = `${from.slice(5, 7)}.${from.slice(0, 4)}`;
  const t = `${to.slice(5, 7)}.${to.slice(0, 4)}`;
  return f === t ? f : `${f}..${t}`;
}

/**
 * The period a payment is most likely for. A text like "IVA 11.2024" names it. Otherwise: the VAT of a month is
 * paid two months later (monthly filers) or the quarter that ended two months before (quarterly filers).
 * Never earlier than the month after the last return already posted.
 */
export function defaultPeriod(item: Pick<PendingItem, "date" | "text">, filing: "monthly" | "quarterly", earliest: Ym | null): { from: Ym; to: Ym } {
  const named = item.text.match(/\bIVA\s+(0[1-9]|1[0-2])\.(\d{4})\b/i);
  let to: Ym;
  let from: Ym;
  if (named) {
    to = `${named[2]}-${named[1]}`;
    from = to;
  } else {
    const due = addMonths(ymOf(item.date), -2);
    if (filing === "quarterly") {
      const m = Number(due.slice(5, 7));
      const qStart = Math.floor((m - 1) / 3) * 3 + 1;
      from = `${due.slice(0, 4)}-${String(qStart).padStart(2, "0")}`;
      to = addMonths(from, 2);
    } else {
      from = due;
      to = due;
    }
  }
  if (earliest && from < earliest) from = earliest;
  if (to < from) to = from;
  return { from, to };
}

export type AverageRate = {
  /** Share of the input VAT that the returns did not deduct, over every posted return (0.067 = 6.7%). */
  rate: number;
  returns: number;
  inputVat: number;
  notDeducted: number;
};

export function averageRate(rows: { input_vat: number; not_deducted: number }[]): AverageRate {
  const inputVat = rows.reduce((s, r) => s + r.input_vat, 0);
  const notDeducted = rows.reduce((s, r) => s + r.not_deducted, 0);
  return { rate: inputVat > 0 ? notDeducted / inputVat : 0, returns: rows.length, inputVat: r2(inputVat), notDeducted: r2(notDeducted) };
}

/** How far a return's real figure is from the average-rate estimate before it is flagged for a closer look. */
export function isUnusual(actual: number, estimate: number, inputVat: number): boolean {
  return Math.abs(actual - estimate) > Math.max(500, 0.5 * Math.abs(inputVat));
}
