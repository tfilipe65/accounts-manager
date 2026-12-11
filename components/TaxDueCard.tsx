import Link from "next/link";
import { getTaxReminders } from "@/lib/tax-reminders-data";
import { getLabels } from "@/lib/labels";
import { taxify } from "@/lib/tax-label";
import { formatDate } from "@/lib/formatters";
import { whenText } from "@/components/TaxAlertBanner";

const TONE: Record<string, string> = {
  overdue: "border-credit bg-credit/10 text-credit",
  soon: "border-amber-500/70 bg-amber-50 text-amber-900",
  billed: "border-line bg-surface text-neutral-700",
  upcoming: "border-line bg-surface text-neutral-600",
};
const TAG: Record<string, string> = { overdue: "OVERDUE", soon: "SOON", billed: "bill entered, not paid", upcoming: "" };

/** The "Taxes due" card at the top of the dashboard: what is overdue, due this week and due in the next weeks. */
export default async function TaxDueCard() {
  const t = await getTaxReminders();
  const open = t.reminders.filter((r) => r.state === "overdue" || r.state === "soon" || r.state === "billed" || r.state === "upcoming");
  const tax = (await getLabels()).tax;
  const shown = open.slice(0, 8);
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-4 print:hidden">
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-primary">Taxes due</h3>
        <Link href="/tax-reminders" className="text-xs text-primary hover:underline">
          All tax reminders
        </Link>
      </div>
      {shown.length === 0 ? (
        <p className="text-sm text-neutral-500">Nothing due in the next 45 days, and nothing overdue.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {shown.map((r) => (
            <li key={r.key} className={`flex flex-wrap items-baseline justify-between gap-2 rounded-md border px-3 py-1.5 text-sm ${TONE[r.state]}`}>
              <span className="font-medium">{taxify(r.label, tax)}</span>
              <span className="text-xs">
                {formatDate(r.due)} · {whenText(r)}
                {TAG[r.state] ? ` · ${TAG[r.state]}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {open.length > shown.length && <p className="text-xs text-neutral-500">and {open.length - shown.length} more</p>}
    </div>
  );
}
