import { requireSession } from "@/lib/auth";
import { autofillEnabled } from "@/lib/autofill-config";
import { currentCompanySlug } from "@/lib/current-company";
import DocumentInbox from "@/components/DocumentInbox";

export const dynamic = "force-dynamic";

export default async function DocumentsPage() {
  await requireSession();
  const slug = (await currentCompanySlug()) ?? "default";
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold text-primary">Documents</h1>
        <p className="text-sm text-neutral-600">Drop bills, tax notices, sales invoices and wage receipts here to have the forms filled in for you to check.</p>
      </div>
      <DocumentInbox enabled={autofillEnabled()} slug={slug} />
    </div>
  );
}
