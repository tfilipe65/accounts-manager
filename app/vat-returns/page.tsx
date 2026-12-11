import Link from "next/link";
import { taxify } from "@/lib/tax-label";
import { getLabels } from "@/lib/labels";
import { requireSession } from "@/lib/auth";
import { formatDate, formatMoney as fmt } from "@/lib/formatters";
import { listAllAccountOptions } from "@/lib/actions/reference-actions";
import { getVatReturnsOverview, previewVatReturn, defaultPeriodFor } from "@/lib/actions/vat-return-actions";
import { isYm, periodLabel, firstDay, lastDay } from "@/lib/vat-returns";
import { PostReturnButton, SetAsideButton, ConfirmButton, ConfirmAllButton, UndoButton, CostAccountPicker } from "@/components/VatReturnButtons";

export const dynamic = "force-dynamic";

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const signed = (n: number) => (Math.abs(n) < 0.005 ? "–" : fmt(n));

export default async function VatReturnsPage({ searchParams }: { searchParams: Promise<{ item?: string | string[]; from?: string; to?: string; all?: string }> }) {
  const session = await requireSession();
  const taxLabel = (await getLabels()).tax;
  const tx = (s: string) => taxify(s, taxLabel);
  const sp = await searchParams;
  const o = await getVatReturnsOverview();
  const isAdmin = session.role === "ADMIN";
  const accountOptions = isAdmin ? await listAllAccountOptions() : [];
  const held = o.returns.filter((r) => Math.abs(r.held) > 0.004);
  const name = (n: number | null) => (n == null ? "not set" : `${n} ${o.accountNames[n] ?? ""}`.trim());

  // the return being prepared: the oldest payment waiting (or the ones ticked), for the months suggested (or typed)
  const first = o.pending[0];
  const asked = (Array.isArray(sp.item) ? sp.item : sp.item ? [sp.item] : []).filter((k) => o.pending.some((p) => p.key === k));
  const keys = asked.length ? asked : first ? [first.key] : [];
  const chosen = o.pending.filter((p) => keys.includes(p.key));
  let from = isYm(sp.from) ? sp.from : "";
  let to = isYm(sp.to) ? sp.to : "";
  if ((!from || !to) && chosen[0]) {
    const d = await defaultPeriodFor(chosen[0]);
    from = from || d.from;
    to = to || d.to;
  }
  const preview = chosen.length && from && to ? await previewVatReturn(keys, from, to) : null;
  const showAllReturns = sp.all === "1";
  const shownReturns = showAllReturns ? o.returns : o.returns.slice(0, 12);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold text-primary">{tx("IVA Returns")}</h1>
        <p className="text-sm text-neutral-600">
          {tx("Each monthly IVA return is the payment to the tax office. Posting it clears the IVA charged, deducts the IVA the return allowed, and puts the amount owed on the settlement account, so it shows what you owe the tax office. The IVA paid on purchases that the return did not deduct waits on a holding account until you confirm it as a cost.")}
        </p>
      </div>

      <section className="rounded-lg border border-line bg-surface p-4 text-sm">
        <h2 className="mb-2 text-sm font-semibold text-primary">{tx("The three IVA accounts")}</h2>
        <ul className="grid gap-1 sm:grid-cols-2">
          <li><span className="text-neutral-500">{tx("IVA collected:")}</span> {name(o.accounts.output)}</li>
          <li><span className="text-neutral-500">{tx("IVA paid on purchases:")}</span> {name(o.accounts.input)}</li>
          <li><span className="text-neutral-500">{tx("Owed to the tax office:")}</span> {name(o.accounts.settlement)}</li>
          <li><span className="text-neutral-500">{tx("Holding account:")}</span> {o.accounts.holding ? name(o.accounts.holding) : "created when the first return is posted"}</li>
        </ul>
        <div className="mt-3 flex flex-col gap-1">
          <span className="text-neutral-700">{tx("Confirmed non-deductible IVA goes to the cost account:")} <strong>{name(o.accounts.cost)}</strong></span>
          {isAdmin ? <CostAccountPicker accounts={accountOptions} value={o.accounts.cost} /> : o.accounts.cost == null && <span className="text-xs text-red-700">An administrator has to choose the cost account before anything can be moved to costs.</span>}
        </div>
      </section>

      <section className="rounded-lg border border-line bg-surface p-4">
        <h2 className="mb-1 text-sm font-semibold text-primary">Returns waiting to be posted ({o.pending.length})</h2>
        {o.pending.length === 0 && <p className="text-sm text-neutral-600">Nothing is waiting. A payment to the tax office on the settlement account appears here.</p>}
        {o.pending.length > 0 && (
          <form method="get" className="flex flex-col gap-3 text-sm">
            <p className="text-xs text-neutral-500">Tick the payments that make up one return (normally one) and check the months it covers. A month with nothing to pay is covered by the next return.</p>
            <table className="w-full text-xs">
              <tbody>
                {o.pending.slice(0, 15).map((p) => (
                  <tr key={p.key} className="border-t border-line">
                    <td className="px-2 py-1"><input type="checkbox" name="item" value={p.key} defaultChecked={keys.includes(p.key)} /></td>
                    <td className="whitespace-nowrap px-2 py-1">{formatDate(p.date)}</td>
                    <td className="px-2 py-1">{p.kind === "bank" ? "Bank" : "Bill"} · {p.text}</td>
                    <td className="whitespace-nowrap px-2 py-1 text-right">{fmt(p.amount)}</td>
                    <td className="px-2 py-1 text-right"><SetAsideButton itemKey={p.key} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {o.pending.length > 15 && <p className="text-xs text-neutral-500">…and {o.pending.length - 15} more, oldest first.</p>}
            <PreviewControls from={from} to={to} />
          </form>
        )}
        {preview?.error && <p className="mt-3 text-sm text-red-700">{preview.error}</p>}
        {preview && !preview.error && preview.from && preview.to && (
          <div className="mt-4 rounded-md border border-primary/30 bg-primary/5 p-3 text-sm">
            <h3 className="mb-2 font-semibold text-primary">Return {preview.label}</h3>
            <table className="w-full max-w-xl text-sm">
              <tbody>
                <tr><td>{tx("IVA charged (output) for these months")}</td><td className="text-right">{fmt(preview.output ?? 0)}</td></tr>
                <tr><td>{tx("Amount of the return (owed to the tax office, paid)")}</td><td className="text-right">{fmt(preview.paid ?? 0)}</td></tr>
                <tr className="border-t border-line"><td>{tx("IVA deducted by the return (charged − paid)")}</td><td className="text-right">{fmt(preview.deducted ?? 0)}</td></tr>
                <tr><td>{tx("All the IVA paid on purchases in these months")}</td><td className="text-right">{fmt(preview.input ?? 0)}</td></tr>
                <tr className="border-t border-line font-semibold"><td>{tx("Not deducted: goes to the holding account")}</td><td className="text-right">{fmt(preview.notDeducted ?? 0)}</td></tr>
                <tr className="text-xs text-neutral-500"><td>At the average rate ({pct(o.average.rate)}) it would have been</td><td className="text-right">{fmt(preview.estimate ?? 0)}</td></tr>
              </tbody>
            </table>
            <p className="mt-2 text-xs text-neutral-600">
              {Math.abs(preview.notDeducted ?? 0) < 0.005
                ? tx("The payment equals the IVA charged minus all the IVA paid on purchases: nothing is held.")
                : `${tx("If the return had deducted all the IVA paid on purchases")} (${fmt(preview.input ?? 0)}), ${tx("the amount to pay would have been")} ${fmt((preview.output ?? 0) - (preview.input ?? 0))}. ${tx("The payment is")} ${fmt(preview.paid ?? 0)}, ${tx("so the return only deducted")} ${fmt(preview.deducted ?? 0)} ${tx("and")} ${fmt(preview.notDeducted ?? 0)} ${tx("is held for you to confirm as a cost. If the payment amount or the months are wrong, change them before posting.")}`}
            </p>
            <div className="mt-3">
              <PostReturnButton keys={keys} from={preview.from} to={preview.to} label={preview.label ?? ""} notDeducted={preview.notDeducted ?? 0} />
            </div>
          </div>
        )}
      </section>

      <section className="rounded-lg border border-line bg-surface p-4">
        <div className="mb-2 flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-primary">Held for you to confirm ({held.length})</h2>
            <p className="text-xs text-neutral-500">
              {tx("IVA paid on purchases that the returns did not deduct. Confirm it to move it to costs (you can type a smaller amount to move part of it). Returns far from the average are flagged.")}
            </p>
          </div>
          {held.length > 1 && o.accounts.cost != null && <ConfirmAllButton count={held.length} total={fmt(o.heldTotal)} />}
        </div>
        {held.length === 0 ? (
          <p className="text-sm text-neutral-600">Nothing is waiting for confirmation.</p>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-line text-left uppercase tracking-wide text-neutral-600">
                <th className="px-2 py-1.5">Return</th>
                <th className="px-2 py-1.5 text-right">{tx("IVA on purchases")}</th>
                <th className="px-2 py-1.5 text-right">Held</th>
                <th className="px-2 py-1.5 text-right">At average ({pct(o.average.rate)})</th>
                <th className="px-2 py-1.5" />
                <th className="px-2 py-1.5" />
              </tr>
            </thead>
            <tbody>
              {held.map((r) => (
                <tr key={r.id} className="border-b border-line align-top">
                  <td className="whitespace-nowrap px-2 py-1.5">{r.label}</td>
                  <td className="px-2 py-1.5 text-right">{fmt(r.input_vat)}</td>
                  <td className="px-2 py-1.5 text-right font-semibold">{fmt(r.held)}</td>
                  <td className="px-2 py-1.5 text-right text-neutral-500">{fmt(r.estimate)}</td>
                  <td className="px-2 py-1.5 text-xs text-amber-700">{r.unusual ? "far from the average: check it" : ""}</td>
                  <td className="px-2 py-1.5 text-right">{o.accounts.cost != null ? <ConfirmButton id={r.id} held={r.held} /> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="rounded-lg border border-line bg-surface p-4">
        <h2 className="mb-1 text-sm font-semibold text-primary">Not filed yet</h2>
        {o.unfiled ? (
          <p className="text-sm text-neutral-700">
            {periodLabel(firstDay(o.unfiled.from), lastDay(o.unfiled.to))}: {tx("IVA charged")} {fmt(o.unfiled.output)}, {tx("IVA paid on purchases")} {fmt(o.unfiled.input)}. At the average rate of {pct(o.average.rate)}, about{" "}
            <strong>{fmt(o.unfiled.estimatedNotDeducted)}</strong> of it will turn out not to be deductible. This is only an estimate: the real figure comes with the return.
          </p>
        ) : (
          <p className="text-sm text-neutral-600">Every month so far is covered by a posted return.</p>
        )}
        {o.average.returns > 0 && (
          <p className="mt-1 text-xs text-neutral-500">
            Average over {o.average.returns} returns: {fmt(o.average.notDeducted)} not deducted out of {fmt(o.average.inputVat)} {tx("IVA on purchases")} = {pct(o.average.rate)}.
          </p>
        )}
      </section>

      <section className="rounded-lg border border-line bg-surface p-4">
        <h2 className="mb-2 text-sm font-semibold text-primary">Posted returns</h2>
        {o.returns.length === 0 ? (
          <p className="text-sm text-neutral-600">No return has been posted yet.</p>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-line text-left uppercase tracking-wide text-neutral-600">
                <th className="px-2 py-1.5">Return</th>
                <th className="px-2 py-1.5 text-right">{tx("IVA charged")}</th>
                <th className="px-2 py-1.5 text-right">{tx("IVA on purchases")}</th>
                <th className="px-2 py-1.5 text-right">Paid</th>
                <th className="px-2 py-1.5 text-right">Not deducted</th>
                <th className="px-2 py-1.5 text-right">Moved to costs</th>
                <th className="px-2 py-1.5" />
              </tr>
            </thead>
            <tbody>
              {shownReturns.map((r) => (
                <tr key={r.id} className="border-b border-line">
                  <td className="whitespace-nowrap px-2 py-1.5">{r.label}</td>
                  <td className="px-2 py-1.5 text-right">{fmt(r.output_vat)}</td>
                  <td className="px-2 py-1.5 text-right">{fmt(r.input_vat)}</td>
                  <td className="px-2 py-1.5 text-right">{fmt(r.paid)}</td>
                  <td className="px-2 py-1.5 text-right">{signed(r.not_deducted)}</td>
                  <td className="px-2 py-1.5 text-right">{signed(r.confirmed_amount)}</td>
                  <td className="px-2 py-1.5 text-right">{r.id === o.isLatest && Math.abs(r.confirmed_amount) < 0.005 ? <UndoButton id={r.id} label={r.label} /> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {o.returns.length > 12 && (
          <Link href={showAllReturns ? "/vat-returns" : "/vat-returns?all=1"} className="mt-2 inline-block text-xs text-primary hover:underline">
            {showAllReturns ? "Show the latest 12" : `Show all ${o.returns.length}`}
          </Link>
        )}
      </section>
    </div>
  );
}

/** The months of the return and the button that recalculates the figures. */
function PreviewControls({ from, to }: { from: string; to: string }) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col text-xs text-neutral-600">
        First month
        <input type="month" name="from" defaultValue={from} className="rounded border border-line px-2 py-1 text-sm" />
      </label>
      <label className="flex flex-col text-xs text-neutral-600">
        Last month
        <input type="month" name="to" defaultValue={to} className="rounded border border-line px-2 py-1 text-sm" />
      </label>
      <button type="submit" className="rounded-md border border-primary px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/5">
        Show the figures
      </button>
    </div>
  );
}
