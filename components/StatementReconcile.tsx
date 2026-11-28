"use client";

// Reconcile a bank account against an uploaded statement (CSV or Excel). Steps: choose the file, check which column
// is which, then review every statement line: it is matched with an entry already in the App, or added as a new entry
// (a bank charge, a payment never entered), or, for a lump sum, built up from several entries and unpaid invoices
// until the total agrees. Nothing is saved until Accept.

import { useState, useTransition } from "react";
import Link from "next/link";
import AccountSelect from "@/components/AccountSelect";
import VatSelect from "@/components/VatSelect";
import type { AccountOption } from "@/lib/actions/reference-actions";
import { acceptStatement, reviewStatement, type AcceptLine, type NewPart, type PayableInvoice, type ReviewResult } from "@/lib/actions/statement-actions";
import {
  applyMapping,
  closingBalanceOf,
  guessMapping,
  lineHashes,
  parseCsv,
  readXlsx,
  type ColumnMapping,
  type StatementLine,
} from "@/lib/statement-parse";
import { confirmClosedYearWrite } from "@/lib/year-close-client";
import { formatDate, formatMoney as fmt } from "@/lib/formatters";

type Bank = { id: number; key: string; name: string };
type Mode = "match" | "add" | "lump";

type PartDraft = {
  key: number;
  kind: "account" | "sales" | "purchase" | "none";
  account_no: string;
  invoice_id: string;
  vat: number; // 0.23
  note: string;
  amount: string;
};
type RowState = { included: boolean; mode: Mode; matchKey: string; add: PartDraft; entryKeys: string[]; parts: PartDraft[] };

let nextKey = 1;
const blankPart = (over: Partial<PartDraft> = {}): PartDraft => ({ key: nextKey++, kind: "account", account_no: "", invoice_id: "", vat: 0, note: "", amount: "", ...over });
const num = (s: string) => (s.trim() === "" || Number.isNaN(Number(s)) ? 0 : Number(s));
const r2 = (n: number) => Math.round(n * 100) / 100;
const colName = (rows: string[][], headerRow: number, i: number) => {
  const h = headerRow >= 0 ? rows[headerRow]?.[i] : "";
  return `${String.fromCharCode(65 + (i % 26))}${h ? ` · ${h}` : ""}`;
};

async function readRows(file: File): Promise<string[][]> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".xlsx")) return readXlsx(await file.arrayBuffer());
  if (name.endsWith(".xls")) throw new Error("Old .xls files cannot be read. In Excel use Save as, and choose Excel Workbook (.xlsx) or CSV.");
  const buf = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    text = new TextDecoder("windows-1252").decode(buf); // banks often save accented letters this way
  }
  return parseCsv(text);
}

