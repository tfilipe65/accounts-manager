"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import AccountSelect from "@/components/AccountSelect";
import { postVatReturn, setAsideVatItem, confirmVatReturn, confirmAllVatReturns, undoVatReturn, setVatCostAccount } from "@/lib/actions/vat-return-actions";
import type { AccountOption } from "@/lib/actions/reference-actions";

const btn = "rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-dark disabled:opacity-60";
const btnLight = "rounded-md border border-line px-3 py-1.5 text-xs font-semibold text-neutral-700 hover:bg-background disabled:opacity-60";

function useRun() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ error?: string }>, ask?: string) => {
    if (ask && !window.confirm(ask)) return;
    setError(null);
    start(async () => {
      const r = await fn();
      if (r.error) setError(r.error);
      else router.refresh();
    });
  };
  return { error, pending, run };
}

/** Post the return the page is previewing. */
export function PostReturnButton({ keys, from, to, label, notDeducted }: { keys: string[]; from: string; to: string; label: string; notDeducted: number }) {
  const { error, pending, run } = useRun();
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        className={btn}
        disabled={pending}
        onClick={() => run(() => postVatReturn(keys, from, to), `Post the VAT return ${label}? The input VAT it did not deduct (${notDeducted.toFixed(2)}) goes to the holding account until you confirm it.`)}
      >
        {pending ? "Posting…" : `Post return ${label}`}
      </button>
      {error && <p className="text-xs text-red-700">{error}</p>}
    </div>
  );
}

export function SetAsideButton({ itemKey }: { itemKey: string }) {
  const { error, pending, run } = useRun();
  return (
    <span className="inline-flex flex-col">
      <button
        type="button"
        className={btnLight}
        disabled={pending}
        onClick={() => {
          const note = window.prompt("Set this aside: it is not a VAT return (for example a bill that settles the opening balance). Why?", "Not a VAT return");
          if (note != null) run(() => setAsideVatItem(itemKey, note));
        }}
      >
        Not a return
      </button>
      {error && <span className="text-xs text-red-700">{error}</span>}
    </span>
  );
}

/** Confirm what a return held as cost: all of it, or an amount you type. */
export function ConfirmButton({ id, held }: { id: number; held: number }) {
  const { error, pending, run } = useRun();
  const [amount, setAmount] = useState(held.toFixed(2));
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1">
        <input
          type="text"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className="w-24 rounded border border-line px-2 py-1 text-right text-xs"
          aria-label="Amount to move to costs"
        />
        <button
          type="button"
          className={btn}
          disabled={pending}
          onClick={() => {
            const n = Number(amount.replace(/,/g, ""));
            if (!Number.isFinite(n)) return;
            run(() => confirmVatReturn(id, n));
          }}
        >
          {pending ? "…" : "Move to costs"}
        </button>
      </div>
      {error && <p className="max-w-56 text-right text-xs text-red-700">{error}</p>}
    </div>
  );
}

export function ConfirmAllButton({ count, total }: { count: number; total: string }) {
  const { error, pending, run } = useRun();
  return (
    <div className="flex flex-col items-end gap-1">
      <button type="button" className={btn} disabled={pending} onClick={() => run(() => confirmAllVatReturns(), `Move everything held (${total}, ${count} returns) to costs?`)}>
        {pending ? "Moving…" : `Move all ${count} to costs`}
      </button>
      {error && <p className="text-xs text-red-700">{error}</p>}
    </div>
  );
}

export function UndoButton({ id, label }: { id: number; label: string }) {
  const { error, pending, run } = useRun();
  return (
    <span className="inline-flex flex-col items-end">
      <button type="button" className="text-xs text-red-700 hover:underline disabled:opacity-60" disabled={pending} onClick={() => run(() => undoVatReturn(id), `Take back the VAT return ${label}? Its journals are deleted and its payments wait again.`)}>
        Take back
      </button>
      {error && <span className="max-w-56 text-right text-xs text-red-700">{error}</span>}
    </span>
  );
}

export function CostAccountPicker({ accounts, value }: { accounts: AccountOption[]; value: number | null }) {
  const { error, pending, run } = useRun();
  const [account, setAccount] = useState<number | "">(value ?? "");
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <div className="w-80">
        <AccountSelect accounts={accounts} value={account} onChange={setAccount} placeholder="Type to find the cost account" />
      </div>
      <button type="button" className={btn} disabled={pending || account === "" || account === value} onClick={() => run(() => setVatCostAccount(Number(account)))}>
        {pending ? "Saving…" : "Save"}
      </button>
      {error && <span className="text-xs text-red-700">{error}</span>}
    </div>
  );
}
