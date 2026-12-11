import Link from "next/link";
import { notFound } from "next/navigation";
import { getAccountLedger } from "@/lib/actions/account-ledger-actions";
import { requireSession } from "@/lib/auth";
import { getTrialBalance } from "@/lib/actions/trial-balance-actions";
import { getEffectiveReportingYear } from "@/lib/reporting-year";
import { reportingYearCutoffDate } from "@/lib/reporting-year-utils";
import { formatDate, formatMoney as fmt } from "@/lib/formatters";

// What is in one account for the reporting year: opens from the Chart of Accounts (click the account).
const isDay = (v: string | undefined): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const dayBefore = (d: string) => new Date(Date.parse(d) - 86400000).toISOString().slice(0, 10);

export default async function AccountActivityPage({
  params,
  searchParams,
}: {
  params: Promise<{ accountNo: string }>;
  searchParams: Promise<{ from?: string; to?: string; all?: string; page?: string }>;
}) {
  const { accountNo } = await params;
  const sp = await searchParams;
  const isAdmin = (await requireSession()).role === "ADMIN"; // users can look into an account; only an administrator edits it
  const no = Number(accountNo);
  if (!Number.isInteger(no)) notFound();
  const year = await getEffectiveReportingYear();

  // The period shown: the reporting year by default; ?all=1 is the whole history; ?from=&to= is any range (either may be left out)
  const fullHistory = sp.all === "1";
  const customFrom = !fullHistory && isDay(sp.from) ? sp.from : null;
  const customTo = !fullHistory && isDay(sp.to) ? sp.to : null;
  const custom = fullHistory || customFrom !== null || customTo !== null;
  const fromDate = fullHistory ? "0001-01-01" : customFrom ?? (customTo ? "0001-01-01" : `${year}-01-01`);
  const cutoff = fullHistory ? null : customTo ?? (customFrom ? null : reportingYearCutoffDate(year));
  const [ledger, tbNow, tbBefore] = await Promise.all([
    getAccountLedger(no, fromDate, cutoff),
    getTrialBalance(cutoff ?? undefined),
    fromDate === "0001-01-01" ? Promise.resolve({ rows: [] as Awaited<ReturnType<typeof getTrialBalance>>["rows"] }) : getTrialBalance(dayBefore(fromDate)),
  ]);
  if (!ledger) notFound();
  const { account, lines, broughtForward } = ledger;

  // Show balances in the account's own direction (assets and costs by debit, the rest by credit), like the chart does
  const sign = account.normal_balance === "debit" ? 1 : -1;
  const isPL = account.statement === "P&L";
  const tbNet = (rows: typeof tbNow.rows) => {
    const r = rows.find((x) => x.account_no === no);
    return r ? r.debit - r.credit : 0;
  };
  const expected = tbNet(tbNow.rows) - (isPL ? tbNet(tbBefore.rows) : 0);
  const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
  const totalCredit = lines.reduce((s, l) => s + l.credit, 0);
  const closing = broughtForward + totalDebit - totalCredit;
  const agrees = Math.abs(closing - expected) < 0.005;

  // Long histories are shown a page at a time (the newest page first); the balance column still runs over every line
  const PAGE_SIZE = 300;
  const pages = Math.max(1, Math.ceil(lines.length / PAGE_SIZE));
  const requested = Number(sp.page);
  const page = Number.isInteger(requested) && requested >= 1 && requested <= pages ? requested : pages;
  const firstShown = (page - 1) * PAGE_SIZE;
  let running = broughtForward;
  for (let i = 0; i < firstShown; i++) running += lines[i].debit - lines[i].credit;
  const shown = lines.slice(firstShown, firstShown + PAGE_SIZE);
  const pageHref = (n: number) => {
    const q = new URLSearchParams();
    if (fullHistory) q.set("all", "1");
    if (customFrom) q.set("from", customFrom);
    if (customTo) q.set("to", customTo);
    q.set("page", String(n));
    return `/chart-of-accounts/${no}/activity?${q.toString()}`;
  };
  const pager =
    pages > 1 ? (
      <div className="flex items-center gap-4 text-sm">
        <span className="text-neutral-600">
          Lines {firstShown + 1}&ndash;{firstShown + shown.length} of {lines.length} (page {page} of {pages})
        </span>
        {page > 1 && (
          <Link href={pageHref(page - 1)} className="text-primary hover:underline">
            &larr; Earlier
          </Link>
        )}
        {page < pages && (
          <Link href={pageHref(page + 1)} className="text-primary hover:underline">
            Later &rarr;
          </Link>
        )}
        {page !== 1 && (
          <Link href={pageHref(1)} className="text-primary hover:underline">
            First page
          </Link>
        )}
        {page !== pages && (
          <Link href={pageHref(pages)} className="text-primary hover:underline">
            Last page
          </Link>
        )}
      </div>
    ) : null;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-primary">
            <span className="font-mono">{account.account_no}</span> &middot; {account.name}
          </h1>
          <p className="text-sm text-neutral-600">
            {account.group_name} &rsaquo; {account.subgroup_name} &middot;{" "}
            {fullHistory
              ? "full history"
              : custom
                ? `${customFrom ? formatDate(customFrom) : "the beginning"} to ${customTo ? formatDate(customTo) : "today"}`
                : `${year}, up to ${cutoff ? formatDate(cutoff) : "today"}`}
            {isPL && !custom ? " (income and cost accounts start from zero each year)" : ""}
          </p>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <Link href="/chart-of-accounts" className="text-primary hover:underline">
            &larr; Chart of Accounts
          </Link>
          {isAdmin && (
            <Link href={`/chart-of-accounts/${no}`} className="text-primary hover:underline">
              Edit account
            </Link>
          )}
        </div>
      </div>

      <form method="get" className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface px-4 py-3 text-sm">
        <label className="flex flex-col gap-1 text-xs text-neutral-600">
          From
          <input type="date" name="from" defaultValue={customFrom ?? (custom ? "" : fromDate)} className="rounded-md border border-line px-2 py-1 text-sm" />
        </label>
        <label className="flex flex-col gap-1 text-xs text-neutral-600">
          To
          <input type="date" name="to" defaultValue={customTo ?? ""} className="rounded-md border border-line px-2 py-1 text-sm" />
        </label>
        <button type="submit" className="rounded-md bg-primary px-3 py-1.5 text-sm font-semibold text-white hover:bg-primary-dark">
          Show
        </button>
        <span className="flex items-center gap-3 pb-1 text-sm">
          <Link href={`/chart-of-accounts/${no}/activity?all=1`} className={`hover:underline ${fullHistory ? "font-semibold text-neutral-700" : "text-primary"}`}>
            Full history
          </Link>
          <Link href={`/chart-of-accounts/${no}/activity`} className={`hover:underline ${!custom ? "font-semibold text-neutral-700" : "text-primary"}`}>
            Reporting year ({year})
          </Link>
        </span>
      </form>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
        <span>
          Balance <strong className="font-mono">{fmt(sign * closing)}</strong>
        </span>
        <span className="text-neutral-500">
          {lines.length} {lines.length === 1 ? "line" : "lines"}
        </span>
        <span className={`rounded-full px-3 py-0.5 text-xs font-semibold ${agrees ? "bg-debit/10 text-debit" : "bg-credit/10 text-credit"}`}>
          {agrees ? "Agrees with the trial balance" : `Differs from the trial balance by ${fmt(sign * (closing - expected))}`}
        </span>
      </div>

      {pager}
      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line bg-background text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
              <th className="px-4 py-2">Date</th>
              <th className="px-4 py-2">What</th>
              <th className="px-4 py-2">Name</th>
              <th className="px-4 py-2">Reference</th>
              <th className="px-4 py-2">Description</th>
              <th className="px-4 py-2 text-right">Debit</th>
              <th className="px-4 py-2 text-right">Credit</th>
              <th className="px-4 py-2 text-right">Balance</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {!isPL && Math.abs(broughtForward) >= 0.005 && page === 1 && (
              <tr className="bg-background/60">
                <td className="px-4 py-1.5 text-neutral-500">{formatDate(fromDate)}</td>
                <td className="px-4 py-1.5 font-medium" colSpan={4}>
                  Brought forward
                </td>
                <td />
                <td />
                <td className="px-4 py-1.5 text-right font-mono">{fmt(sign * broughtForward)}</td>
              </tr>
            )}
            {shown.map((l, i) => {
              running += l.debit - l.credit;
              const cell = "px-4 py-1.5";
              return (
                <tr key={i} className="hover:bg-background">
                  <td className={`${cell} whitespace-nowrap`}>{formatDate(l.date)}</td>
                  <td className={`${cell} whitespace-nowrap text-neutral-600`}>
                    {l.href ? (
                      <Link href={l.href} className="text-primary hover:underline">
                        {l.kind}
                      </Link>
                    ) : (
                      l.kind
                    )}
                  </td>
                  <td className={cell}>{l.party}</td>
                  <td className={`${cell} whitespace-nowrap`}>{l.ref}</td>
                  <td className={`${cell} text-neutral-600`}>{l.description}</td>
                  <td className={`${cell} text-right font-mono`}>{l.debit ? fmt(l.debit) : ""}</td>
                  <td className={`${cell} text-right font-mono`}>{l.credit ? fmt(l.credit) : ""}</td>
                  <td className={`${cell} text-right font-mono text-neutral-700`}>{fmt(sign * running)}</td>
                </tr>
              );
            })}
            {lines.length === 0 && Math.abs(broughtForward) < 0.005 && (
              <tr>
                <td colSpan={8} className="px-4 py-6 text-center text-neutral-500">
                  Nothing is booked to this account in this period.
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr className="border-t border-line bg-background font-semibold">
              <td className="px-4 py-2" colSpan={5}>
                Total
              </td>
              <td className="px-4 py-2 text-right font-mono">{fmt(totalDebit)}</td>
              <td className="px-4 py-2 text-right font-mono">{fmt(totalCredit)}</td>
              <td className="px-4 py-2 text-right font-mono">{fmt(sign * closing)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {pager}
    </div>
  );
}
