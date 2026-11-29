"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import type { AccountOption } from "@/lib/actions/reference-actions";
import type { OpeningBalanceInput } from "@/lib/actions/opening-balance-actions";
import { confirmClosedYearWrite } from "@/lib/year-close-client";
import AccountSelect from "@/components/AccountSelect";
import DebitCreditHelp from "@/components/DebitCreditHelp";
import BalanceHeadsUp from "@/components/BalanceHeadsUp";
import OppositeSuggestions from "@/components/OppositeSuggestions";
import type { Suggestion } from "@/lib/actions/suggestion-actions";
import { formatMoney as fmt } from "@/lib/formatters";

type FormState = { error?: string; success?: boolean } | undefined;

export default function OpeningBalanceForm({
  accounts,
  action,
  initial,
  submitLabel = "Add",
  closedThroughYear,
  registerDiff = 0,
}: {
  accounts: AccountOption[];
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  initial?: OpeningBalanceInput;
  submitLabel?: string;
  closedThroughYear: number | null;
  /** Debits minus credits already saved in this register (whole register), for the out-of-balance warning. */
  registerDiff?: number;
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const formRef = useRef<HTMLFormElement>(null);
  const [accountNo, setAccountNo] = useState<number | "">(initial?.account_no ?? "");
  const [debit, setDebit] = useState(initial?.debit ? String(initial.debit) : "");
  const [credit, setCredit] = useState(initial?.credit ? String(initial.credit) : "");
  const [pair, setPair] = useState<Suggestion | null>(null);
  const side = (Number(debit) || 0) > 0 && !(Number(credit) > 0) ? "debit" : (Number(credit) || 0) > 0 && !(Number(debit) > 0) ? "credit" : null;
  const amount = Math.max(Number(debit) || 0, Number(credit) || 0);

  useEffect(() => {
    if (state?.success && !initial) {
      formRef.current?.reset();
      setAccountNo("");
      setDebit("");
      setCredit("");
      setPair(null);
    }
  }, [state, initial]);

  return (
    <form
      ref={formRef}
      action={(fd) => {
        if (!confirmClosedYearWrite(String(fd.get("date") || ""), closedThroughYear)) return;
        formAction(fd);
      }}
      className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-4"
    >
      <DebitCreditHelp accountNo={accountNo} />

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-[9rem_20rem_minmax(10rem,1fr)_7rem_7rem]">
        <Field label="Date">
          <input type="date" name="date" defaultValue={initial?.date} required className="input" />
        </Field>
        <Field label="Account">
          <AccountSelect accounts={accounts} name="account_no" required value={accountNo} onChange={setAccountNo} placeholder="Type to find an account" />
        </Field>
        <Field label="Description">
          <input name="description" defaultValue={initial?.description ?? ""} className="input" />
        </Field>
        <Field label="Debit">
          <input type="number" step="any" name="debit" value={debit} onChange={(e) => setDebit(e.target.value)} className="input" />
        </Field>
        <Field label="Credit">
          <input type="number" step="any" name="credit" value={credit} onChange={(e) => setCredit(e.target.value)} className="input" />
        </Field>
      </div>

      {!initial && (
        <OppositeSuggestions
          kind="opening"
          accountNo={accountNo}
          side={side}
          amount={amount}
          pickedAccountNo={pair?.account_no}
          onPick={setPair}
          pickLabel="is added together with this line, so the opening balance stays balanced"
        />
      )}
      {pair && side && (
        <p className="flex flex-wrap items-center gap-2 rounded-md border border-debit/40 bg-debit/10 px-3 py-2 text-sm text-debit">
          <input type="hidden" name="pair_account_no" value={pair.account_no} />
          ✓ Will also add the other side: <strong>{side === "debit" ? "credit" : "debit"} {fmt(amount)}</strong> on <strong>{pair.account_no} {pair.name}</strong>.
          <button type="button" onClick={() => setPair(null)} className="text-xs underline">
            Remove
          </button>
        </p>
      )}
      {!pair && <BalanceHeadsUp
        kind="opening"
        registerDiff={registerDiff}
        previous={initial ? { debit: initial.debit, credit: initial.credit } : undefined}
        debit={Number(debit) || 0}
        credit={Number(credit) || 0}
      />}

      {state?.error && <p className="text-sm text-red-700">{state.error}</p>}

      <div>
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-dark disabled:opacity-60"
        >
          {pending ? "Saving…" : pair ? "Add both lines" : submitLabel}
        </button>
      </div>
    </form>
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
