import { safeReturn } from "@/lib/return-to";
import { notFound } from "next/navigation";
import ExpenseForm from "@/components/ExpenseForm";
import { updateExpenseFormAction } from "@/lib/actions/expense-form-actions";
import { getPurchaseInvoiceForEdit, listPurchaseInvoicesForCredit } from "@/lib/actions/expense-actions";
import { listSupplierOptions, listExpenseAccountOptions, listProjectOptions } from "@/lib/actions/reference-actions";
import { getClosedThroughYear } from "@/lib/year-close";

export default async function EditExpensePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ next?: string }> }) {
  const returnTo = safeReturn((await searchParams).next);
  const { id } = await params;
  const invoiceId = Number(id);
  const invoice = await getPurchaseInvoiceForEdit(invoiceId);
  if (!invoice) notFound();
  // the accounts the invoice already uses stay in the list, even if they would not be offered on a new one
  const [suppliers, accounts, projects, closedThroughYear, creditTargets] = await Promise.all([
    listSupplierOptions(),
    listExpenseAccountOptions(invoice.lines.map((l) => l.account_no)),
    listProjectOptions(),
    getClosedThroughYear(),
    listPurchaseInvoicesForCredit(invoice.credit_for_invoice_id),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-semibold text-primary">Edit invoice {invoice.invoice_number}</h1>
      <div className="rounded-lg border border-line bg-surface p-6">
        <ExpenseForm
          suppliers={suppliers}
          accounts={accounts}
          projects={projects}
          initial={invoice}
          action={updateExpenseFormAction.bind(null, invoiceId, returnTo)}
          closedThroughYear={closedThroughYear}
          creditTargets={creditTargets}
        />
      </div>
    </div>
  );
}
