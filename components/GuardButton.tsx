"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

/** A button that runs a fix (a server action), asks first when it changes anything, then refreshes the page. */
export default function GuardButton({
  label,
  action,
  confirm,
  primary = false,
}: {
  label: string;
  action: () => Promise<{ error?: string } | void>;
  confirm?: string;
  primary?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        disabled={pending}
        onClick={() => {
          if (confirm && !window.confirm(confirm)) return;
          setError(null);
          start(async () => {
            const r = await action();
            if (r && r.error) setError(r.error);
            else router.refresh();
          });
        }}
        className={`rounded-md px-3 py-1.5 text-xs font-semibold disabled:opacity-60 ${
          primary ? "bg-primary text-white hover:bg-primary-dark" : "border border-primary text-primary hover:bg-background"
        }`}
      >
        {pending ? "Working…" : label}
      </button>
      {error && <span className="text-xs text-red-700">{error}</span>}
    </span>
  );
}
