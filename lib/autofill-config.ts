// Settings for "Autofill this bill" (reading a supplier's PDF or photo into the expense form).
// Nothing is sent anywhere until a key is set. Two places are looked at, the first one found wins:
//   1. environment variables  ACCOUNTS_AUTOFILL_API_KEY  (and, if wanted, ACCOUNTS_AUTOFILL_MODEL, ACCOUNTS_AUTOFILL_PROVIDER)
//   2. a file  autofill.json  in the data folder (the server's accounts-data folder, or the desktop app's folder), e.g.
//        { "provider": "anthropic", "apiKey": "sk-ant-...", "model": "claude-sonnet-5-5" }
// The key is only ever read on the server and is never sent to the browser.

import fs from "fs";
import path from "path";
import { dataDir } from "@/lib/data-dir";

export type AutofillConfig = { provider: "anthropic"; apiKey: string; model: string };

export const DEFAULT_MODEL = "claude-sonnet-5-5";

export function getAutofillConfig(): AutofillConfig | null {
  let file: { provider?: string; apiKey?: string; model?: string } = {};
  try {
    file = JSON.parse(fs.readFileSync(path.join(dataDir(), "autofill.json"), "utf8"));
  } catch {
    // no file: fine
  }
  const apiKey = (process.env.ACCOUNTS_AUTOFILL_API_KEY || file.apiKey || "").trim();
  if (!apiKey) return null;
  const provider = (process.env.ACCOUNTS_AUTOFILL_PROVIDER || file.provider || "anthropic").trim().toLowerCase();
  if (provider !== "anthropic") return null; // the only reader written so far; see lib/bill-extract.ts to add another
  return { provider, apiKey, model: (process.env.ACCOUNTS_AUTOFILL_MODEL || file.model || DEFAULT_MODEL).trim() };
}

export const autofillEnabled = () => getAutofillConfig() != null;

const configFile = () => path.join(dataDir(), "autofill.json");

/** What Settings shows: whether a key is set, where it comes from and its last four characters. Never the key itself. */
export function autofillStatus(): { configured: boolean; source: "environment" | "file" | null; hint: string; model: string } {
  const cfg = getAutofillConfig();
  if (!cfg) return { configured: false, source: null, hint: "", model: DEFAULT_MODEL };
  return { configured: true, source: process.env.ACCOUNTS_AUTOFILL_API_KEY?.trim() ? "environment" : "file", hint: cfg.apiKey.slice(-4), model: cfg.model };
}

/** Saves the key to autofill.json in the data folder (readable by this program only where the system allows). */
export function saveAutofillKey(apiKey: string): void {
  let file: Record<string, unknown> = {};
  try {
    file = JSON.parse(fs.readFileSync(configFile(), "utf8"));
  } catch {
    // no file yet
  }
  file.provider = "anthropic";
  file.apiKey = apiKey;
  fs.mkdirSync(dataDir(), { recursive: true });
  fs.writeFileSync(configFile(), JSON.stringify(file, null, 2), { mode: 0o600 });
}

/** Removes the saved key (a key set by an environment variable stays; that is changed where the server is started). */
export function removeAutofillKey(): void {
  try {
    const file = JSON.parse(fs.readFileSync(configFile(), "utf8"));
    delete file.apiKey;
    fs.writeFileSync(configFile(), JSON.stringify(file, null, 2), { mode: 0o600 });
  } catch {
    // nothing saved
  }
}
