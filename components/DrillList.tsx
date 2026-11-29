"use client";

// The transactions behind one number of the Income Statement. Each can be opened in its own edit page, and the
// account it is booked to can be changed right here (the usual monthly clean-up: a fuel bill booked as vehicle repairs).

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import AccountSelect from "@/components/AccountSelect";
import type { AccountOption } from "@/lib/actions/reference-actions";
import { reclassifyEntry, type DrillItem, type DrillSection } from "@/lib/actions/statement-drill-actions";
import { formatDate, formatMoney as fmt } from "@/lib/formatters";

const SOURCE_LABEL: Record<DrillItem["source"], string> = { journal: "Journal", bank: "Bank", sales: "Sales invoice", purchase: "Purchase invoice" };

export default function DrillList({ sections, accounts }: { sections: DrillSection[]; accounts: AccountOption[] }) {
  const router = useRouter();
  const [editing, setEditing] = useState<string | null>(null);
  const [account, setAccount] = useState<number | "">("");
  const [error, setError] = useState<string | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const keyOf = (i: DrillItem) => `${i.source}-${i.id}`;

  function save(item: DrillItem) {
    if (account === "") return setError("Choose the account.");
    if (Number(account) === item.account_no) {
      setEditing(null);
      return;
    }
    setError(null);
    startTransition(async () => {
      const res = await reclassifyEntry({ source: item.source, id: item.id, accountNo: Number(account) });
      if (res.error) return setError(res.error);
      const a = accounts.find((x) => x.account_no === Number(account));
      setMoved(`Moved ${item.description || SOURCE_LABEL[item.source]} (${fmt(item.amount)}) from ${item.account_no} ${item.account_name} to ${account} ${a?.name ?? ""}. If the new account belongs on another line, it is no longer listed here.`);
      setEditing(null);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-6">
      {moved && (
        <p className="rounded-md border border-debit/40 bg-debit/10 px-3 py-2 text-sm text-debit">
          ✓ {moved}{" "}
          <button type="button" onClick={() => setMoved(null)} className="underline">
            Dismiss
          </button>
        </p>
      )}
      {sections.map((s) => (
        <section key={s.label || "all"} className="flex flex-col gap-2">
          {s.label && (
            <h2 className="flex items-baseline justify-between text-lg font-semibold text-primary">
              <span>{s.label}</span>
              <span className="text-base">{fmt(s.total)}</span>
            </h2>
          )}
          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full text-sm" data-filter-table>
              <thead>
                <tr className="border-b border-line bg-background text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2">Where</th>
                  <th className="px-3 py-2">What</th>
                  <th className="px-3 py-2">Account</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {s.items.map((i) => {
                  const k = keyOf(i);
                  const open = editing === k;
                  return (
                    <tr key={k} className="align-top hover:bg-background">
                      <td className="whitespace-nowrap px-3 py-2">{formatDate(i.date)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-neutral-600">{SOURCE_LABEL[i.source]}</td>
                      <td className="px-3 py-2">
                        {i.description}
                        {i.party && <span className="text-neutral-500"> · {i.party}</span>}
                      </td>
                      <td className="min-w-[18rem] px-3 py-2">
                        {open ? (
                          <div className="flex flex-col gap-1">
                            <AccountSelect accounts={accounts} value={account} onChange={setAccount} placeholder="Type to find an account" />
                            <div className="flex items-center gap-2">
                              <button type="button" disabled={pending} onClick={() => save(i)} className="rounded bg-primary px-2 py-0.5 text-xs font-semibold text-white hover:bg-primary-dark disabled:opacity-60">
                                {pending ? "Saving…" : "Save"}
                              </button>
                              <button type="button" onClick={() => { setEditing(null); setError(null); }} className="text-xs text-neutral-500 hover:text-neutral-800">
                                Cancel
                              </button>
                              {error && <span className="text-xs text-red-700">{error}</span>}
                            </div>
                          </div>
                        ) : (
                          <span>
                            {i.account_no} {i.account_name}
                          </span>
                        )}
                      </td>
                      <td className={`whitespace-nowrap px-3 py-2 text-right ${i.amount < 0 ? "text-credit" : ""}`}>{fmt(i.amount)}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right">
                        <div className="flex items-center justify-end gap-3">
                          {!open && !i.locked && (
                            <button
                              type="button"
                              onClick={() => {
                                setEditing(k);
                                setAccount(i.account_no);
                                setError(null);
                              }}
                              className="rounded border border-line px-2 py-0.5 text-xs text-primary hover:bg-background"
                              title="Book this entry to another account"
                            >
                              Change account
                            </button>
                          )}
                          {i.locked && <span className="text-xs italic text-neutral-400">payroll</span>}
                          {i.openHref && (
                            <Link href={i.openHref} className="text-xs text-primary hover:underline">
                              Edit
                            </Link>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {s.items.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-4 text-center text-neutral-500">
                      Nothing booked here for this period.
                    </td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-primary font-semibold">
                  <td className="px-3 py-2" colSpan={4}>
                    {s.label || "Total"} &middot; {s.items.length} {s.items.length === 1 ? "entry" : "entries"}
                  </td>
                  <td className="px-3 py-2 text-right">{fmt(s.total)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}
