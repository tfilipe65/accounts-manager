"use client";

import { useActionState } from "react";
import { useState } from "react";
import type { Project } from "@/lib/actions/project-actions";
import { initialsOf } from "@/lib/property-id";
import { useProjectWord } from "@/components/TaxLabel";

const STATUSES = ["In Progress", "Job Delaid", "On Hold", "Restarted", "Completed", "Def. Liability", "Guarantee Period"];

type FormState = { error?: string } | undefined;

export default function ProjectForm({
  action,
  initial,
  owners = [],
  ownerMode = false,
  nextSeq = 1,
}: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  initial?: Project;
  /** The clients that can own this property (only offered in a company that holds owners' money). */
  owners?: { id: number; name: string }[];
  ownerMode?: boolean;
  /** The next number in line for a property ID, so the form can show the ID the property will get. */
  nextSeq?: number;
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const projectWord = useProjectWord();
  const [ownerId, setOwnerId] = useState(String(initial?.owner_customer_id ?? ""));
  const ownerName = owners.find((o) => String(o.id) === ownerId)?.name;
  // what the app will use when the box is left empty: the owner's two initials and the next number in line
  const suggestion = ownerName ? `${initialsOf(ownerName)}${String(nextSeq).padStart(3, "0")}` : null;

  return (
    <form action={formAction} className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
        <Field label="Code">
          <input name="code" defaultValue={initial?.code} required className="input" />
        </Field>
        <Field label="Name" className="md:col-span-2">
          <input name="name" defaultValue={initial?.name} required className="input" />
        </Field>
        <Field label="Start Date">
          <input type="date" name="start_date" defaultValue={initial?.start_date ?? ""} className="input" />
        </Field>
        <Field label="End Date">
          <input type="date" name="end_date" defaultValue={initial?.end_date ?? ""} className="input" />
        </Field>
        <Field label="Status">
          <select name="status" defaultValue={initial?.status ?? ""} className="input">
            <option value="">&mdash;</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Free Code 1">
          <input name="free_code_1" defaultValue={initial?.free_code_1 ?? ""} className="input" />
        </Field>
        {ownerMode && (
          <>
            <Field label="Owner">
              <select name="owner_customer_id" value={ownerId} onChange={(e) => setOwnerId(e.target.value)} className="input">
                <option value="">&mdash;</option>
                {owners.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Property ID">
              <input
                name="property_no"
                defaultValue={initial?.property_no ?? ""}
                placeholder={suggestion ? `${suggestion} (filled in when you save)` : "Choose the owner: the ID is made from their initials"}
                className="input"
              />
              {!initial?.property_no && suggestion && <span className="text-xs text-neutral-500">Leave it empty and the property gets {suggestion}: the owner&apos;s initials and the next number in line.</span>}
            </Field>
            <Field label="Minimum balance (€)">
              <input type="number" step="any" min="0" name="minimum_balance" defaultValue={initial?.minimum_balance ?? ""} className="input" />
            </Field>
          </>
        )}
      </div>

      {state?.error && <p className="text-sm text-red-700">{state.error}</p>}

      <div>
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-primary px-4 py-2 font-semibold text-white hover:bg-primary-dark disabled:opacity-60"
        >
          {pending ? "Saving…" : `Save ${projectWord.toLowerCase()}`}
        </button>
      </div>
    </form>
  );
}

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col gap-1 ${className ?? ""}`}>
      <label className="text-xs font-semibold uppercase tracking-wide text-neutral-600">{label}</label>
      {children}
    </div>
  );
}
