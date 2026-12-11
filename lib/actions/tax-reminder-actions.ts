"use server";

// What people can do on the Tax Reminders page. Marking one deadline done / not applicable is open to every user; changing
// how the reminders work (which taxes, which day, the regime, yearly taxes) is for administrators.

import { revalidatePath } from "next/cache";
import { query } from "@/lib/db";
import { requireSession, requireAdminForAction } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";

const refresh = () => revalidatePath("/", "layout");
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** "I have paid it" (done) or "there is nothing to pay this time" (na). Only deadlines the app itself lists can be marked. */
export async function markTaxReminder(key: string, status: "done" | "na", formData?: FormData): Promise<void> {
  const session = await requireSession();
  if (!/^(iva|dmr|tsu|irc|custom):[\w-]+(:[\w-]+)?$/.test(key) || (status !== "done" && status !== "na")) throw new Error("Not a tax reminder.");
  const note = String(formData?.get("note") ?? "").trim().slice(0, 200) || null;
  await query(
    `INSERT INTO tax_reminder_marks (key, status, note, marked_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (key) DO UPDATE SET status = EXCLUDED.status, note = EXCLUDED.note, marked_by = EXCLUDED.marked_by, marked_at = now()`,
    [key, status, note, session.username]
  );
  await writeAudit(session, "tax-reminder.mark", `${key}: ${status}${note ? ` (${note})` : ""}`);
  refresh();
}

/** Takes a mark back: the reminder is worked out from the books again. */
export async function unmarkTaxReminder(key: string): Promise<void> {
  const session = await requireSession();
  await query("DELETE FROM tax_reminder_marks WHERE key = $1", [key]);
  await writeAudit(session, "tax-reminder.unmark", key);
  refresh();
}

/** One tax's settings: on or off, the day of the month, and for IVA the regime. */
export async function saveTaxReminderSetting(tax: string, formData: FormData): Promise<void> {
  const session = await requireAdminForAction();
  if (!["iva", "dmr", "tsu", "irc"].includes(tax)) throw new Error("Unknown tax.");
  const enabled = formData.get("enabled") === "on";
  const dayText = String(formData.get("due_day") ?? "").trim();
  const day = dayText === "" ? null : Number(dayText);
  if (tax !== "irc" && (day == null || !Number.isInteger(day) || day < 1 || day > 31)) throw new Error("The day of the month must be a number from 1 to 31.");
  const regime = tax === "iva" ? (formData.get("regime") === "quarterly" ? "quarterly" : "monthly") : null;
  await query("UPDATE tax_reminder_settings SET enabled = $2, due_day = $3, regime = $4 WHERE tax = $1", [tax, enabled, tax === "irc" ? null : day, regime]);
  await writeAudit(session, "tax-reminder.settings", `${tax}: ${enabled ? "on" : "off"}${tax === "irc" ? "" : `, day ${day}`}${regime ? `, ${regime}` : ""}`);
  refresh();
}

/** Deadlines before this date are not reminded. */
export async function saveTaxRemindersSince(formData: FormData): Promise<void> {
  const session = await requireAdminForAction();
  const d = String(formData.get("since") ?? "");
  if (!isDay(d)) throw new Error("Give a date.");
  await query("UPDATE app_settings SET tax_reminders_since = $1 WHERE id = 1", [d]);
  await writeAudit(session, "tax-reminder.settings", `remind from ${d}`);
  refresh();
}

export async function addCustomTaxReminder(formData: FormData): Promise<void> {
  const session = await requireAdminForAction();
  const label = String(formData.get("label") ?? "").trim().slice(0, 80);
  const month = Number(formData.get("month")), day = Number(formData.get("day"));
  if (!label || !Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > 31) throw new Error("Give a name, a month (1-12) and a day (1-31).");
  await query("INSERT INTO tax_reminder_custom (label, month, day) VALUES ($1, $2, $3)", [label, month, day]);
  await writeAudit(session, "tax-reminder.custom.add", `${label}: ${day}/${month}`);
  refresh();
}

export async function deleteCustomTaxReminder(id: number): Promise<void> {
  const session = await requireAdminForAction();
  await query("DELETE FROM tax_reminder_custom WHERE id = $1", [id]);
  await query("DELETE FROM tax_reminder_marks WHERE key LIKE $1", [`custom:${Number(id)}:%`]);
  await writeAudit(session, "tax-reminder.custom.delete", String(id));
  refresh();
}
