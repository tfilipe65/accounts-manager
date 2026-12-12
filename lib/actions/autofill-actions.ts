"use server";

// Settings: enter or remove the key that lets "Autofill" read documents. Administrators only.
// The key is checked with Anthropic (a free request that only lists models) before it is saved, kept in autofill.json in the
// data folder, and never sent back to the browser: Settings only shows the last four characters.

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { saveAutofillKey, removeAutofillKey } from "@/lib/autofill-config";

type State = { error?: string; success?: string } | undefined;

export async function saveAutofillKeyAction(_prev: State, fd: FormData): Promise<State> {
  const admin = await requireAdmin();
  const key = String(fd.get("apiKey") || "").trim();
  if (!key) return { error: "Paste the key first." };
  if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(key)) return { error: "That does not look like a Claude key. It starts with sk-ant- and has no spaces." };

  let note = "";
  try {
    const res = await fetch("https://api.anthropic.com/v1/models?limit=1", {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 401 || res.status === 403) return { error: "Claude did not accept that key. Check it was copied whole, or make a new one." };
    if (!res.ok) note = " It could not be checked just now, so it is saved as entered.";
  } catch {
    note = " It could not be checked just now (no connection to Claude), so it is saved as entered.";
  }

  saveAutofillKey(key);
  await writeAudit(admin, "settings.autofill_key"); // the key itself is never written to the log
  revalidatePath("/settings");
  return { success: `Key saved (ending ${key.slice(-4)}).${note}` };
}

export async function removeAutofillKeyAction(): Promise<void> {
  const admin = await requireAdmin();
  removeAutofillKey();
  await writeAudit(admin, "settings.autofill_key.remove");
  revalidatePath("/settings");
}
