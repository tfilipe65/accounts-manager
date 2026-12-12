"use client";

import { useActionState } from "react";
import { saveAutofillKeyAction, removeAutofillKeyAction } from "@/lib/actions/autofill-actions";

type Status = { configured: boolean; source: "environment" | "file" | null; hint: string; model: string };

export default function AutofillKeyPanel({ status }: { status: Status }) {
  const [state, action, pending] = useActionState(saveAutofillKeyAction, undefined);

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-line bg-surface p-6">
      <p className="text-sm text-neutral-600">
        Autofill reads a supplier bill, tax notice or sales invoice (PDF or photo) and fills in the form for you to check. To do that it sends the file to Claude
        (Anthropic), using a key from a Claude Console account, which is billed per document read. The key is shared by all companies and is never shown again after saving.
        Create one at{" "}
        <a href="https://platform.claude.com/settings/keys" target="_blank" rel="noreferrer" className="text-primary underline">
          platform.claude.com/settings/keys
        </a>
        .
      </p>

      <p className="text-sm">
        {status.configured ? (
          <span className="font-medium text-green-700">
            Autofill is on: key ending {status.hint}
            {status.source === "environment" ? " (set where the server is started, so it cannot be changed here)" : ""}.
          </span>
        ) : (
          <span className="font-medium text-neutral-700">Autofill is off: no key yet.</span>
        )}
      </p>

      {status.source !== "environment" && (
        <form action={action} className="flex flex-wrap items-center gap-3">
          <input
            type="password"
            name="apiKey"
            autoComplete="off"
            spellCheck={false}
            placeholder="sk-ant-…"
            className="w-96 rounded-md border border-line bg-background px-3 py-2 text-sm"
          />
          <button type="submit" disabled={pending} className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-white disabled:opacity-60">
            {pending ? "Checking…" : status.configured ? "Replace key" : "Save key"}
          </button>
        </form>
      )}

      {status.source === "file" && (
        <form action={removeAutofillKeyAction}>
          <button type="submit" className="text-sm text-red-700 underline">
            Remove the key (switches Autofill off)
          </button>
        </form>
      )}

      {state?.error && <p className="text-sm text-red-700">{state.error}</p>}
      {state?.success && <p className="text-sm text-green-700">{state.success}</p>}
    </div>
  );
}
