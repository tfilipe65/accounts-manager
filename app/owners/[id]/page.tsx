import Link from "next/link";
import { notFound } from "next/navigation";
import { getOwnerStatement } from "@/lib/actions/property-actions";
import { formatDate, formatMoney as fmt } from "@/lib/formatters";
import PrintButton from "@/components/PrintButton";

export const dynamic = "force-dynamic";

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const valid = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export default async function OwnerStatementPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ from?: string; to?: string }> }) {
  const { id } = await params;
  const q = await searchParams;
  // default: the current month
  const now = new Date();
  const from = valid(q.from) ? q.from! : iso(new Date(now.getFullYear(), now.getMonth(), 1));
  const to = valid(q.to) ? q.to! : iso(new Date(now.getFullYear(), now.getMonth() + 1, 0));
  const s = await getOwnerStatement(Number(id), from, to);
  if (!s) notFound();
  const { property: p } = s;
  const month = (offset: number) => {
    const first = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    return { from: iso(first), to: iso(new Date(first.getFullYear(), first.getMonth() + 1, 0)) };
  };
  const prev = month(-1);
  const thisMonth = month(0);
  const year = { from: `${now.getFullYear()}-01-01`, to: `${now.getFullYear()}-12-31` };
  const link = (r: { from: string; to: string }) => `/owners/${p.id}?from=${r.from}&to=${r.to}`;

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
        <Link href="/owners" className="text-sm text-primary hover:underline">&larr; All owners&apos; accounts</Link>
        <div className="flex flex-wrap items-center gap-3">
          <form className="flex items-center gap-2 text-sm">
            <input type="date" name="from" defaultValue={s.from} className="input" />
            <span className="text-neutral-500">to</span>
            <input type="date" name="to" defaultValue={s.to} className="input" />
            <button className="rounded-md border border-line bg-surface px-3 py-1.5 font-medium text-primary hover:bg-background">Show</button>
          </form>
          <Link href={link(thisMonth)} className="text-sm text-primary hover:underline">This month</Link>
          <Link href={link(prev)} className="text-sm text-primary hover:underline">Last month</Link>
          <Link href={link(year)} className="text-sm text-primary hover:underline">This year</Link>
          <PrintButton />
        </div>
      </div>

      <div className="rounded-lg border border-line bg-surface p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-primary">Statement of account</h1>
            <p className="text-sm text-neutral-600">{formatDate(s.from)} to {formatDate(s.to)}</p>
          </div>
          <div className="text-right text-sm">
            <div className="text-base font-semibold">{p.name}</div>
            <div className="text-neutral-600">{p.propertyNo ? `Property ID ${p.propertyNo} · ` : ""}{p.code}</div>
            <div className="text-neutral-600">Owner: {p.owner ?? "—"}</div>
          </div>
        </div>

        <table className="mt-4 w-full max-w-md text-sm">
          <tbody className="divide-y divide-line">
            <tr><td className="py-1.5 font-semibold">Opening balance</td><td className="py-1.5 text-right font-semibold">{fmt(s.broughtForward)}</td></tr>
            <tr><td className="py-1.5 pl-4 text-neutral-700">+ Income (rent and bookings received)</td><td className="py-1.5 text-right">{fmt(s.income)}</td></tr>
            <tr><td className="py-1.5 pl-4 text-neutral-700">+ Owner top-ups</td><td className="py-1.5 text-right">{fmt(s.topUps)}</td></tr>
            <tr><td className="py-1.5 pl-4 text-neutral-700">− Expenses</td><td className="py-1.5 text-right">{fmt(s.expenses)}</td></tr>
            <tr><td className="py-1.5 pl-4 text-neutral-700">− Owner withdrawals</td><td className="py-1.5 text-right">{fmt(s.withdrawals)}</td></tr>
            <tr className="border-t-2 border-primary"><td className="py-1.5 font-semibold">Closing balance</td><td className={`py-1.5 text-right text-base font-semibold ${s.closing < 0 ? "text-credit" : "text-primary"}`}>{fmt(s.closing)}</td></tr>
          </tbody>
        </table>

        <table className="mt-5 w-full text-sm">
          <thead>
            <tr className="border-b border-line text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
              <th className="py-2 pr-3">Date</th>
              <th className="py-2 pr-3">Invoice</th>
              <th className="py-2 pr-3">Description</th>
              <th className="py-2 pr-3">Payee / from</th>
              <th className="py-2 pr-3 text-right">In (+)</th>
              <th className="py-2 pr-3 text-right">Out (−)</th>
              <th className="py-2 text-right">Balance</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            <tr className="text-neutral-600">
              <td className="py-1.5 pr-3" />
              <td className="py-1.5 pr-3" />
              <td className="py-1.5 pr-3 italic" colSpan={4}>Balance brought forward</td>
              <td className="py-1.5 text-right">{fmt(s.broughtForward)}</td>
            </tr>
            {s.lines.map((l) => (
              <tr key={l.id} className="align-top">
                <td className="whitespace-nowrap py-1.5 pr-3">{formatDate(l.date)}</td>
                <td className="whitespace-nowrap py-1.5 pr-3 text-neutral-600">{l.ref}</td>
                <td className="py-1.5 pr-3">{l.description}</td>
                <td className="py-1.5 pr-3 text-neutral-600">{l.payee}</td>
                <td className="whitespace-nowrap py-1.5 pr-3 text-right">{l.inn ? fmt(l.inn) : ""}</td>
                <td className="whitespace-nowrap py-1.5 pr-3 text-right">{l.out ? fmt(l.out) : ""}</td>
                <td className={`whitespace-nowrap py-1.5 text-right ${l.balance < 0 ? "text-credit" : ""}`}>{fmt(l.balance)}</td>
              </tr>
            ))}
            {s.lines.length === 0 && (
              <tr><td colSpan={7} className="py-4 text-center text-neutral-500">No movements in this period.</td></tr>
            )}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-primary font-semibold">
              <td className="py-2 pr-3" colSpan={4}>Closing balance</td>
              <td className="py-2 pr-3 text-right">{fmt(s.totalIn)}</td>
              <td className="py-2 pr-3 text-right">{fmt(s.totalOut)}</td>
              <td className="py-2 text-right">{fmt(s.closing)}</td>
            </tr>
          </tfoot>
        </table>

        <div className="mt-5 text-sm">
          {p.minimum != null && (
            <p className={s.topUpNeeded > 0 ? "font-semibold text-credit" : "text-neutral-600"}>
              {s.topUpNeeded > 0
                ? `Amount required to top up the account: € ${fmt(s.topUpNeeded)} (minimum balance € ${fmt(p.minimum)})`
                : `The account is above its minimum balance of € ${fmt(p.minimum)}.`}
            </p>
          )}
          {(s.pay.iban || s.pay.bank) && (
            <div className="mt-3 text-neutral-700">
              <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500">To top up, please pay to</div>
              {s.pay.bank && <div>Bank: {s.pay.bank}</div>}
              {s.pay.company && <div>Name: {s.pay.company}</div>}
              {s.pay.iban && <div>IBAN: {s.pay.iban}</div>}
              {s.pay.bic && <div>BIC / SWIFT: {s.pay.bic}</div>}
              <div className="text-xs text-neutral-500">Please quote: {p.propertyNo ?? p.code}</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
