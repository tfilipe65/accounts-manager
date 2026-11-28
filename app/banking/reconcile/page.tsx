import Link from "next/link";
import { listBankAccounts } from "@/lib/actions/banking-actions";
import { listAccountOptions } from "@/lib/actions/reference-actions";
import { getClosedThroughYear } from "@/lib/year-close";
import StatementReconcile from "@/components/StatementReconcile";

export const dynamic = "force-dynamic";

export default async function ReconcilePage({ searchParams }: { searchParams: Promise<{ account?: string }> }) {
  const { account } = await searchParams;
  const banks = (await listBankAccounts(undefined, true)).filter((b) => b.active);
  const bank = banks.find((b) => b.key === account) ?? banks[0];
  if (!bank) {
    return (
      <div className="flex flex-col gap-3">
        <h1 className="text-2xl font-semibold text-primary">Reconcile with a bank statement</h1>
        <p className="text-sm text-neutral-600">There is no open bank account yet.</p>
      </div>
    );
  }
  const [accounts, closedThroughYear] = await Promise.all([listAccountOptions(), getClosedThroughYear()]);

  return (
    <div className="flex flex-col gap-5">
      <div>
        <Link href={`/banking?account=${bank.key}`} className="text-sm text-primary hover:underline">
          &larr; Banks &amp; Cash
        </Link>
        <h1 className="text-2xl font-semibold text-primary">Reconcile with a bank statement</h1>
      </div>
      <div className="flex flex-wrap gap-2">
        {banks.map((b) => (
          <Link
            key={b.id}
            href={`/banking/reconcile?account=${b.key}`}
            className={`rounded-md border px-3 py-1.5 text-sm ${b.id === bank.id ? "border-primary bg-primary text-white" : "border-line bg-surface hover:bg-background"}`}
          >
            {b.name}
          </Link>
        ))}
      </div>
      <StatementReconcile key={bank.id} bank={{ id: bank.id, key: bank.key, name: bank.name }} accounts={accounts} closedThroughYear={closedThroughYear} />
    </div>
  );
}
