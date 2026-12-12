"use client";

// The Documents page: drag any number of files from a Windows Explorer folder into the box. Each one is read (the reader
// works out whether it is a supplier bill, a tax notice, a sales invoice or a wage receipt) and added to the list below.
// Open a line to see the form filled in, check it and press Save. Nothing is booked from here.

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { loadDraft, loadInbox, markOpened, newId, removeDraft, saveDraft, saveInbox, type InboxItem } from "@/lib/autofill-drafts";
import type { AutofillResult } from "@/lib/doc-types";

const TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp"];
const MAX_BYTES = 10 * 1024 * 1024;
const PARALLEL = 3;

const KIND_LABEL = { expense: "Supplier bill", sales: "Sales invoice", payslip: "Wage receipt" } as const;
const money = (n: number | null | undefined) => (n == null ? "" : n.toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

function describe(r: AutofillResult) {
  if (r.kind === "expense") {
    const tax = r.doc.tax_kind != null;
    return {
      label: tax ? "Tax notice" : r.doc.doc_type === "Credit Note" ? "Supplier credit note" : KIND_LABEL.expense,
      party: r.doc.supplier_name,
      known: r.supplier_id != null,
      unknownNote: "not in your suppliers: you will pick or add one",
      number: r.invoice_number ?? r.doc.invoice_number,
      date: r.doc.date,
      total: r.doc.total_inc_vat,
      href: (id: string) => `/expense/new?draft=${id}`,
    };
  }
  if (r.kind === "sales") {
    return {
      label: r.doc.doc_type === "Invoice" ? KIND_LABEL.sales : `Sales ${r.doc.doc_type.toLowerCase()}`,
      party: r.doc.customer_name,
      known: r.customer_id != null,
      unknownNote: "not in your clients: you will pick or add one",
      number: r.doc.invoice_number,
      date: r.doc.date,
      total: r.doc.total_inc_vat,
      href: (id: string) => `/income/new?draft=${id}`,
    };
  }
  return {
    label: KIND_LABEL.payslip,
    party: r.employee_name ?? r.doc.employee_name,
    known: r.employee_id != null,
    unknownNote: "no matching employee: add them under Employees first",
    number: null,
    date: r.doc.date,
    total: r.doc.net_pay,
    href: (id: string) => (r.employee_id != null ? `/employees/${r.employee_id}?draft=${id}` : null),
  };
}

export default function DocumentInbox({ enabled, slug }: { enabled: boolean; slug: string }) {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [over, setOver] = useState(false);
  const [skipped, setSkipped] = useState<string[]>([]);
  const pick = useRef<HTMLInputElement>(null);
  const [, bump] = useState(0); // re-render after a draft was marked opened

  useEffect(() => {
    // read after the page has loaded (the list lives in this browser, so the server cannot render it)
    const t = setTimeout(() => {
      setItems(loadInbox(slug));
      setLoaded(true);
    }, 0);
    return () => clearTimeout(t);
  }, [slug]);
  useEffect(() => {
    if (loaded) saveInbox(slug, items);
  }, [items, loaded, slug]);
  // coming back from a form: refresh which ones were opened
  useEffect(() => {
    const on = () => bump((n) => n + 1);
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, []);

  const patch = useCallback((id: string, p: Partial<InboxItem>) => setItems((cur) => cur.map((i) => (i.id === id ? { ...i, ...p } : i))), []);

  async function readOne(file: File, id: string) {
    try {
      const fd = new FormData();
      fd.set("file", file);
      fd.set("kind", "auto");
      const res = await fetch("/api/autofill", { method: "POST", body: fd });
      const body = (await res.json().catch(() => ({}))) as Partial<AutofillResult> & { error?: string };
      if (!res.ok || body.error || !body.kind) throw new Error(body.error || "Could not read that document.");
      saveDraft({ id, name: file.name, at: Date.now(), result: body as AutofillResult });
      patch(id, { status: "ready" });
    } catch (e) {
      patch(id, { status: "error", error: e instanceof Error ? e.message : "Could not read that document." });
    }
  }

  function add(list: File[]) {
    const bad: string[] = [];
    const todo: { file: File; id: string }[] = [];
    const fresh: InboxItem[] = [];
    for (const f of list) {
      if (!TYPES.includes(f.type)) {
        bad.push(`${f.name}: ${/heic|heif/i.test(f.type) || /\.(heic|heif)$/i.test(f.name) ? "HEIC photos are not supported, use JPEG or PDF" : f.size === 0 && f.type === "" ? "a folder? drop the files inside it" : "only PDF, PNG, JPEG or WEBP"}`);
        continue;
      }
      if (f.size > MAX_BYTES) {
        bad.push(`${f.name}: over 10 MB`);
        continue;
      }
      if (items.some((i) => i.name === f.name && i.size === f.size) || fresh.some((i) => i.name === f.name && i.size === f.size)) {
        bad.push(`${f.name}: already in the list`);
        continue;
      }
      const id = newId();
      fresh.push({ id, name: f.name, size: f.size, at: Date.now(), status: "reading" });
      todo.push({ file: f, id });
    }
    setSkipped(bad);
    if (!fresh.length) return;
    setItems((cur) => [...fresh.reverse(), ...cur]);
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const t = todo[next++];
        await readOne(t.file, t.id);
      }
    };
    void Promise.all(Array.from({ length: Math.min(PARALLEL, todo.length) }, worker));
  }

  function remove(id: string) {
    removeDraft(id);
    setItems((cur) => cur.filter((i) => i.id !== id));
  }
  function clear(onlyDone: boolean) {
    setItems((cur) => {
      const keep = cur.filter((i) => (onlyDone ? !(i.status === "ready" && loadDraft(i.id)?.openedAt) && i.status !== "error" : i.status === "reading"));
      cur.filter((i) => !keep.includes(i)).forEach((i) => removeDraft(i.id));
      return keep;
    });
  }

  if (!enabled) {
    return (
      <div className="rounded-lg border border-dashed border-line p-6 text-sm text-neutral-600">
        Autofill is not switched on yet. An administrator can add the key under Settings → Autofill.
      </div>
    );
  }

  const reading = items.filter((i) => i.status === "reading").length;

  return (
    <div className="flex flex-col gap-6">
      <section
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          add(Array.from(e.dataTransfer.files));
        }}
        className={`flex flex-col items-center gap-3 rounded-lg border-2 border-dashed px-6 py-12 text-center ${over ? "border-primary bg-background" : "border-line bg-surface"}`}
      >
        <p className="text-lg font-semibold text-primary">Drop your files here</p>
        <p className="max-w-xl text-sm text-neutral-600">
          Select as many as you like in a Windows folder and drag them in: supplier bills, tax notices, sales invoices, wage receipts (PDF, PNG, JPEG or WEBP, up to 10 MB each).
          The app works out what each one is. Nothing is booked until you open it, check it and press Save.
        </p>
        <button type="button" onClick={() => pick.current?.click()} className="rounded-md border border-line bg-background px-4 py-2 text-sm font-medium hover:bg-surface">
          Or choose files…
        </button>
        <input
          ref={pick}
          type="file"
          multiple
          accept="application/pdf,image/png,image/jpeg,image/webp"
          hidden
          onChange={(e) => {
            add(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
        {reading > 0 && <p className="text-sm text-neutral-600">Reading {reading} file{reading === 1 ? "" : "s"}…</p>}
      </section>

      {skipped.length > 0 && (
        <ul className="list-disc pl-5 text-sm text-amber-800">
          {skipped.map((s) => (
            <li key={s}>Skipped {s}</li>
          ))}
        </ul>
      )}

      {items.length > 0 && (
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-lg font-semibold text-primary">Waiting for you ({items.length})</h2>
            <div className="flex gap-4 text-sm">
              <button type="button" onClick={() => clear(true)} className="text-neutral-600 underline">
                Clear the ones already opened
              </button>
              <button type="button" onClick={() => clear(false)} className="text-neutral-600 underline">
                Clear all
              </button>
            </div>
          </div>
          <div className="overflow-hidden rounded-lg border border-line bg-surface">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line bg-background text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
                  <th className="px-4 py-2">File</th>
                  <th className="px-4 py-2">What it is</th>
                  <th className="px-4 py-2">From / to</th>
                  <th className="px-4 py-2">Number</th>
                  <th className="px-4 py-2">Date</th>
                  <th className="px-4 py-2 text-right">Total</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const d = i.status === "ready" ? loadDraft(i.id) : null;
                  const info = d ? describe(d.result) : null;
                  const href = info ? info.href(i.id) : null;
                  return (
                    <tr key={i.id} className="border-b border-line align-top last:border-0">
                      <td className="max-w-56 truncate px-4 py-2" title={i.name}>
                        {i.name}
                      </td>
                      {i.status === "reading" && (
                        <td colSpan={5} className="px-4 py-2 text-neutral-600">
                          Reading…
                        </td>
                      )}
                      {i.status === "error" && (
                        <td colSpan={5} className="px-4 py-2 text-red-700">
                          {i.error}
                        </td>
                      )}
                      {i.status === "ready" && !info && (
                        <td colSpan={5} className="px-4 py-2 text-neutral-600">
                          The result was lost (browser data cleared). Remove it and drop the file again.
                        </td>
                      )}
                      {info && d && (
                        <>
                          <td className="px-4 py-2">{info.label}</td>
                          <td className="px-4 py-2">
                            {info.party ?? <span className="text-neutral-500">?</span>}
                            {!info.known && <div className="text-xs text-amber-800">{info.unknownNote}</div>}
                            {d.result.warnings.map((w) => (
                              <div key={w} className="text-xs text-amber-800">
                                {w}
                              </div>
                            ))}
                          </td>
                          <td className="px-4 py-2">{info.number ?? ""}</td>
                          <td className="px-4 py-2 whitespace-nowrap">{info.date ?? ""}</td>
                          <td className="px-4 py-2 text-right whitespace-nowrap">{money(info.total)}</td>
                        </>
                      )}
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        {href && (
                          <Link href={href} onClick={() => markOpened(i.id)} className="mr-3 rounded-md bg-primary px-3 py-1 text-xs font-medium text-white">
                            {d?.openedAt ? "Open again" : "Open to review"}
                          </Link>
                        )}
                        {d?.openedAt && <span className="mr-3 text-xs text-green-700">opened</span>}
                        <button type="button" onClick={() => remove(i.id)} className="text-xs text-neutral-600 underline">
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-neutral-500">
            This list is kept in this browser only. Opening a line does not save anything: the form is filled in and you press Save yourself. Remove a line once you have saved it.
          </p>
        </section>
      )}
    </div>
  );
}
