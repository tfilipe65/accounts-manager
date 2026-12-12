"use client";

// "Autofill this document": drop a PDF or photo here and the form is filled in for review. Used on the new-expense page
// (supplier bills and tax notices), the new-invoice page (sales invoices) and an employee's payroll (wage receipts).
// Nothing is saved by this panel. The reading itself happens on the server (app/api/autofill).

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { loadDraft, markOpened } from "@/lib/autofill-drafts";
import type { AutofillResult, DocKind } from "@/lib/doc-types";

const WHAT: Record<DocKind, string> = {
  expense: "supplier's bill, or a tax notice (IVA, IRC, Social Security, IRS)",
  sales: "sales invoice",
  payslip: "wage receipt",
};

export default function DocAutofill<K extends DocKind>({
  kind,
  enabled,
  onResult,
  title = "Autofill from a document",
}: {
  kind: K;
  enabled: boolean;
  /** Return a sentence to show instead of the usual "filled in" note (for example when the document is for someone else). */
  onResult: (r: Extract<AutofillResult, { kind: K }>) => string | void;
  title?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [done, setDone] = useState<{ note: string; warnings: string[] } | null>(null);
  const pick = useRef<HTMLInputElement>(null);
  const snap = useRef<HTMLInputElement>(null);

  // Opened from the Documents page (?draft=...): fill the form from what was already read there.
  const applied = useRef(false);
  useEffect(() => {
    if (!enabled) return;
    const t = setTimeout(() => {
      if (applied.current) return;
      const id = new URLSearchParams(window.location.search).get("draft");
      if (!id) return;
      applied.current = true;
      const d = loadDraft(id);
      if (!d) {
        setError("That document is no longer in the list. Drop the file on the Documents page again.");
        return;
      }
      if (d.result.kind !== kind) {
        setError("That document belongs on a different form. Open it again from the Documents page.");
        return;
      }
      const result = d.result as Extract<AutofillResult, { kind: K }>;
      const note = onResult(result);
      markOpened(id);
      setDone({ note: note || `Filled in from ${d.name}. Please check every field below before saving.`, warnings: result.warnings ?? [] });
    }, 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);

  async function send(file: File | undefined) {
    if (!file || busy) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const fd = new FormData();
      fd.set("file", file);
      fd.set("kind", kind);
      const res = await fetch("/api/autofill", { method: "POST", body: fd });
      const body = (await res.json().catch(() => ({}))) as Partial<AutofillResult> & { error?: string };
      if (!res.ok || body.error) throw new Error(body.error || "Could not read that document.");
      const result = body as Extract<AutofillResult, { kind: K }>;
      const note = onResult(result);
      setDone({ note: note || `Filled in from ${file.name}. Please check every field below before saving.`, warnings: result.warnings ?? [] });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read that document.");
    } finally {
      setBusy(false);
      if (pick.current) pick.current.value = "";
      if (snap.current) snap.current.value = "";
    }
  }

  return (
    <section
      onDragOver={(e) => {
        if (!enabled) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (enabled) void send(e.dataTransfer.files[0]);
      }}
      className={`rounded-lg border border-dashed p-4 text-sm ${over ? "border-primary bg-background" : "border-line"} ${enabled ? "" : "opacity-70"}`}
    >
      <h2 className="mb-1 text-sm font-semibold text-primary">{title}</h2>
      {!enabled ? (
        <p className="text-neutral-600">Not switched on yet. The administrator needs to add the autofill key (see .env.local.example).</p>
      ) : (
        <>
          <p className="text-neutral-600">
            Drag and drop a {WHAT[kind]} here, or choose one. PDF, PNG, JPEG or WEBP, up to 10 MB. It only fills the form: you check it and save.{" "}
            <Link href="/documents" className="text-primary underline">
              Several files? Use the Documents page.
            </Link>
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => pick.current?.click()} className="rounded-md border border-line px-3 py-1.5 font-medium hover:bg-background disabled:opacity-60">
              Select file
            </button>
            <button type="button" disabled={busy} onClick={() => snap.current?.click()} className="rounded-md border border-line px-3 py-1.5 font-medium hover:bg-background disabled:opacity-60">
              Snap photo
            </button>
            <input ref={pick} type="file" accept="application/pdf,image/png,image/jpeg,image/webp" hidden onChange={(e) => void send(e.target.files?.[0])} />
            <input ref={snap} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void send(e.target.files?.[0])} />
          </div>
          {busy && <p className="mt-3 text-neutral-600">Reading the document… this takes a few seconds.</p>}
          {error && <p className="mt-3 text-red-700">{error}</p>}
          {done && (
            <div className="mt-3">
              <p className="text-green-800">{done.note}</p>
              {done.warnings.length > 0 && (
                <ul className="mt-1 list-disc pl-5 text-amber-800">
                  {done.warnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
