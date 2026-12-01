"use client";

import { useState } from "react";

/**
 * "Start fresh" behind a typed confirmation: the button stays off until the exact word is typed, so one stray click
 * (or a click in the wrong company) can never delete data. The server checks the same word again.
 */
export default function StartFreshForm({
  action,
  pending,
  word,
  warning,
  buttonLabel,
}: {
  action: (fd: FormData) => void;
  pending: boolean;
  word: string;
  warning: string;
  buttonLabel: string;
}) {
  const [typed, setTyped] = useState("");
  const ok = typed.trim().toLowerCase() === word.trim().toLowerCase();
  return (
    <form
      action={(fd) => {
        if (!ok) return;
        action(fd);
        setTyped("");
      }}
      className="flex w-full max-w-xl flex-col gap-2 rounded-md border border-red-300 bg-red-50/40 p-3"
    >
      <p className="text-sm text-red-800">{warning}</p>
      <label className="text-sm text-neutral-700">
        To confirm, type <strong>{word}</strong> below:
        <input
          name="confirm"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="mt-1 block w-full rounded-md border border-line bg-white px-3 py-1.5 text-sm"
        />
      </label>
      <div>
        <button
          type="submit"
          disabled={pending || !ok}
          className="rounded-md border border-red-300 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {pending ? "Clearing…" : buttonLabel}
        </button>
      </div>
    </form>
  );
}
