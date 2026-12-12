// POST a document (PDF or photo) as multipart "file" plus "kind" (expense | sales | payslip); answers with the figures to
// fill the matching form with. Signed-in users who may open that section only. Nothing is saved: the person reviews the
// form and saves it as usual.

import { NextResponse } from "next/server";
import { getSession, getAllowedSections } from "@/lib/auth";
import { writeAudit } from "@/lib/audit";
import { getAutofillConfig } from "@/lib/autofill-config";
import { extractDocument, AutofillError, ACCEPTED_TYPES, MAX_BYTES } from "@/lib/doc-extract";
import { matchExpense, matchSale, matchPayslip } from "@/lib/doc-match";
import type { DocKind } from "@/lib/doc-types";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const fail = (error: string, status: number) => NextResponse.json({ error }, { status });
/** The section a user needs to open for each kind of document. */
const SECTION: Record<DocKind, string> = { expense: "expense", sales: "income", payslip: "employees" };

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return fail("Sign in again.", 401);

  const cfg = getAutofillConfig();
  if (!cfg) return fail("Autofill is not switched on yet. The administrator needs to add the key.", 503);

  let file: File | null = null;
  let kind = "";
  try {
    const form = await req.formData();
    const f = form.get("file");
    if (f instanceof File) file = f;
    kind = String(form.get("kind") ?? "");
  } catch {
    return fail("Could not read the upload.", 400);
  }
  if (kind !== "expense" && kind !== "sales" && kind !== "payslip") return fail("Unknown kind of document.", 400);
  const allowed = await getAllowedSections(session);
  if (allowed && !allowed.includes(SECTION[kind])) return fail("You do not have access to that section.", 403);

  if (!file) return fail("Choose a file.", 400);
  if (file.size > MAX_BYTES) return fail("That file is too big (10 MB at most).", 413);
  const mime = file.type || "";
  if (/heic|heif/i.test(mime) || /\.(heic|heif)$/i.test(file.name)) return fail("HEIC photos are not supported. Send the photo as JPEG (on an iPhone: Settings > Camera > Formats > Most Compatible), or use a PDF.", 415);
  if (!(ACCEPTED_TYPES as readonly string[]).includes(mime)) return fail("Use a PDF, PNG, JPEG or WEBP file.", 415);

  try {
    const input = { bytes: Buffer.from(await file.arrayBuffer()), mime };
    const result =
      kind === "expense" ? await matchExpense(await extractDocument("expense", input, cfg))
      : kind === "sales" ? await matchSale(await extractDocument("sales", input, cfg))
      : await matchPayslip(await extractDocument("payslip", input, cfg));
    await writeAudit(session, `autofill.${kind}`, `${file.name} (${Math.round(file.size / 1024)} KB)`);
    return NextResponse.json(result);
  } catch (e) {
    if (e instanceof AutofillError) return fail(e.message, 502);
    return fail("Could not read that document.", 500);
  }
}
