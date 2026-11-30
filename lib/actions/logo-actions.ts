"use server";

// Upload and remove the company logo (Settings). The browser shrinks the picture first, so what arrives is a small
// PNG, JPEG or WebP as a data URL. SVG is not accepted: opened directly it could carry scripts.

import { revalidatePath } from "next/cache";
import { query } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";

const MAX_BYTES = 900_000;

function looksLike(type: string, bytes: Buffer): boolean {
  if (type === "image/png") return bytes.length > 8 && bytes[0] === 0x89 && bytes.toString("latin1", 1, 4) === "PNG";
  if (type === "image/jpeg") return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8;
  if (type === "image/webp") return bytes.length > 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";
  return false;
}

export async function uploadLogoAction(_prev: { error?: string; success?: boolean } | undefined, fd: FormData) {
  const admin = await requireAdmin();
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(fd.get("logo") || ""));
  if (!m) return { error: "Choose a PNG, JPEG or WebP picture." };
  const bytes = Buffer.from(m[2], "base64");
  if (bytes.length > MAX_BYTES) return { error: "That picture is too big even after shrinking. Try a simpler one." };
  if (!looksLike(m[1], bytes)) return { error: "That file is not really a picture of that kind." };
  await query("UPDATE app_settings SET logo_type = $1, logo_data = $2, logo_updated_at = now() WHERE id = 1", [m[1], m[2]]);
  await writeAudit(admin, "settings.logo");
  revalidatePath("/", "layout");
  return { success: true };
}

export async function removeLogoAction(): Promise<void> {
  const admin = await requireAdmin();
  await query("UPDATE app_settings SET logo_type = NULL, logo_data = NULL, logo_updated_at = now() WHERE id = 1");
  await writeAudit(admin, "settings.logo.remove");
  revalidatePath("/", "layout");
}
