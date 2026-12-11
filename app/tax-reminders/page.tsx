import { requireSession } from "@/lib/auth";
import { getLabels } from "@/lib/labels";
import { taxify } from "@/lib/tax-label";
import { formatDate } from "@/lib/formatters";
import { getTaxReminders, type Reminder } from "@/lib/tax-reminders-data";
import { whenText } from "@/components/TaxAlertBanner";
import {
  markTaxReminder,
  unmarkTaxReminder,
  saveTaxReminderSetting,
  saveTaxRemindersSince,
  addCustomTaxReminder,
  deleteCustomTaxReminder,
} from "@/lib/actions/tax-reminder-actions";

export const dynamic = "force-dynamic";

const TAX_NAME: Record<string, string> = {
  iva: "IVA",
  dmr: "IRS withheld from pay (DMR)",
  tsu: "Social Security (TSU)",
  irc: "IRC (company income tax)",
};
const TAX_RULE: Record<string, string> = {
  iva: "paid by this day of the 2nd month after the period",
  dmr: "paid by this day of the month after",
  tsu: "paid by this day of the month after",
  irc: "payments on account 31 Jul, 30 Sep, 15 Dec; final payment 31 May",
};

const STATE: Record<Reminder["state"], { text: string; cls: string }> = {
  overdue: { text: "OVERDUE", cls: "bg-credit text-white" },
  soon: { text: "Due soon", cls: "bg-amber-400 text-neutral-900" },
  upcoming: { text: "Upcoming", cls: "bg-neutral-200 text-neutral-700" },
  billed: { text: "Bill entered, not paid", cls: "bg-neutral-200 text-neutral-700" },
  paid: { text: "Paid", cls: "bg-debit/15 text-debit" },
  done: { text: "Marked done", cls: "bg-debit/15 text-debit" },
  na: { text: "Nothing to pay", cls: "bg-neutral-100 text-neutral-500" },
};

