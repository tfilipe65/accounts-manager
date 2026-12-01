import Link from "next/link";
import { getImbalanceHeadline } from "@/lib/actions/balance-guard-actions";
import { formatMoney as fmt } from "@/lib/formatters";

/**
 * The warning that follows you from page to page while the books are out of balance, so a bad entry is noticed the moment
 * it is saved. It names the biggest culprit and links to Balance Guard, which finds and fixes it. Silent when all is well.
 */
export default async function BalanceGuardBanner() {
  const x = await getImbalanceHeadline();
  if (!x) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 border-credit bg-credit/10 px-4 py-3 print:hidden">
      <div className="text-sm text-credit">
        <p className="font-semibold">
          ⚠ The books are out of balance by {fmt(Math.abs(x.total))} ({x.total > 0 ? "debits exceed credits" : "credits exceed debits"}).
        </p>
        {x.headline && <p className="mt-0.5">Biggest culprit: {x.headline}.</p>}
      </div>
      <Link href="/balance-guard" className="whitespace-nowrap rounded-md bg-credit px-4 py-2 text-sm font-semibold text-white hover:opacity-90">
        Find and fix it
      </Link>
    </div>
  );
}
