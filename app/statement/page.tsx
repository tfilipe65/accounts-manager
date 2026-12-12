import { taxify } from "@/lib/tax-label";
import Link from "next/link";
import { getClientStatement } from "@/lib/actions/client-statement-actions";
import { parseStatementQuery } from "@/lib/statement-params";
import { listCustomerOptions, listProjectOptions, listAllAccountOptions } from "@/lib/actions/reference-actions";
import { getEffectiveReportingYear } from "@/lib/reporting-year";
import { getLabels } from "@/lib/labels";
import { isPropertyMode } from "@/lib/actions/property-actions";
import type { ReportQuery } from "@/lib/report-params";
import { formatDate, formatMoney as fmt } from "@/lib/formatters";
import PrintButton from "@/components/PrintButton";
import { singular } from "@/lib/singular";

export const dynamic = "force-dynamic";

export default async function StatementPage({ searchParams }: { searchParams: Promise<ReportQuery> }) {
  const labels = await getLabels();
  const tx = (s: string) => taxify(s, labels.tax);
  const propertyMode = await isPropertyMode();
  if (!propertyMode) {
    return (
      <div className="flex flex-col gap-3">
        <h1 className="text-2xl font-semibold text-primary">Statement of Account</h1>
        <p className="text-sm text-neutral-600">This statement is for companies that hold owners&apos; money, where every entry belongs to a property.</p>
      </div>
    );
  }
  const q = await searchParams;
  const year = await getEffectiveReportingYear();
  const params = parseStatementQuery(q, year);
  const ownerWord = singular(labels.client);
  const propertyWord = singular(labels.project);
  const GROUP_LABEL = { project: propertyWord, account: "Account", month: "Month" } as const;

  const [owners, projects, accounts] = await Promise.all([listCustomerOptions(), listProjectOptions(), listAllAccountOptions()]);
  const report = await getClientStatement(params);
  const t = report.totals;

  const qs = new URLSearchParams({ from: params.from, to: params.to, group: params.groupBy });
  if (params.ownerId) qs.set("owner", String(params.ownerId));
  if (params.projectId) qs.set("project", String(params.projectId));
  if (params.accountNo) qs.set("account", String(params.accountNo));
  // the quarter and whole-year buttons keep the owner / property chosen
  const keep = `${params.ownerId ? `&owner=${params.ownerId}` : ""}${params.projectId ? `&project=${params.projectId}` : ""}${params.accountNo ? `&account=${params.accountNo}` : ""}&group=${params.groupBy}`;
  const quarterLink = (qn: number) => {
    const start = `${year}-${String((qn - 1) * 3 + 1).padStart(2, "0")}-01`;
    const end = new Date(Date.UTC(year, qn * 3, 0)).toISOString().slice(0, 10);
    return `/statement?from=${start}&to=${end}${keep}`;
  };
  const chosenProperty = params.projectId ? projects.find((p) => p.id === params.projectId) : undefined;
  const chosenOwner = params.ownerId ? owners.find((o) => o.id === params.ownerId) : undefined;
  const ownerMoney = Math.abs(t.topUps) > 0.004 || Math.abs(t.withdrawals) > 0.004;

  return (
    <div className="flex flex-col gap-6 print:gap-1.5">
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-primary">Statement of Account</h1>
          {chosenOwner && <p className="text-lg font-semibold text-neutral-800">{chosenOwner.name}</p>}
          {chosenProperty && (
            <p className="text-lg font-semibold text-neutral-800">
              {chosenProperty.name}
              {chosenProperty.property_no && <span className="ml-2 font-mono text-sm font-medium text-neutral-500">{chosenProperty.property_no}</span>}
            </p>
          )}
          <p className="text-sm text-neutral-600">
            {formatDate(params.from)} to {formatDate(params.to)}
          </p>
        </div>
        <div className="flex flex-col items-end gap-3">
          <div className="flex items-center gap-3 print:hidden">
            <PrintButton />
          </div>
          <table className="text-sm">
            <tbody>
              <tr>
                <td className="py-0.5 pr-6 font-semibold">Opening balance</td>
                <td className="py-0.5 text-right font-semibold">{fmt(report.broughtForward)}</td>
              </tr>
              <tr>
                <td className="py-0.5 pr-6 text-neutral-700">+ Income</td>
                <td className="py-0.5 text-right">{fmt(t.income)}</td>
              </tr>
              {ownerMoney && (
                <tr>
                  <td className="py-0.5 pr-6 text-neutral-700">+ Owner top-ups</td>
                  <td className="py-0.5 text-right">{fmt(t.topUps)}</td>
                </tr>
              )}
              <tr>
                <td className="py-0.5 pr-6 text-neutral-700">− Expenses</td>
                <td className="py-0.5 text-right">{fmt(t.expenses)}</td>
              </tr>
              {ownerMoney && (
                <tr>
                  <td className="py-0.5 pr-6 text-neutral-700">− Owner withdrawals</td>
                  <td className="py-0.5 text-right">{fmt(t.withdrawals)}</td>
                </tr>
              )}
              <tr className="border-t-2 border-primary">
                <td className="py-1 pr-6 font-semibold">Closing balance</td>
                <td className={`py-1 text-right text-base font-semibold ${report.closing < 0 ? "text-credit" : "text-primary"}`}>{fmt(report.closing)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <span className="text-xs text-neutral-500">{year}:</span>
        {[1, 2, 3, 4].map((n) => (
          <Link key={n} href={quarterLink(n)} className="rounded-md border border-line bg-surface px-2 py-1 text-xs hover:bg-background">
            Q{n}
          </Link>
        ))}
        <Link href={`/statement?from=${year}-01-01&to=${year}-12-31${keep}`} className="rounded-md border border-line bg-surface px-2 py-1 text-xs hover:bg-background">
          Whole year
        </Link>
      </div>

      <form method="get" className="grid grid-cols-2 gap-3 rounded-lg border border-line bg-surface p-4 md:grid-cols-6 print:hidden">
        <Field label="From">
          <input type="date" name="from" defaultValue={params.from} className="input" />
        </Field>
        <Field label="To">
          <input type="date" name="to" defaultValue={params.to} className="input" />
        </Field>
        <Field label={ownerWord}>
          <select name="owner" defaultValue={params.ownerId ?? ""} className="input">
            <option value="">All</option>
            {owners.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={propertyWord}>
          <select name="project" defaultValue={params.projectId ?? ""} className="input">
            <option value="">All</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} - {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Account">
          <select name="account" defaultValue={params.accountNo ?? ""} className="input">
            <option value="">All</option>
            {accounts.map((a) => (
              <option key={a.account_no} value={a.account_no}>
                {a.account_no} {a.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Summarise by">
          <select name="group" defaultValue={params.groupBy} className="input">
            {(Object.keys(GROUP_LABEL) as (keyof typeof GROUP_LABEL)[]).map((g) => (
              <option key={g} value={g}>
                {GROUP_LABEL[g]}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex items-end">
          <button type="submit" className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-dark">
            Show
          </button>
        </div>
      </form>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4 print:grid-cols-4 print:gap-2">
        <Stat label="Transactions" value={String(t.count)} />
        <Stat label={tx("Income (incl. IVA)")} value={fmt(t.income)} />
        <Stat label={tx("Expenses (incl. IVA)")} value={fmt(t.expenses)} />
        <Stat label="Owner top-ups" value={fmt(t.topUps)} />
      </div>

      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-primary print:mt-3 print:text-base">{GROUP_LABEL[params.groupBy]}</h2>
        <div className="flex gap-4 text-sm print:hidden">
          <a href={`/statement/export?${qs.toString()}&view=summary`} className="text-primary hover:underline">
            Export summary (CSV)
          </a>
          <a href={`/statement/export?${qs.toString()}&view=documents`} className="text-primary hover:underline">
            Export transactions (CSV)
          </a>
        </div>
      </div>
      <div className="stmt-table overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line bg-background text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
              <th className="px-4 py-2" />
              <th className="px-4 py-2 text-right">Transactions</th>
              <th className="px-4 py-2 text-right">Income</th>
              <th className="px-4 py-2 text-right">Top-ups</th>
              <th className="px-4 py-2 text-right">Expenses</th>
              <th className="px-4 py-2 text-right">Withdrawals</th>
              <th className="px-4 py-2 text-right">Result</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {report.groups.map((g) => (
              <tr key={g.label}>
                <td className="px-4 py-1.5">{g.label}</td>
                <td className="px-4 py-1.5 text-right">{g.count}</td>
                <td className="px-4 py-1.5 text-right">{fmt(g.income)}</td>
                <td className="px-4 py-1.5 text-right">{fmt(g.topUps)}</td>
                <td className="px-4 py-1.5 text-right">{fmt(g.expenses)}</td>
                <td className="px-4 py-1.5 text-right">{fmt(g.withdrawals)}</td>
                <td className="px-4 py-1.5 text-right font-medium">{fmt(g.balance)}</td>
              </tr>
            ))}
            {report.groups.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-6 text-center text-neutral-500">
                  Nothing matches these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <h2 className="text-lg font-semibold text-primary print:mt-3 print:text-base">Transactions</h2>
      <div className="stmt-table overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full min-w-[60rem] text-sm">
          <thead>
            <tr className="border-b border-line bg-background text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
              <th className="px-4 py-2">Date</th>
              <th className="px-4 py-2">Number</th>
              <th className="px-4 py-2">Type</th>
              <th className="px-4 py-2">{propertyWord} ID</th>
              <th className="px-4 py-2">Supplier / description</th>
              <th className="px-4 py-2 text-right">Net</th>
              <th className="px-4 py-2 text-right">{tx("IVA")}</th>
              <th className="px-4 py-2 text-right">Total</th>
              <th className="px-4 py-2 text-right" title="Of the whole invoice">
                Outstanding
              </th>
              <th className="px-4 py-2 text-right">Balance</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            <tr className="text-neutral-600">
              <td className="px-4 py-1.5 italic" colSpan={9}>
                Balance brought forward
              </td>
              <td className="px-4 py-1.5 text-right">{fmt(report.broughtForward)}</td>
            </tr>
            {report.rows.map((r) => (
              <tr key={r.key} className="align-top hover:bg-background">
                <td className="whitespace-nowrap px-4 py-1.5">{formatDate(r.date)}</td>
                <td className="px-4 py-1.5">{r.number}</td>
                <td className="px-4 py-1.5 text-neutral-600">{r.typeLabel}</td>
                <td className="px-4 py-1.5">{r.property}</td>
                <td className="px-4 py-1.5 text-neutral-600">{r.name}</td>
                <td className="whitespace-nowrap px-4 py-1.5 text-right">{fmt(r.sNet)}</td>
                <td className="whitespace-nowrap px-4 py-1.5 text-right">{fmt(r.sVat)}</td>
                <td className="whitespace-nowrap px-4 py-1.5 text-right">{fmt(r.sGross)}</td>
                <td className={`whitespace-nowrap px-4 py-1.5 text-right ${r.outstanding != null && r.outstanding >= 0.005 ? "text-credit" : "text-neutral-400"}`}>
                  {r.outstanding == null ? "" : r.outstanding >= 0.005 ? fmt(r.outstanding) : "paid"}
                </td>
                <td className={`whitespace-nowrap px-4 py-1.5 text-right font-medium ${r.balance < 0 ? "text-credit" : ""}`}>{fmt(r.balance)}</td>
              </tr>
            ))}
            {report.rows.length === 0 && (
              <tr>
                <td colSpan={10} className="px-4 py-6 text-center text-neutral-500">
                  No transactions in this period.
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-primary font-semibold">
              <td className="px-4 py-2" colSpan={5}>
                Total / closing balance
              </td>
              <td className="px-4 py-2 text-right">{fmt(t.net)}</td>
              <td className="px-4 py-2 text-right">{fmt(t.vat)}</td>
              <td className="px-4 py-2 text-right">{fmt(t.gross)}</td>
              <td className="px-4 py-2 text-right">{fmt(t.outstanding)}</td>
              <td className={`px-4 py-2 text-right ${report.closing < 0 ? "text-credit" : ""}`}>{fmt(report.closing)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {report.topUp && (
        <div className={`break-inside-avoid rounded-lg border p-4 text-sm print:mt-[42px] ${report.topUp.needed > 0 ? "border-credit" : "border-line"}`}>
          <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Account top-up</div>
          <p className={`mt-1 ${report.topUp.needed > 0 ? "text-base font-semibold text-credit" : "text-neutral-700"}`}>
            {report.topUp.needed > 0
              ? `Amount required to top up the account: € ${fmt(report.topUp.needed)} (minimum balance € ${fmt(report.topUp.minimum)})`
              : `The account is above its minimum balance of € ${fmt(report.topUp.minimum)}. No top-up is needed.`}
          </p>
          {report.topUp.needed > 0 && (report.topUp.pay.iban || report.topUp.pay.bank) && (
            <div className="mt-3 text-neutral-700">
              {report.topUp.pay.bank && <div>Bank: {report.topUp.pay.bank}</div>}
              {report.topUp.pay.company && <div>Name: {report.topUp.pay.company}</div>}
              {report.topUp.pay.iban && <div>IBAN: {report.topUp.pay.iban}</div>}
              {report.topUp.pay.bic && <div>BIC / SWIFT: {report.topUp.pay.bic}</div>}
              <div className="text-xs text-neutral-500">Please quote: {report.topUp.propertyNo ?? report.topUp.code}</div>
            </div>
          )}
        </div>
      )}

      <p className="text-xs text-neutral-500 print:hidden">
        Every income and expense document of the period, paid or not, and every entry made straight to the property (owner top-ups, withdrawals, bank fees). Money in is a plus, money out a minus. The balance counts every
        document whether or not it has been paid. Outstanding is for the whole invoice. Proforma invoices are never included.
      </p>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs font-semibold uppercase tracking-wide text-neutral-600">{label}</label>
      {children}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface p-4 print:gap-0 print:px-3 print:py-1.5">
      <span className="text-xs font-semibold uppercase tracking-wide text-neutral-500 print:text-[10px]">{label}</span>
      <span className="text-xl font-semibold text-primary print:text-base">{value}</span>
    </div>
  );
}