export default function StatementReconcile({ bank, accounts, closedThroughYear }: { bank: Bank; accounts: AccountOption[]; closedThroughYear: number | null }) {
  const [step, setStep] = useState<"pick" | "map" | "review" | "done">("pick");
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const [fileName, setFileName] = useState<string | null>(null);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [splitCols, setSplitCols] = useState(false);
  const [lines, setLines] = useState<StatementLine[]>([]);
  const [hashes, setHashes] = useState<string[]>([]);
  const [review, setReview] = useState<ReviewResult | null>(null);
  const [state, setState] = useState<RowState[]>([]);
  const [closing, setClosing] = useState("");
  const [result, setResult] = useState<{ matched: number; created: number } | null>(null);

  const storeKey = `accounts-manager.statement-map.${bank.key}`;

  async function onFile(file: File) {
    setError(null);
    try {
      const r = await readRows(file);
      if (r.length === 0) throw new Error("The file is empty.");
      setFileName(file.name);
      setRows(r);
      let m = guessMapping(r);
      try {
        const saved = JSON.parse(localStorage.getItem(storeKey) ?? "null") as { sig: string; mapping: ColumnMapping } | null;
        if (saved && saved.mapping.headerRow >= 0 && (r[saved.mapping.headerRow] ?? []).join("|") === saved.sig) m = saved.mapping;
      } catch {
        // nothing remembered
      }
      setMapping(m);
      setSplitCols(m.amount < 0 && m.debit >= 0);
      setStep("map");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read that file.");
    }
  }

  const parsed = mapping ? applyMapping(rows, mapping) : [];

  function findMatches() {
    if (!mapping) return;
    setError(null);
    if (parsed.length === 0) return setError("No transactions found with these columns. Check the date, description and amount columns.");
    try {
      if (mapping.headerRow >= 0) localStorage.setItem(storeKey, JSON.stringify({ sig: (rows[mapping.headerRow] ?? []).join("|"), mapping }));
    } catch {
      // not remembered
    }
    const h = lineHashes(parsed);
    startTransition(async () => {
      try {
        const res = await reviewStatement(bank.id, parsed.map((l, i) => ({ date: l.date, description: l.description, amount: l.amount, hash: h[i] })));
        const initial: RowState[] = parsed.map((l, i) => {
          const base: RowState = { included: false, mode: "add", matchKey: "", add: blankPart(), entryKeys: [], parts: [] };
          if (res.matchKey[i]) return { ...base, included: true, mode: "match", matchKey: res.matchKey[i]! };
          const lump = res.lump[i];
          if (lump) {
            const inv = res.invoices.filter((x) => x.kind === lump.kind && lump.invoiceIds.includes(x.id));
            return {
              ...base,
              mode: "lump",
              parts: inv.map((x) => blankPart({ kind: x.kind, invoice_id: String(x.id), amount: String(x.outstanding) })),
            };
          }
          const g = res.guess[i];
          if (g) return { ...base, add: blankPart({ account_no: String(g.account_no), vat: g.vat_perc ?? 0 }) };
          return base;
        });
        setLines(parsed);
        setHashes(h);
        setReview(res);
        setState(initial);
        const closingGuess = closingBalanceOf(parsed);
        setClosing(closingGuess != null ? String(closingGuess) : "");
        setStep("review");
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not check the statement.");
      }
    });
  }

  const patch = (i: number, p: Partial<RowState>) => setState((all) => all.map((s, idx) => (idx === i ? { ...s, ...p } : s)));
  const itemOf = (key: string) => review?.items.find((x) => x.key === key);

  /** What a row would do, and what is wrong with it. */
  function evaluate(i: number): { ok: boolean; problem: string | null; entryIds: number[]; parts: NewPart[] } {
    const l = lines[i];
    const s = state[i];
    if (!l || !s || !review) return { ok: false, problem: null, entryIds: [], parts: [] };
    const sign = l.amount >= 0 ? 1 : -1;
    const toPart = (p: PartDraft, amount: number): NewPart => ({
      kind: p.kind,
      account_no: p.kind === "account" && p.account_no ? Number(p.account_no) : null,
      sales_invoice_id: p.kind === "sales" && p.invoice_id ? Number(p.invoice_id) : null,
      purchase_invoice_id: p.kind === "purchase" && p.invoice_id ? Number(p.invoice_id) : null,
      employee_id: null,
      vat_perc: p.kind === "account" ? p.vat : 0,
      note: p.note.trim() || null,
      amount,
    });
    const partProblem = (p: PartDraft) =>
      p.kind === "account" && !p.account_no ? "Choose an account." : (p.kind === "sales" || p.kind === "purchase") && !p.invoice_id ? "Choose the invoice." : null;

    if (s.mode === "match") {
      const it = itemOf(s.matchKey);
      if (!it) return { ok: false, problem: "Choose the entry it matches.", entryIds: [], parts: [] };
      return { ok: true, problem: null, entryIds: it.ids, parts: [] };
    }
    if (s.mode === "add") {
      const pr = partProblem(s.add);
      return { ok: !pr, problem: pr, entryIds: [], parts: pr ? [] : [toPart(s.add, Math.abs(l.amount))] };
    }
    const entries = s.entryKeys.map((k) => itemOf(k)).filter((x): x is NonNullable<typeof x> => !!x);
    const entriesSum = entries.reduce((t, e) => t + e.amount * sign, 0);
    const partsSum = s.parts.reduce((t, p) => t + num(p.amount), 0);
    const left = r2(Math.abs(l.amount) - entriesSum - partsSum);
    const pr = s.parts.map(partProblem).find((x) => x) ?? (s.parts.some((p) => Math.abs(num(p.amount)) < 0.005) ? "A part has no amount." : null);
    if (entries.length + s.parts.length === 0) return { ok: false, problem: "Add the entries or invoices this payment is made up of.", entryIds: [], parts: [] };
    if (pr) return { ok: false, problem: pr, entryIds: [], parts: [] };
    if (Math.abs(left) >= 0.005) return { ok: false, problem: `Still to place: ${fmt(left)}`, entryIds: [], parts: [] };
    return { ok: true, problem: null, entryIds: entries.flatMap((e) => e.ids), parts: s.parts.map((p) => toPart(p, num(p.amount))) };
  }

  const included = state.map((s, i) => (s.included ? i : -1)).filter((i) => i >= 0);
  const evals = lines.map((_, i) => evaluate(i));
  const needAttention = included.filter((i) => !evals[i].ok).length;
  const includedTotal = r2(included.reduce((t, i) => t + lines[i].amount, 0));
  const reconciledAfter = r2((review?.reconciledBalance ?? 0) + includedTotal);
  const closingNum = closing.trim() === "" ? null : Number(closing);
  const difference = closingNum != null && !Number.isNaN(closingNum) ? r2(closingNum - reconciledAfter) : null;

  function accept() {
    setError(null);
    const payload: AcceptLine[] = included.map((i) => ({
      date: lines[i].date,
      description: lines[i].description,
      amount: lines[i].amount,
      balance: lines[i].balance,
      hash: hashes[i],
      entryIds: evals[i].entryIds,
      parts: evals[i].parts,
    }));
    for (const l of payload) if (l.parts.length > 0 && !confirmClosedYearWrite(l.date, closedThroughYear)) return;
    if (difference != null && Math.abs(difference) >= 0.005 && !window.confirm(`The reconciled balance would be ${fmt(reconciledAfter)} but the statement closes at ${fmt(closingNum!)} (difference ${fmt(difference)}). Accept anyway?`)) return;
    startTransition(async () => {
      const res = await acceptStatement({ bank_account_id: bank.id, filename: fileName, closing_balance: closingNum != null && !Number.isNaN(closingNum) ? closingNum : null, lines: payload });
      if (res.error) setError(res.error);
      else {
        setResult({ matched: res.matched ?? 0, created: res.created ?? 0 });
        setStep("done");
      }
    });
  }

  // ------------------------------------------------------------------ screens

  if (step === "done" && result) {
    return (
      <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-6">
        <h2 className="text-lg font-semibold text-primary">Reconciliation saved</h2>
        <p className="text-sm text-neutral-700">
          {included.length} statement {included.length === 1 ? "line" : "lines"} reconciled: {result.matched} existing {result.matched === 1 ? "entry" : "entries"} ticked and {result.created} new{" "}
          {result.created === 1 ? "entry" : "entries"} added.
        </p>
        <div className="flex gap-3">
          <Link href={`/banking?account=${bank.key}`} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-dark">
            Back to {bank.name}
          </Link>
          <button type="button" onClick={() => location.reload()} className="rounded-md border border-line px-4 py-2 text-sm hover:bg-background">
            Upload another statement
          </button>
        </div>
      </div>
    );
  }

  if (step === "pick") {
    return (
      <div className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6">
        <div>
          <h2 className="text-lg font-semibold text-primary">Upload the bank statement for {bank.name}</h2>
          <p className="mt-1 text-sm text-neutral-600">
            Choose the statement file you download from the bank (CSV or Excel .xlsx). The file is read on this computer. Next you check the columns, then each line is matched with what is
            already in the App.
          </p>
        </div>
        <input
          type="file"
          accept=".csv,.txt,.xlsx"
          onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
          className="block w-full max-w-xl text-sm file:mr-3 file:rounded-md file:border-0 file:bg-primary file:px-4 file:py-2 file:text-sm file:font-semibold file:text-white hover:file:bg-primary-dark"
        />
        {error && <p className="text-sm text-red-700">{error}</p>}
      </div>
    );
  }

  if (step === "map" && mapping) {
    const width = Math.max(0, ...rows.slice(0, 12).map((r) => r.length));
    const cols = Array.from({ length: width }, (_, i) => i);
    const pickCol = (label: string, field: keyof ColumnMapping, optional = false) => (
      <label className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wide text-neutral-600">
        {label}
        <select
          value={mapping[field]}
          onChange={(e) => setMapping({ ...mapping, [field]: Number(e.target.value) })}
          className="input text-sm font-normal normal-case tracking-normal"
        >
          <option value={-1}>{optional ? "(none)" : "Choose…"}</option>
          {cols.map((c) => (
            <option key={c} value={c}>
              {colName(rows, mapping.headerRow, c)}
            </option>
          ))}
        </select>
      </label>
    );
    return (
      <div className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6">
        <div>
          <h2 className="text-lg font-semibold text-primary">Which column is which?</h2>
          <p className="mt-1 text-sm text-neutral-600">
            {fileName}: {rows.length} rows. I picked the columns below; change any that are wrong. Dates are read as day/month/year. The choice is remembered for {bank.name}.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
          <label className="flex flex-col gap-1 text-xs font-semibold uppercase tracking-wide text-neutral-600">
            Header row
            <select value={mapping.headerRow} onChange={(e) => setMapping({ ...mapping, headerRow: Number(e.target.value) })} className="input text-sm font-normal normal-case tracking-normal">
              <option value={-1}>No header row</option>
              {rows.slice(0, 20).map((_, i) => (
                <option key={i} value={i}>
                  Row {i + 1}
                </option>
              ))}
            </select>
          </label>
          {pickCol("Date", "date")}
          {pickCol("Description", "description")}
          {!splitCols ? pickCol("Amount (+ in, − out)", "amount") : <>{pickCol("Money out (debit)", "debit")}{pickCol("Money in (credit)", "credit")}</>}
          {pickCol("Balance (optional)", "balance", true)}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={splitCols}
            onChange={(e) => {
              setSplitCols(e.target.checked);
              setMapping(e.target.checked ? { ...mapping, amount: -1 } : { ...mapping, debit: -1, credit: -1 });
            }}
          />
          Money in and money out are in two separate columns
        </label>

        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-line bg-background text-left font-semibold uppercase tracking-wide text-neutral-600">
                <th className="px-2 py-1.5">#</th>
                {cols.map((c) => (
                  <th key={c} className="px-2 py-1.5">
                    {colName(rows, mapping.headerRow, c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.slice(0, 10).map((r, i) => (
                <tr key={i} className={i === mapping.headerRow ? "bg-background font-semibold" : i < mapping.headerRow ? "text-neutral-400" : ""}>
                  <td className="px-2 py-1 text-neutral-400">{i + 1}</td>
                  {cols.map((c) => (
                    <td key={c} className="max-w-[16rem] truncate px-2 py-1">
                      {r[c]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="rounded-md bg-background px-3 py-2 text-sm">
          {parsed.length > 0 ? (
            <>
              <strong>{parsed.length}</strong> transactions found, from {formatDate(parsed.reduce((m, l) => (l.date < m ? l.date : m), parsed[0].date))} to{" "}
              {formatDate(parsed.reduce((m, l) => (l.date > m ? l.date : m), parsed[0].date))}. Money in {fmt(parsed.filter((l) => l.amount > 0).reduce((t, l) => t + l.amount, 0))}, money out{" "}
              {fmt(-parsed.filter((l) => l.amount < 0).reduce((t, l) => t + l.amount, 0))}.
            </>
          ) : (
            <span className="text-red-700">No transactions found with these columns yet.</span>
          )}
        </div>
        {error && <p className="text-sm text-red-700">{error}</p>}
        <div className="flex gap-3">
          <button type="button" onClick={() => setStep("pick")} className="rounded-md border border-line px-4 py-2 text-sm hover:bg-background">
            Choose another file
          </button>
          <button type="button" disabled={busy || parsed.length === 0} onClick={findMatches} className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-dark disabled:opacity-60">
            {busy ? "Matching…" : "Find matches"}
          </button>
        </div>
      </div>
    );
  }

  // ---- review
  if (!review) return null;
  const doneCount = review.done.filter(Boolean).length;
  const matchedCount = state.filter((s, i) => !review.done[i] && s.included && s.mode === "match").length;
  const toAddCount = state.filter((s, i) => !review.done[i] && s.included && s.mode !== "match").length;
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Statement lines" value={String(lines.length - doneCount)} note={doneCount > 0 ? `${doneCount} already reconciled earlier (left out)` : undefined} />
        <Stat label="Ticked" value={`${included.length}`} note={`${matchedCount} matched, ${toAddCount} to add`} />
        <Stat label="Reconciled balance after accepting" value={fmt(reconciledAfter)} note={`now ${fmt(review.reconciledBalance)}`} />
        <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface p-3">
          <span className="text-xs font-semibold uppercase tracking-wide text-neutral-600">Closing balance on the statement</span>
          <input type="number" step="0.01" value={closing} onChange={(e) => setClosing(e.target.value)} className="input" placeholder="0.00" />
          {difference != null && (
            <span className={`text-xs font-semibold ${Math.abs(difference) < 0.005 ? "text-green-700" : "text-red-700"}`}>
              {Math.abs(difference) < 0.005 ? "Agrees with the ticked lines" : `Difference: ${fmt(difference)}`}
            </span>
          )}
        </div>
      </div>

      <p className="text-xs text-neutral-500">
        Tick the lines to reconcile. A line already in the App is matched with its entry; a line the App does not have (a bank charge, a payment never entered) is added: choose the account and
        accept. A payment that covers several invoices is a <strong>lump sum</strong>: build it up from the entries and unpaid invoices until nothing is left to place.
      </p>

      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-line bg-background text-left text-xs font-semibold uppercase tracking-wide text-neutral-600">
              <th className="w-10 px-3 py-2" />
              <th className="w-24 px-2 py-2">Date</th>
              <th className="w-[26%] px-2 py-2">On the statement</th>
              <th className="w-28 px-2 py-2 text-right">In</th>
              <th className="w-28 px-2 py-2 text-right">Out</th>
              <th className="px-3 py-2">In the App</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {lines.map((l, i) => {
              if (review.done[i]) return null;
              const s = state[i];
              const ev = evals[i];
              return (
                <tr key={i} className={`align-top ${s.included ? "bg-blue-50/40" : ""}`}>
                  <td className="px-3 py-2">
                    <input type="checkbox" checked={s.included} onChange={(e) => patch(i, { included: e.target.checked })} />
                  </td>
                  <td className="px-2 py-2">{formatDate(l.date)}</td>
                  <td className="px-2 py-2">{l.description}</td>
                  <td className="px-2 py-2 text-right text-debit">{l.amount > 0 ? fmt(l.amount) : ""}</td>
                  <td className="px-2 py-2 text-right text-credit">{l.amount < 0 ? fmt(-l.amount) : ""}</td>
                  <td className="px-3 py-2">
                    <LineEditor
                      line={l}
                      s={s}
                      review={review}
                      accounts={accounts}
                      onChange={(p) => patch(i, p)}
                      taken={new Set(state.flatMap((x, k) => (k === i ? [] : x.mode === "match" ? [x.matchKey] : x.mode === "lump" ? x.entryKeys : [])))}
                    />
                    {s.included && ev.problem && <p className="mt-1 text-xs font-semibold text-red-700">{ev.problem}</p>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {error && <p className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => setStep("map")} className="rounded-md border border-line px-4 py-2 text-sm hover:bg-background">
          Back
        </button>
        <button
          type="button"
          disabled={busy || included.length === 0 || needAttention > 0}
          onClick={accept}
          className="rounded-md bg-primary px-5 py-2 text-sm font-semibold text-white hover:bg-primary-dark disabled:opacity-60"
        >
          {busy ? "Saving…" : `Accept ${included.length} ${included.length === 1 ? "line" : "lines"}`}
        </button>
        {needAttention > 0 && <span className="text-sm text-red-700">{needAttention} ticked {needAttention === 1 ? "line needs" : "lines need"} attention.</span>}
      </div>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-line bg-surface p-3">
      <span className="text-xs font-semibold uppercase tracking-wide text-neutral-600">{label}</span>
      <span className="text-lg font-semibold text-primary">{value}</span>
      {note && <span className="text-xs text-neutral-500">{note}</span>}
    </div>
  );
}

// ---------------------------------------------------------------------- one line's "In the App" cell

function LineEditor({
  line,
  s,
  review,
  accounts,
  onChange,
  taken,
}: {
  line: StatementLine;
  s: RowState;
  review: ReviewResult;
  accounts: AccountOption[];
  onChange: (p: Partial<RowState>) => void;
  taken: Set<string>;
}) {
  const sign = line.amount >= 0 ? 1 : -1;
  const kind: "sales" | "purchase" = sign > 0 ? "sales" : "purchase";
  const sameAmount = review.items.filter((it) => Math.abs(it.amount - line.amount) < 0.005 && (!taken.has(it.key) || it.key === s.matchKey));
  const sameDirection = review.items.filter((it) => it.amount * sign > 0 && (!taken.has(it.key) || s.entryKeys.includes(it.key)));
  const invoices = review.invoices.filter((x) => x.kind === kind);
  const usedInvoices = new Set(s.parts.filter((p) => p.invoice_id).map((p) => `${p.kind}:${p.invoice_id}`));

  const entriesSum = s.entryKeys.reduce((t, k) => t + (review.items.find((x) => x.key === k)?.amount ?? 0) * sign, 0);
  const partsSum = s.parts.reduce((t, p) => t + num(p.amount), 0);
  const left = r2(Math.abs(line.amount) - entriesSum - partsSum);

  const tab = (m: Mode, label: string) => (
    <button
      type="button"
      onClick={() => onChange({ mode: m })}
      className={`rounded-md border px-2.5 py-1 text-xs ${s.mode === m ? "border-primary bg-primary text-white" : "border-line hover:bg-background"}`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1.5">
        {tab("match", "Match an entry")}
        {tab("add", "Add new entry")}
        {tab("lump", "Lump sum")}
      </div>

      {s.mode === "match" && (
        <select value={s.matchKey} onChange={(e) => onChange({ matchKey: e.target.value, included: e.target.value ? true : s.included })} className="input">
          <option value="">{sameAmount.length === 0 ? "No entry of this amount in the App" : "Choose the entry…"}</option>
          {sameAmount.map((it) => (
            <option key={it.key} value={it.key}>
              {formatDate(it.date)} · {it.description || it.label} · {it.label} · {fmt(Math.abs(it.amount))}
            </option>
          ))}
        </select>
      )}

      {s.mode === "add" && (
        <PartEditor
          part={s.add}
          kind={kind}
          accounts={accounts}
          invoices={invoices}
          onChange={(p) => onChange({ add: { ...s.add, ...p } })}
          showAmount={false}
        />
      )}

      {s.mode === "lump" && (
        <div className="flex flex-col gap-2 rounded-md border border-line p-2">
          <div className="text-xs font-semibold uppercase tracking-wide text-neutral-600">Entries already in the App</div>
          {sameDirection.length === 0 ? (
            <p className="text-xs text-neutral-500">No unticked entries in this direction.</p>
          ) : (
            <div className="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
              {sameDirection.map((it) => (
                <label key={it.key} className="flex items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={s.entryKeys.includes(it.key)}
                    onChange={(e) => onChange({ entryKeys: e.target.checked ? [...s.entryKeys, it.key] : s.entryKeys.filter((k) => k !== it.key) })}
                  />
                  <span className="w-20 shrink-0">{formatDate(it.date)}</span>
                  <span className="flex-1 truncate">
                    {it.description || it.label} <span className="text-neutral-500">· {it.label}</span>
                  </span>
                  <span className="shrink-0 font-medium">{fmt(Math.abs(it.amount))}</span>
                </label>
              ))}
            </div>
          )}

          <div className="text-xs font-semibold uppercase tracking-wide text-neutral-600">Pay unpaid {kind === "purchase" ? "purchase invoices" : "sales invoices"}</div>
          {s.parts.map((p) => (
            <div key={p.key} className="flex items-start gap-2 rounded bg-background p-1.5">
              <div className="flex-1">
                <PartEditor
                  part={p}
                  kind={kind}
                  accounts={accounts}
                  invoices={invoices}
                  usedInvoices={usedInvoices}
                  onChange={(patch) =>
                    onChange({
                      parts: s.parts.map((x) => {
                        if (x.key !== p.key) return x;
                        const next = { ...x, ...patch };
                        // choosing an invoice proposes what is still owed on it
                        if (patch.invoice_id !== undefined && patch.invoice_id !== "") {
                          const inv = invoices.find((v) => String(v.id) === patch.invoice_id);
                          if (inv) next.amount = String(Math.min(inv.outstanding, Math.max(left + num(x.amount), 0) || inv.outstanding));
                        }
                        return next;
                      }),
                    })
                  }
                  showAmount
                />
              </div>
              <button type="button" onClick={() => onChange({ parts: s.parts.filter((x) => x.key !== p.key) })} className="mt-1 text-xs text-neutral-500 hover:text-red-700">
                Remove
              </button>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            <select
              value=""
              onChange={(e) => {
                const inv = invoices.find((v) => String(v.id) === e.target.value);
                if (!inv) return;
                const amount = Math.min(inv.outstanding, left > 0.004 ? left : inv.outstanding);
                onChange({ parts: [...s.parts, blankPart({ kind, invoice_id: String(inv.id), amount: String(r2(amount)) })] });
              }}
              className="input max-w-md text-xs"
            >
              <option value="">+ Add an unpaid invoice…</option>
              {invoices
                .filter((v) => !usedInvoices.has(`${v.kind}:${v.id}`))
                .map((v) => (
                  <option key={`${v.kind}-${v.id}`} value={v.id}>
                    {v.party} · {v.number} · {formatDate(v.date)} · {fmt(v.outstanding)} due
                  </option>
                ))}
            </select>
            <button type="button" onClick={() => onChange({ parts: [...s.parts, blankPart({ kind: "account", amount: left > 0.004 ? String(left) : "" })] })} className="rounded-md border border-line px-2.5 py-1 text-xs hover:bg-background">
              + Other part (an account)
            </button>
          </div>
          <div className="flex items-center justify-between text-xs">
            <span className="text-neutral-600">
              Placed <strong>{fmt(r2(entriesSum + partsSum))}</strong> of <strong>{fmt(Math.abs(line.amount))}</strong>
            </span>
            <span className={`rounded px-2 py-0.5 font-semibold ${Math.abs(left) < 0.005 ? "bg-blue-50 text-[#1d5fbf]" : "bg-red-50 text-red-700"}`}>
              {Math.abs(left) < 0.005 ? "Nothing left to place" : `Still to place: ${fmt(left)}`}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function PartEditor({
  part,
  kind,
  accounts,
  invoices,
  usedInvoices,
  onChange,
  showAmount,
}: {
  part: PartDraft;
  kind: "sales" | "purchase";
  accounts: AccountOption[];
  invoices: PayableInvoice[];
  usedInvoices?: Set<string>;
  onChange: (p: Partial<PartDraft>) => void;
  showAmount: boolean;
}) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <select value={part.kind} onChange={(e) => onChange({ kind: e.target.value as PartDraft["kind"], invoice_id: "" })} className="input w-44 text-xs">
        <option value="account">An account</option>
        <option value={kind}>{kind === "purchase" ? "Purchase invoice paid" : "Sales invoice paid"}</option>
        <option value="none">Not linked</option>
      </select>
      {part.kind === "account" && (
        <>
          <div className="w-64">
            <AccountSelect accounts={accounts} value={part.account_no} onChange={(n) => onChange({ account_no: n === "" ? "" : String(n) })} placeholder="Type to find an account" />
          </div>
          <div className="w-24">
            <VatSelect value={part.vat} onChange={(v) => onChange({ vat: v })} />
          </div>
        </>
      )}
      {(part.kind === "sales" || part.kind === "purchase") && (
        <select value={part.invoice_id} onChange={(e) => onChange({ invoice_id: e.target.value })} className="input w-80 text-xs">
          <option value="">Choose the invoice…</option>
          {invoices
            .filter((v) => String(v.id) === part.invoice_id || !usedInvoices?.has(`${v.kind}:${v.id}`))
            .map((v) => (
              <option key={`${v.kind}-${v.id}`} value={v.id}>
                {v.party} · {v.number} · {formatDate(v.date)} · {fmt(v.outstanding)} due
              </option>
            ))}
        </select>
      )}
      {part.kind === "none" && <span className="py-2 text-xs text-neutral-500">Only moves the bank balance.</span>}
      <input value={part.note} onChange={(e) => onChange({ note: e.target.value })} placeholder="Note (optional)" className="input w-44 text-xs" />
      {showAmount && <input type="number" step="0.01" value={part.amount} onChange={(e) => onChange({ amount: e.target.value })} placeholder="Amount" className="input w-28 text-right text-xs" />}
    </div>
  );
}
