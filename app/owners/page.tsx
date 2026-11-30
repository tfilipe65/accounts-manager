import Link from "next/link";
import { getOwnersOverview } from "@/lib/actions/property-actions";
import { formatDate, formatMoney as fmt } from "@/lib/formatters";
import TableFilter from "@/components/TableFilter";
import PrintButton from "@/components/PrintButton";

export const dynamic = "force-dynamic";

export default async function OwnersPage({ searchParams }: { searchParams: Promise<{ asof?: string }> }) {
  const { asof } = await searchParams;
  const o = await getOwnersOverview(/^\d{4}-\d{2}-\d{2}$/.test(asof ?? "") ? asof : undefined);
  const below = o.rows.filter((r) => r.below);
  const ok = Math.abs(o.difference) < 0.005;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-primary">Owners&apos; accounts</h1>
          <p className="text-sm text-neutral-600">
            The money held for each owner on {formatDate(o.asOf)}: what came in, what was paid out for the property, and what is left. Click a property to see its statement.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 print:hidden">
          <TableFilter placeholder="Search property or owner…" />
          <form className="flex items-center gap-2 text-sm">
            <label htmlFor="asof" className="text-neutral-600">As at</label>
            <input id="asof" type="date" name="asof" defaultValue={o.asOf} className="input" />
            <button className="rounded-md border border-line bg-surface px-3 py-1.5 font-medium text-primary hover:bg-background">Show</button>
          </form>
          <PrintButton />
        </div>
      </div>

      <div className={`rounded-lg border p-4 text-sm ${ok ? "border-line bg-surface" : "border-credit bg-red-50"}`}>
        <div className="grid grid-cols-2 gap-x-8 gap-y-1 md:grid-cols-4">
          <div><div className="text-xs uppercase tracking-wide text-neutral-500">Held in banks and cash</div><div className="text-lg font-semibold">{fmt(o.bankTotal)}</div></div>
          <div><div className="text-xs uppercase tracking-wide text-neutral-500">Owners&apos; balances</div><div className="text-lg font-semibold">{fmt(o.totals.balance)}</div></div>
          <div><div className="text-xs uppercase tracking-wide text-neutral-500">Not given to a property</div><div className="text-lg font-semibold">{fmt(o.unassignedTotal)}</div></div>
          <div>
            <div className="text-xs uppercase tracking-wide text-neutral-500">Difference</div>
            <div className={`text-lg font-semibold ${ok ? "text-green-700" : "text-credit"}`}>{ok ? "None: it all adds up" : fmt(o.difference)}</div>
          </div>
        </div>
        <p className="mt-2 text-xs text-neutral-500">
          The banks and cash should hold exactly what the owners are owed. If the difference is not zero, some money is not on any owner&apos;s account. An account with no movement for a year is not flagged for a top-up.
        </p>
      </div>

      {below.length > 0 && (
        <p className="text-sm text-neutral-700">
          <strong className="text-credit">{below.length}</strong> {below.length === 1 ? "account is" : "accounts are"} below the minimum balance and need a top-up:{" "}
          {below.map((r) => r.code).join(", ")}.
        </p>
      )}

      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table data-filter-table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line bg-background text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
              <th className="px-4 py-2">Property</th>
              <th className="px-4 py-2">Owner</th>
              <th className="px-4 py-2 text-right">Received</th>
              <th className="px-4 py-2 text-right">Paid out</th>
              <th className="px-4 py-2 text-right">Balance</th>
              <th className="px-4 py-2 text-right">Minimum</th>
              <th className="px-4 py-2 text-right">Top-up needed</th>
              <th className="px-4 py-2">Last movement</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {o.rows.map((r) => (
              <tr key={r.id} className="hover:bg-background">
                <td className="px-4 py-2">
                  {r.propertyNo && <span className="mr-2 font-mono text-xs text-neutral-500">{r.propertyNo}</span>}
                  <Link href={`/owners/${r.id}`} className="font-medium text-primary hover:underline">{r.code}</Link>
                  <span className="text-neutral-500"> · {r.name}</span>
                </td>
                <td className="px-4 py-2">{r.owner}</td>
                <td className="px-4 py-2 text-right">{fmt(r.received)}</td>
                <td className="px-4 py-2 text-right">{fmt(r.paid)}</td>
                <td className={`px-4 py-2 text-right font-semibold ${r.balance < 0 ? "text-credit" : ""}`}>{fmt(r.balance)}</td>
                <td className="px-4 py-2 text-right text-neutral-600">{r.minimum != null ? fmt(r.minimum) : ""}</td>
                <td className={`px-4 py-2 text-right ${r.below ? "font-semibold text-credit" : "text-neutral-400"}`}>{r.below ? fmt(r.topUp) : "–"}</td>
                <td className="px-4 py-2 text-neutral-600">{r.lastMovement ? formatDate(r.lastMovement) : ""}</td>
              </tr>
            ))}
            {o.rows.length === 0 && (
              <tr><td colSpan={8} className="px-4 py-6 text-center text-neutral-500">No properties yet. Add them under Properties.</td></tr>
            )}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-primary font-semibold">
              <td className="px-4 py-2" colSpan={2}>Total</td>
              <td className="px-4 py-2 text-right">{fmt(o.totals.received)}</td>
              <td className="px-4 py-2 text-right">{fmt(o.totals.paid)}</td>
              <td className="px-4 py-2 text-right">{fmt(o.totals.balance)}</td>
              <td colSpan={3} />
            </tr>
          </tfoot>
        </table>
      </div>

      {o.unassigned.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-lg font-semibold text-credit">Money not on any owner&apos;s account ({o.unassigned.length})</h2>
          <p className="text-sm text-neutral-600">Each of these must be given a property. Open it from the bank page and choose the property.</p>
          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
            <table className="w-full text-sm">
              <tbody className="divide-y divide-line">
                {o.unassigned.map((u) => (
                  <tr key={u.id}>
                    <td className="whitespace-nowrap px-4 py-2">{formatDate(u.date)}</td>
                    <td className="px-4 py-2 text-neutral-600">{u.bank}</td>
                    <td className="px-4 py-2">{u.description}</td>
                    <td className="px-4 py-2 text-xs italic text-neutral-500">{u.why}</td>
                    <td className={`px-4 py-2 text-right ${u.amount < 0 ? "text-credit" : ""}`}>{fmt(u.amount)}</td>
                    <td className="px-4 py-2 text-right">
                      <Link href={`/banking/${u.id}`} className="rounded border border-line px-3 py-0.5 text-xs font-medium text-primary hover:bg-background">Edit</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
