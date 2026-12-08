import Link from "next/link";
import { notFound } from "next/navigation";
import { getAccountLedger } from "@/lib/actions/account-ledger-actions";
import { getTrialBalance } from "@/lib/actions/trial-balance-actions";
import { getEffectiveReportingYear } from "@/lib/reporting-year";
import { reportingYearCutoffDate } from "@/lib/reporting-year-utils";
import { formatDate, formatMoney as fmt } from "@/lib/formatters";

// What is in one account for the reporting year: opens from the Chart of Accounts (click the account).
export default async function AccountActivityPage({ params }: { params: Promise<{ accountNo: string }> }) {
  const { accountNo } = await params;
  const no = Number(accountNo);
  if (!Number.isInteger(no)) notFound();
  const year = await getEffectiveReportingYear();
  const cutoff = reportingYearCutoffDate(year);
  const fromDate = `${year}-01-01`;
  const [ledger, tbNow, tbBefore] = await Promise.all([
    getAccountLedger(no, fromDate, cutoff),
    getTrialBalance(cutoff ?? undefined),
    getTrialBalance(`${year - 1}-12-31`),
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

  let running = broughtForward;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-primary">
            <span className="font-mono">{account.account_no}</span> &middot; {account.name}
          </h1>
          <p className="text-sm text-neutral-600">
            {account.group_name} &rsaquo; {account.subgroup_name} &middot; {cutoff ? `${year}, up to ${formatDate(cutoff)}` : `${year}, up to today`}
            {isPL ? " (income and cost accounts start from zero each year)" : ""}
          </p>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <Link href="/chart-of-accounts" className="text-primary hover:underline">
            &larr; Chart of Accounts
          </Link>
          <Link href={`/chart-of-accounts/${no}`} className="text-primary hover:underline">
            Edit account
          </Link>
        </div>
      </div>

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
            {!isPL && Math.abs(broughtForward) >= 0.005 && (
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
            {lines.map((l, i) => {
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
                  Nothing is booked to this account in {year}.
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
    </div>
  );
}
