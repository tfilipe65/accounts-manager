// Limits wrong sign-in attempts per address, so the administrator and company logins cannot be guessed at on the
// internet. In memory (the app is one process); a restart clears it. Only active in server mode.

import { headers } from "next/headers";
import { serverMode } from "@/lib/server-mode";

const MAX_FAILS = 8; // wrong attempts ...
const WINDOW_MS = 15 * 60 * 1000; // ... within this time block the address ...
const BLOCK_MS = 15 * 60 * 1000; // ... for this long

type Entry = { fails: number; first: number; blockedUntil: number };
const entries = new Map<string, Entry>();

/** The visitor's address as the reverse proxy reports it (Caddy and nginx set X-Forwarded-For to the real address). */
async function who(): Promise<string> {
  const h = await headers();
  return (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "unknown").trim();
}

/** A sentence to show when this visitor is blocked, or null when they may try. */
export async function throttleBlocked(): Promise<string | null> {
  if (!serverMode()) return null;
  const e = entries.get(await who());
  if (e && e.blockedUntil > Date.now()) {
    const minutes = Math.ceil((e.blockedUntil - Date.now()) / 60000);
    return `Too many wrong attempts. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
  }
  return null;
}

export async function throttleFail(): Promise<void> {
  if (!serverMode()) return;
  const key = await who();
  const now = Date.now();
  let e = entries.get(key);
  if (!e || now - e.first > WINDOW_MS) e = { fails: 0, first: now, blockedUntil: 0 };
  e.fails += 1;
  if (e.fails >= MAX_FAILS) e.blockedUntil = now + BLOCK_MS;
  entries.set(key, e);
  // keep the table small
  if (entries.size > 5000) for (const [k, v] of entries) if (now - v.first > WINDOW_MS && v.blockedUntil < now) entries.delete(k);
}

export async function throttleClear(): Promise<void> {
  if (!serverMode()) return;
  entries.delete(await who());
}
