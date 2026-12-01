"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import AccountSelect from "@/components/AccountSelect";
import { addJournalBalancingLine, type FixLine } from "@/lib/actions/balance-guard-actions";
import type { AccountOption } from "@/lib/actions/reference-actions";
import { formatMoney as fmt } from "@/lib/formatters";

/** The one-click fix for an unbalanced journal entry: choose the account for the missing line and add it. */
export default function BalancingLineForm({ fix, accounts }: { fix: FixLine; accounts: AccountOption[] }) {
  const router = useRouter();
  const [account, setAccount] = useState<number | "">(fix.suggestions[0]?.account_no ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const what = fix.side === "credit" ? "credit" : "debit";

  const add = () => {
    if (account === "") return setError("Choose the account for the missing line first.");
    if (!window.confirm(`Add a ${what} of ${fmt(fix.amount)} to account ${account}? It is added to this entry, which then balances. You can edit or delete the line afterwards.`)) return;
    setError(null);
    start(async () => {
      const r = await addJournalBalancingLine({ entryId: fix.entryId, date: fix.date, account_no: Number(account), side: fix.side, amount: fix.amount });
      if (r.error) setError(r.error);
      else router.refresh();
    });
  };

  return (
    <div className="flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="whitespace-nowrap text-neutral-700">
          Add a missing <strong>{what}</strong> of <strong>{fmt(fix.amount)}</strong> to:
        </span>
        <div className="w-72">
          <AccountSelect accounts={accounts} value={account} onChange={setAccount} placeholder="Type to find an account" />
        </div>
        <button
          type="button"
          disabled={pending || account === ""}
          onClick={add}
          className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-dark disabled:opacity-60"
        >
          {pending ? "Adding…" : "Add the line"}
        </button>
      </div>
      {fix.suggestions.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-600">
          <span>Likely accounts:</span>
          {fix.suggestions.map((s) => (
            <button
              key={s.account_no}
              type="button"
              title={s.reason}
              onClick={() => setAccount(s.account_no)}
              className={`rounded border px-2 py-0.5 hover:bg-background ${account === s.account_no ? "border-primary text-primary" : "border-line"}`}
            >
              {s.account_no} {s.name}
            </button>
          ))}
        </div>
      )}
      {error && <p className="text-xs text-red-700">{error}</p>}
    </div>
  );
}
