import { taxify } from "@/lib/tax-label";
import { getLabels } from "@/lib/labels";
import Link from "next/link";
import { getVatReportByRate, type VatRateRow } from "@/lib/actions/vat-report-actions";
import { getEffectiveReportingYear } from "@/lib/reporting-year";
import { queryOne } from "@/lib/db";
import { formatMoney as fmt } from "@/lib/formatters";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

type Col = { key: string; label: string; kind: "month" | "quarter" | "total"; match: (r: { year: number; month: number }) => boolean };

const netClass = (n: number) => (n > 0.004 ? "text-credit" : n < -0.004 ? "text-debit" : "");

export default async function VatReportPage({ searchParams }: { searchParams: Promise<{ all?: string }> }) {
  const taxLabel = (await getLabels()).tax;
  const tx = (s: string) => taxify(s, taxLabel);
  const { all } = await searchParams;
  const showAll = all === "1";
  const year = await getEffectiveReportingYear();
  const monthlyFiler = (await queryOne<{ p: string }>("SELECT vat_return_period AS p FROM app_settings WHERE id = 1"))?.p === "monthly";
  const data = await getVatReportByRate(showAll ? undefined : year);

  // columns: the months of the year across the top (with a column after each quarter when the return is quarterly),
  // or one column per year when every year is shown
  const cols: Col[] = [];
  if (showAll) {
    const years = Array.from(new Set(data.map((r) => r.year))).sort();
    for (const y of years) cols.push({ key: `y${y}`, label: String(y), kind: "month", match: (r) => r.year === y });
    cols.push({ key: "total", label: "Total", kind: "total", match: () => true });
  } else {
    for (let m = 1; m <= 12; m++) {
      cols.push({ key: `m${m}`, label: MONTHS[m - 1], kind: "month", match: (r) => r.month === m });
      if (!monthlyFiler && m % 3 === 0) {
        const q = m / 3;
        cols.push({ key: `q${q}`, label: `Q${q}`, kind: "quarter", match: (r) => Math.ceil(r.month / 3) === q });
      }
    }
    cols.push({ key: "total", label: String(year), kind: "total", match: () => true });
  }

  const sum = (rows: VatRateRow[], pick: "vat" | "base") => rows.reduce((t, r) => t + r[pick], 0);
  const block = (direction: VatRateRow["direction"]) => {
    const rows = data.filter((r) => r.direction === direction);
    const rates = Array.from(new Set(rows.filter((r) => Math.abs(r.vat) > 0.004).map((r) => r.rate))).sort((a, b) => b - a);
    return {
      rates: rates.map((rate) => ({ rate, cells: cols.map((c) => sum(rows.filter((r) => r.rate === rate && c.match(r)), "vat")) })),
      total: cols.map((c) => sum(rows.filter(c.match), "vat")),
      base: cols.map((c) => sum(rows.filter(c.match), "base")),
    };
  };
  const sales = block("sales");
  const purchases = block("purchases");
  const net = sales.total.map((v, i) => v - purchases.total[i]);
  const hasData = data.length > 0;

  const cellClass = (c: Col, extra = "") =>
    `whitespace-nowrap px-2 py-1.5 text-right ${c.kind === "quarter" ? "border-x border-line bg-background font-semibold" : ""} ${c.kind === "total" ? "border-l-2 border-primary/30 font-semibold" : ""} ${extra}`;
  const money = (n: number) => (Math.abs(n) < 0.005 ? <span className="text-neutral-300">&ndash;</span> : fmt(n));
  const rateLabel = (r: number) => (r === 0 ? "Exempt / 0%" : `${Math.round(r * 10000) / 100}%`);

  const row = (key: string, label: string, cells: number[], opts: { className?: string; labelClass?: string; indent?: boolean; signed?: boolean } = {}) => (
    <tr key={key} className={opts.className ?? ""}>
      <td className={`sticky left-0 z-10 whitespace-nowrap bg-surface px-3 py-1.5 ${opts.indent ? "pl-8 text-neutral-700" : ""} ${opts.labelClass ?? ""}`}>{label}</td>
      {cols.map((c, i) => (
        <td key={c.key} className={cellClass(c, opts.signed ? netClass(cells[i]) : "")}>
          {money(cells[i])}
        </td>
      ))}
    </tr>
  );
  const section = (title: string, hint: string) => (
    <tr key={title} className="bg-primary/5">
      <td className="sticky left-0 z-10 whitespace-nowrap bg-primary/5 px-3 py-2">
        <span className="text-sm font-semibold text-primary">{title}</span>
        <span className="ml-2 text-xs font-normal text-neutral-500">{hint}</span>
      </td>
      <td colSpan={cols.length} />
    </tr>
  );

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-primary">{tx("VAT Report")}</h1>
          <p className="text-sm text-neutral-600">
            {showAll ? "Every year" : `${year}, month by month`}
            {monthlyFiler ? tx(" · return filed monthly") : tx(" · return filed quarterly (the shaded columns are the quarter totals)")}
          </p>
        </div>
        <Link href={showAll ? "/vat-report" : "/vat-report?all=1"} className="text-sm text-primary hover:underline">
          {showAll ? `Show ${year} only` : "Show all years"}
        </Link>
      </div>

      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-line bg-background text-xs font-semibold uppercase tracking-wide text-neutral-600">
              <th className="sticky left-0 z-10 bg-background px-3 py-2 text-left" />
              {cols.map((c) => (
                <th key={c.key} className={`px-2 py-2 text-right ${c.kind === "quarter" ? "border-x border-line" : ""} ${c.kind === "total" ? "border-l-2 border-primary/30" : ""}`}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {section(tx("IVA on sales"), tx("charged to clients"))}
            {sales.rates.map((r) => row(`s${r.rate}`, rateLabel(r.rate), r.cells, { indent: true }))}
            {row("s-total", tx("Total IVA on sales"), sales.total, { className: "border-t border-line font-semibold", labelClass: "font-semibold" })}
            {row("s-base", tx("Sales without IVA"), sales.base, { className: "text-neutral-500", indent: true })}

            {section(tx("IVA on purchases"), tx("paid to suppliers, which you claim back"))}
            {purchases.rates.map((r) => row(`p${r.rate}`, rateLabel(r.rate), r.cells, { indent: true }))}
            {row("p-total", tx("Total IVA on purchases"), purchases.total, { className: "border-t border-line font-semibold", labelClass: "font-semibold" })}
            {row("p-base", tx("Purchases without IVA"), purchases.base, { className: "text-neutral-500", indent: true })}

            {section(tx("NET IVA"), tx("IVA on sales minus IVA on purchases"))}
            {row("net", tx("Net IVA to pay (+) or get back (−)"), net, { className: "border-t-2 border-primary text-sm font-semibold", labelClass: "font-semibold text-primary", signed: true })}
            {!hasData && (
              <tr>
                <td className="px-4 py-6 text-center text-neutral-500" colSpan={cols.length + 1}>
                  No sales or purchase invoices yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-neutral-500">
        {tx("Positive net VAT is payable to the tax authority; negative is refundable. VAT is counted in the month of the invoice date.")}{" "}
        {monthlyFiler
          ? tx("This company files its VAT return monthly (change it in Settings).")
          : tx("This company files its VAT return quarterly, so quarter totals are shown (change it in Settings). Quarters assume a January-start fiscal year.")}
      </p>
    </div>
  );
}
