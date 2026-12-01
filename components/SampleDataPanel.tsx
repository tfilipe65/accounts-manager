"use client";

import { useActionState } from "react";
import { loadSampleDataAction, startFreshAction } from "@/lib/actions/sample-data-actions";
import { useTx } from "@/components/TaxLabel";
import StartFreshForm from "@/components/StartFreshForm";
import FreshDone from "@/components/FreshDone";

type Result = { error?: string; success?: boolean; message?: string; file?: string } | undefined;

export default function SampleDataPanel({ companyName }: { companyName: string }) {
  const tx = useTx();
  const [load, loadAction, loadPending] = useActionState(loadSampleDataAction, undefined as Result);
  const [fresh, freshAction, freshPending] = useActionState(startFreshAction, undefined as Result);
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-6">
      <p className="text-sm text-neutral-600">
        {tx(`To see ${companyName} working like a real business, load made-up sample data: clients, suppliers, staff, invoices raised and paid (some late), purchases, wages, IVA, transfers and petty cash from last January to today. When you are ready to use the app for real, start fresh. Both keep a backup first.`)}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <form action={loadAction}>
          <button type="submit" disabled={loadPending} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-dark disabled:opacity-60">
            {loadPending ? "Loading…" : "Load sample data"}
          </button>
        </form>
      </div>
      <StartFreshForm
        action={freshAction}
        pending={freshPending}
        word={companyName}
        buttonLabel="Start fresh (delete all data)"
        warning={`Start fresh deletes ALL entries and master data in ${companyName}: clients, suppliers, staff, invoices, bank entries, properties. The chart of accounts, settings, bank accounts and logins stay. A backup is made first.`}
      />
      {load?.error && <p className="text-sm text-red-700">{load.error}</p>}
      {load?.success && <p className="text-sm text-green-700">{load.message}</p>}
      {fresh?.error && <p className="text-sm text-red-700">{fresh.error}</p>}
      {fresh?.success && (fresh.file ? <FreshDone file={fresh.file} /> : <p className="text-sm text-green-700">{fresh.message}</p>)}
    </div>
  );
}
