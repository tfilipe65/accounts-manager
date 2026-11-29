"use client";

// The transactions behind one number of the Income Statement. Each has one Edit button that opens the entry's own
// edit page (where the account can be corrected, among everything else).

import Link from "next/link";
import type { DrillSection, DrillItem } from "@/lib/actions/statement-drill-actions";
import { withReturn } from "@/lib/return-to";
import { formatDate, formatMoney as fmt } from "@/lib/formatters";

const SOURCE_LABEL: Record<DrillItem["source"], string> = { journal: "Journal", bank: "Bank", sales: "Sales invoice", purchase: "Purchase invoice" };

export default function DrillList({ sections, returnTo }: { sections: DrillSection[]; returnTo: string }) {
  return (
    <div className="flex flex-col gap-6">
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
                {s.items.map((i) => (
                  <tr key={`${i.source}-${i.id}`} className="align-top hover:bg-background">
                    <td className="whitespace-nowrap px-3 py-2">{formatDate(i.date)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-neutral-600">{SOURCE_LABEL[i.source]}</td>
                    <td className="px-3 py-2">
                      {i.description}
                      {i.party && <span className="text-neutral-500"> · {i.party}</span>}
                    </td>
                    <td className="px-3 py-2">
                      {i.account_no} {i.account_name}
                    </td>
                    <td className={`whitespace-nowrap px-3 py-2 text-right ${i.amount < 0 ? "text-credit" : ""}`}>{fmt(i.amount)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {i.openHref ? (
                        <Link href={withReturn(i.openHref, returnTo)} className="rounded border border-line px-3 py-0.5 text-xs font-medium text-primary hover:bg-background">
                          Edit
                        </Link>
                      ) : (
                        <span className="text-xs italic text-neutral-400" title="A payroll line: its account comes from the payroll run">
                          payroll
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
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
