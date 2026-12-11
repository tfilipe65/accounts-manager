import Link from "next/link";
import { getTaxReminders, type Reminder } from "@/lib/tax-reminders-data";
import { getLabels } from "@/lib/labels";
import { taxify } from "@/lib/tax-label";
import { formatDate } from "@/lib/formatters";

/** "5 days overdue", "due today", "due in 3 days". */
export function whenText(r: Pick<Reminder, "state" | "days">): string {
  if (r.state === "overdue") return `${r.days} day${r.days === 1 ? "" : "s"} overdue`;
  if (r.days === 0) return "due today";
  return `due in ${r.days} day${r.days === 1 ? "" : "s"}`;
}

/**
 * The reminder that follows you from page to page while a tax payment is overdue or due within a week: the tax office
 * charges penalties on late payment. Silent when nothing is pending.
 */
export default async function TaxAlertBanner() {
  const t = await getTaxReminders();
  const hot = t.reminders.filter((r) => r.state === "overdue" || r.state === "soon");
  if (hot.length === 0) return null;
  const tax = (await getLabels()).tax;
  const late = t.overdue > 0;
  const shown = hot.slice(0, 4);
  return (
    <div
      className={`mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 px-4 py-3 print:hidden ${
        late ? "border-credit bg-credit/10 text-credit" : "border-amber-500/70 bg-amber-50 text-amber-900"
      }`}
    >
      <div className="text-sm">
        <p className="font-semibold">
          {late ? "⚠ Tax payment overdue: penalties may apply." : "⏰ Tax payment due soon."} {t.overdue > 0 && t.soon > 0 ? `${t.overdue} overdue, ${t.soon} due within a week.` : ""}
        </p>
        <ul className="mt-0.5 list-disc pl-5">
          {shown.map((r) => (
            <li key={r.key}>
              {taxify(r.label, tax)}: {formatDate(r.due)} ({whenText(r)})
            </li>
          ))}
          {hot.length > shown.length && <li>and {hot.length - shown.length} more</li>}
        </ul>
      </div>
      <Link
        href="/tax-reminders"
        className={`whitespace-nowrap rounded-md px-4 py-2 text-sm font-semibold text-white hover:opacity-90 ${late ? "bg-credit" : "bg-amber-600"}`}
      >
        Open tax reminders
      </Link>
    </div>
  );
}
