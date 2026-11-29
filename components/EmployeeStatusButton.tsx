"use client";

import { useState, useTransition } from "react";
import { setEmployeeActiveAction } from "@/lib/actions/employee-form-actions";

/** Make an employee inactive on the day they left, or active again on the day they return. */
export default function EmployeeStatusButton({ id, active, today }: { id: number; active: boolean; today: string }) {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(today);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="whitespace-nowrap rounded border border-line px-2 py-0.5 text-xs text-neutral-700 hover:bg-background"
        title={active ? "They have left: remove them from the list. What they were paid stays in the books." : "They are back: bring them to the list"}
      >
        {active ? "Make inactive" : "Make active"}
      </button>
    );
  }
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        <label className="text-xs text-neutral-600">{active ? "Left on" : "Returns on"}</label>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="input !w-36 !py-0.5 text-xs" />
        <button
          type="button"
          disabled={pending || !date}
          onClick={() =>
            startTransition(async () => {
              const res = await setEmployeeActiveAction(id, !active, date);
              if (res?.error) setError(res.error);
              else {
                setOpen(false);
                setError(null);
              }
            })
          }
          className="rounded bg-primary px-2 py-0.5 text-xs font-semibold text-white hover:bg-primary-dark disabled:opacity-60"
        >
          {pending ? "Saving…" : "Confirm"}
        </button>
        <button type="button" onClick={() => { setOpen(false); setError(null); }} className="text-xs text-neutral-500 hover:text-neutral-800">
          Cancel
        </button>
      </div>
      {error && <span className="text-xs text-red-700">{error}</span>}
    </div>
  );
}
