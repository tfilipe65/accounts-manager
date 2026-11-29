import Link from "next/link";
import { notFound } from "next/navigation";
import { listStatementTransactions } from "@/lib/actions/statement-drill-actions";
import { listAllAccountOptions } from "@/lib/actions/reference-actions";
import { getEffectiveReportingYear } from "@/lib/reporting-year";
import { formatMoney as fmt } from "@/lib/formatters";
import DrillList from "@/components/DrillList";
import TableFilter from "@/components/TableFilter";

export const dynamic = "force-dynamic";

type Params = { year?: string; scope?: string; view?: string; period?: string };

export default async function StatementLinesPage({ searchParams }: { searchParams: Promise<Params> }) {
  const q = await searchParams;
  const year = Number(q.year) || (await getEffectiveReportingYear());
  const view = q.view === "quarters" ? "quarters" : "months";
  const period = Number(q.period) || 0;
  const [result, accounts] = await Promise.all([
    listStatementTransactions({ year, scope: q.scope ?? "", view, period }),
    listAllAccountOptions(),
  ]);
  if (!result) notFound();
  const back = view === "quarters" ? "/profit-and-loss" : "/income-statement";

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href={back} className="text-sm text-primary hover:underline">
            &larr; {view === "quarters" ? "Profit & Loss" : "Income Statement"}
          </Link>
          <h1 className="text-2xl font-semibold text-primary">{result.title}</h1>
          <p className="text-sm text-neutral-600">
            What makes up this line for {result.periodLabel}. Click <strong>Change account</strong> to book an entry to another account, or <strong>Open</strong> to edit the whole entry.
          </p>
        </div>
        <TableFilter placeholder="Search these entries…" />
      </div>

      {result.result != null && (
        <p className="text-sm text-neutral-700">
          {result.resultLabel} for {result.periodLabel}: <strong className="text-base text-primary">{fmt(result.result)}</strong>
        </p>
      )}
      <DrillList sections={result.sections} accounts={accounts} />
    </div>
  );
}
