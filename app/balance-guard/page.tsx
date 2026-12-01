import Link from "next/link";
import { getBalanceGuard, fixReservedAccount } from "@/lib/actions/balance-guard-actions";
import { balanceOpeningAction } from "@/lib/actions/opening-balance-form-actions";
import { listAllAccountOptions } from "@/lib/actions/reference-actions";
import { formatDate, formatMoney as fmt } from "@/lib/formatters";
import BalancingLineForm from "@/components/BalancingLineForm";
import GuardButton from "@/components/GuardButton";

export const dynamic = "force-dynamic";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

export default async function BalanceGuardPage() {
  const [r, accounts] = await Promise.all([getBalanceGuard(), listAllAccountOptions()]);
  const heavier = r.total > 0 ? "debits exceed credits" : "credits exceed debits";

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold text-primary">Balance Guard</h1>
        <p className="text-sm text-neutral-600">
          Every entry has two sides, and the two sides must be equal. Balance Guard watches for any entry that breaks that, finds which one it is and since when,
          and suggests the fix.
        </p>
      </div>

      {r.balanced ? (
        <div className="rounded-lg border border-green-300 bg-green-50 p-5">
          <p className="text-lg font-semibold text-green-800">The books balance.</p>
          <p className="mt-1 text-sm text-green-900">Debits equal credits, so there is nothing to fix. If an entry ever breaks that, a warning appears on every page and this page shows which entry it was.</p>
          <ul className="mt-3 list-inside list-disc text-sm text-neutral-700">
            <li>Journal entries: debits equal credits in every entry.</li>
            <li>Opening balances: they balance on their own.</li>
            <li>Bank entries: each one says what it was for (an invoice or an account).</li>
            <li>Settings: the Clients, Suppliers and VAT accounts that invoices post to are all chosen.</li>
          </ul>
        </div>
      ) : (
        <>
          <div className="rounded-lg border-2 border-credit bg-credit/10 p-5">
            <p className="text-lg font-semibold text-credit">
              The books are out of balance by {fmt(Math.abs(r.total))} ({heavier}).
            </p>
            <div className="mt-2 flex flex-col gap-1 text-sm text-neutral-800">
              {r.startedIn && (
                <p>
                  <strong>Since when:</strong> it first went out of balance in <strong>{monthName(r.startedIn)}</strong>.
                </p>
              )}
              {r.headline && (
                <p>
                  <strong>Biggest culprit:</strong> {r.headline}.
                </p>
              )}
              <p className={r.explained ? "text-neutral-600" : "font-semibold text-amber-800"}>
                {r.explained
                  ? `Cross-check: the Trial Balance shows ${fmt(Math.abs(r.trialBalanceDiff))} out, and the entries below account for all of it.`
                  : `Cross-check: the Trial Balance shows ${fmt(Math.abs(r.trialBalanceDiff))} out, the entries below account for ${fmt(Math.abs(r.total))}. ${fmt(Math.abs(r.unexplained))} is not explained by these four causes: please look at the Checks page or ask for help before trusting the reports.`}
              </p>
            </div>
          </div>

          {r.months.length > 0 && (
            <section className="flex flex-col gap-2">
              <h2 className="text-lg font-semibold text-primary">Month by month</h2>
              <p className="text-sm text-neutral-600">What each month adds to the difference, and the running difference. The first month that is not zero is where it started.</p>
              <div className="overflow-x-auto rounded-lg border border-line bg-surface">
                <table className="w-full max-w-xl text-sm">
                  <thead>
                    <tr className="border-b border-line bg-background text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
                      <th className="px-4 py-2">Month</th>
                      <th className="px-4 py-2 text-right">This month adds</th>
                      <th className="px-4 py-2 text-right">Running difference</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {r.months.map((m) => (
                      <tr key={m.month} className={m.month === r.startedIn ? "bg-credit/10 font-semibold" : ""}>
                        <td className="px-4 py-1.5">
                          {monthName(m.month)}
                          {m.month === r.startedIn && <span className="ml-2 text-xs font-semibold uppercase text-credit">started here</span>}
                        </td>
                        <td className="px-4 py-1.5 text-right">{Math.abs(m.change) < 0.005 ? "–" : fmt(m.change)}</td>
                        <td className={`px-4 py-1.5 text-right ${Math.abs(m.running) >= 0.005 ? "text-credit" : "text-neutral-500"}`}>{fmt(m.running)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {r.causes.map((c) => (
            <section key={c.part} className="flex flex-col gap-2">
              <h2 className="flex items-baseline justify-between text-lg font-semibold text-primary">
                <span>{c.title}</span>
                <span className="text-base text-credit">{fmt(c.amount)}</span>
              </h2>
              <p className="text-sm text-neutral-600">{c.explanation}</p>

              {c.part === "opening" && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface p-4 text-sm">
                  <span className="text-neutral-700">
                    One click: add the missing {c.amount > 0 ? "credit" : "debit"} of <strong>{fmt(Math.abs(c.amount))}</strong> as a balancing line on
                  </span>
                  <GuardButton
                    label="Share capital"
                    action={balanceOpeningAction.bind(null, "share_capital")}
                    confirm={`Add a balancing line of ${fmt(Math.abs(c.amount))} to Share capital in the opening balances?`}
                  />
                  <GuardButton
                    label="Retained earnings"
                    action={balanceOpeningAction.bind(null, "retained_earnings")}
                    confirm={`Add a balancing line of ${fmt(Math.abs(c.amount))} to Retained earnings in the opening balances?`}
                  />
                  <span className="text-xs text-neutral-500">Or find the wrong line below and correct it: the balancing line only makes the totals agree.</span>
                </div>
              )}

              {c.missing && c.missing.length > 0 && (
                <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 text-sm">
                  {c.missing.map((m) => (
                    <div key={m.field} className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="font-medium">{m.label} is not chosen in Settings</div>
                        <div className="text-xs text-neutral-500">
                          {m.candidate ? `Suggested: ${m.candidate.account_no} ${m.candidate.name}` : "The chart has no account with this role: add one in the Chart of Accounts first."}
                        </div>
                      </div>
                      {m.candidate && (
                        <GuardButton
                          label={`Use ${m.candidate.account_no}`}
                          primary
                          action={fixReservedAccount.bind(null, m.field)}
                          confirm={`Set ${m.label} to ${m.candidate.account_no} ${m.candidate.name} in Settings? Invoices and payments then post both sides.`}
                        />
                      )}
                    </div>
                  ))}
                  <p className="text-xs text-neutral-500">
                    Settings (administrator): <Link href="/settings" className="text-primary hover:underline">open Settings</Link>
                  </p>
                </div>
              )}

              {c.culprits.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-line bg-surface">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-line bg-background text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
                        <th className="px-4 py-2">Date</th>
                        <th className="px-4 py-2">Entry</th>
                        <th className="px-4 py-2 text-right">{c.part === "unlinked" ? "In" : "Debit"}</th>
                        <th className="px-4 py-2 text-right">{c.part === "unlinked" ? "Out" : "Credit"}</th>
                        <th className="px-4 py-2 text-right">Out by</th>
                        <th className="px-4 py-2">What to do</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {c.culprits.map((x) => (
                        <tr key={x.key} className="align-top">
                          <td className="whitespace-nowrap px-4 py-2">{formatDate(x.date)}</td>
                          <td className="px-4 py-2">
                            <div className="font-medium">{x.label}</div>
                            <div className="text-xs text-neutral-500">{x.detail}</div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-2 text-right">{fmt(x.debit)}</td>
                          <td className="whitespace-nowrap px-4 py-2 text-right">{fmt(x.credit)}</td>
                          <td className="whitespace-nowrap px-4 py-2 text-right font-semibold text-credit">{fmt(x.diff)}</td>
                          <td className="px-4 py-2">
                            <div className="flex flex-col gap-2">
                              {x.fix && <BalancingLineForm fix={x.fix} accounts={accounts} />}
                              {x.kind === "unlinked" && (
                                <div className="text-xs text-neutral-600">
                                  Say what it was for.
                                  {x.linkSuggestions && x.linkSuggestions.length > 0 && (
                                    <> Likely: {x.linkSuggestions.map((s) => `${s.account_no} ${s.name}`).join(", ")}.</>
                                  )}
                                </div>
                              )}
                              {x.locked && <div className="text-xs italic text-neutral-500">{x.locked}</div>}
                              {x.editHref && (
                                <Link href={x.editHref} className="w-fit rounded border border-line px-3 py-0.5 text-xs font-medium text-primary hover:bg-background">
                                  {x.kind === "opening" ? "Open the opening balances" : "Open the entry"}
                                </Link>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ))}

          <p className="text-xs text-neutral-500">
            The Trial Balance and the Checks page show the same difference from other angles: <Link href="/trial-balance" className="text-primary hover:underline">Trial Balance</Link>,{" "}
            <Link href="/checks" className="text-primary hover:underline">Checks</Link>.
          </p>
        </>
      )}
    </div>
  );
}