export default async function TaxRemindersPage() {
  const session = await requireSession();
  const isAdmin = session.role === "ADMIN";
  const tax = (await getLabels()).tax;
  const tx = (s: string) => taxify(s, tax);
  const t = await getTaxReminders();
  const closed = (r: Reminder) => r.state === "paid" || r.state === "done" || r.state === "na";
  const open = t.reminders.filter((r) => !closed(r));
  const finished = t.reminders.filter(closed).reverse();

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold text-primary">Tax Reminders</h1>
        <p className="text-sm text-neutral-600">
          The tax office charges penalties on late payment. Each deadline below is worked out from the calendar and ticked off when its payment is found in the books
          (a bill or bank line named like <em>TSU 11.2026</em>, or a payment to the {tx("IVA")} / IRC account). The dates are the usual Portuguese ones: confirm them with your accountant.
          Reminders are shown from {formatDate(t.since)}.
        </p>
      </div>

      <section className="flex flex-col gap-2">
        <h2 className="border-b border-line pb-1 text-lg font-semibold text-primary">To pay</h2>
        {t.quiet ? (
          <p className="text-sm text-neutral-500">{t.quiet}</p>
        ) : open.length === 0 ? (
          <p className="text-sm text-neutral-500">Nothing is due in the next 45 days, and nothing is overdue.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-neutral-500">
                <th className="py-1">Deadline</th>
                <th className="py-1">Pay by</th>
                <th className="py-1">Status</th>
                <th className="py-1" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {open.map((r) => (
                <tr key={r.key} className={r.state === "overdue" ? "bg-credit/5" : ""}>
                  <td className="py-2 font-medium">{tx(r.label)}</td>
                  <td className="py-2 whitespace-nowrap">
                    {formatDate(r.due)} <span className="text-xs text-neutral-500">({whenText(r)})</span>
                  </td>
                  <td className="py-2">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATE[r.state].cls}`}>{STATE[r.state].text}</span>
                  </td>
                  <td className="py-2">
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <form action={markTaxReminder.bind(null, r.key, "done")} className="flex items-center gap-1">
                        <input name="note" placeholder="note (optional)" className="input w-36 text-xs" />
                        <button type="submit" className="rounded-md border border-primary px-2 py-1 text-xs font-semibold text-primary hover:bg-background">
                          I paid it
                        </button>
                      </form>
                      <form action={markTaxReminder.bind(null, r.key, "na")}>
                        <button type="submit" className="rounded-md border border-line px-2 py-1 text-xs text-neutral-600 hover:bg-background" title="Nothing to pay this time (a refund, nil return, no tax due)">
                          Nothing to pay
                        </button>
                      </form>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {finished.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="border-b border-line pb-1 text-lg font-semibold text-primary">Done</h2>
          <table className="w-full text-sm">
            <tbody className="divide-y divide-line">
              {finished.map((r) => (
                <tr key={r.key} className="text-neutral-600">
                  <td className="py-1.5">{tx(r.label)}</td>
                  <td className="py-1.5 whitespace-nowrap">{formatDate(r.due)}</td>
                  <td className="py-1.5">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATE[r.state].cls}`}>{STATE[r.state].text}</span>
                    {r.markedBy && <span className="ml-2 text-xs text-neutral-500">by {r.markedBy}{r.note ? `: ${r.note}` : ""}</span>}
                  </td>
                  <td className="py-1.5 text-right">
                    {(r.state === "done" || r.state === "na") && (
                      <form action={unmarkTaxReminder.bind(null, r.key)}>
                        <button type="submit" className="text-xs text-neutral-500 hover:text-red-700">
                          Undo
                        </button>
                      </form>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {isAdmin && (
        <section className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
          <h2 className="text-lg font-semibold text-primary">How the reminders work for this company</h2>
          {t.settings.map((s) => (
            <form key={s.tax} action={saveTaxReminderSetting.bind(null, s.tax)} className="flex flex-wrap items-center gap-3 border-b border-line pb-3 text-sm last:border-0">
              <label className="flex w-64 items-center gap-2 font-medium">
                <input type="checkbox" name="enabled" defaultChecked={s.enabled} /> {tx(TAX_NAME[s.tax])}
              </label>
              {s.tax !== "irc" && (
                <label className="flex items-center gap-1 text-xs text-neutral-600">
                  day of the month
                  <input type="number" name="due_day" min={1} max={31} defaultValue={s.due_day ?? ""} className="input w-16" />
                </label>
              )}
              {s.tax === "iva" && (
                <label className="flex items-center gap-1 text-xs text-neutral-600">
                  returns filed
                  <select name="regime" defaultValue={s.regime ?? "monthly"} className="input">
                    <option value="monthly">monthly</option>
                    <option value="quarterly">quarterly</option>
                  </select>
                </label>
              )}
              <span className="flex-1 text-xs text-neutral-500">{tx(TAX_RULE[s.tax])}</span>
              <button type="submit" className="rounded-md border border-primary px-3 py-1 text-xs font-semibold text-primary hover:bg-background">
                Save
              </button>
            </form>
          ))}

          <form action={saveTaxRemindersSince} className="flex flex-wrap items-center gap-3 text-sm">
            <label className="flex items-center gap-2">
              Remind me about deadlines from
              <input type="date" name="since" defaultValue={t.since} className="input" />
            </label>
            <button type="submit" className="rounded-md border border-primary px-3 py-1 text-xs font-semibold text-primary hover:bg-background">
              Save
            </button>
            <span className="text-xs text-neutral-500">Older deadlines are ignored, so the books entered before this date do not raise false alarms.</span>
          </form>

          <div className="flex flex-col gap-2 border-t border-line pt-3">
            <h3 className="text-sm font-semibold text-primary">Yearly taxes on a fixed date (IUC, IMI instalments, ...)</h3>
            {t.custom.length === 0 && <p className="text-xs text-neutral-500">None yet.</p>}
            {t.custom.map((c) => (
              <form key={c.id} action={deleteCustomTaxReminder.bind(null, c.id)} className="flex items-center gap-3 text-sm">
                <span className="w-64 font-medium">{c.label}</span>
                <span className="text-neutral-600">every {c.day}/{c.month}</span>
                <button type="submit" className="text-xs text-neutral-500 hover:text-red-700">
                  Remove
                </button>
              </form>
            ))}
            <form action={addCustomTaxReminder} className="flex flex-wrap items-end gap-2 text-sm">
              <label className="flex flex-col text-xs text-neutral-600">
                Name
                <input name="label" placeholder="IUC van 12-AB-34" className="input w-56" required />
              </label>
              <label className="flex flex-col text-xs text-neutral-600">
                Day
                <input type="number" name="day" min={1} max={31} className="input w-16" required />
              </label>
              <label className="flex flex-col text-xs text-neutral-600">
                Month
                <input type="number" name="month" min={1} max={12} className="input w-16" required />
              </label>
              <button type="submit" className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-dark">
                Add
              </button>
            </form>
          </div>
        </section>
      )}
    </div>
  );
}
