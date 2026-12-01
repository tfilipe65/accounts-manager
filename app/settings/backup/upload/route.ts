import { NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { getCurrentCompany } from "@/lib/current-company";
import { listCompanies } from "@/lib/companies";
import { PGLITE_OPTIONS } from "@/lib/db";
import { saveUploadedBackup } from "@/lib/backup";

export const runtime = "nodejs";

const MAX_BYTES = 400 * 1024 * 1024;
const fail = (error: string, status = 400) => Response.json({ error }, { status });

// Takes a backup file the administrator saved on their computer, checks that it really is a backup of this program's data,
// and keeps it with the company's other backups. The page then restores it with the same "Restore" step as any other backup
// (which backs up the current data first). Nothing is replaced here.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || session.role !== "ADMIN") return fail("Administrators only.", 403);
  const company = await getCurrentCompany();
  if (!company) return fail("Choose a company first.");

  let file: FormDataEntryValue | null;
  try {
    file = (await req.formData()).get("file");
  } catch {
    return fail("The file could not be read.");
  }
  if (!(file instanceof File) || file.size === 0) return fail("Choose a backup file.");
  if (file.size > MAX_BYTES) return fail("That file is too large to be a backup.");
  if (!/\.(tar\.gz|tgz)$/i.test(file.name)) return fail("That is not a backup file. Backups end in .tar.gz.");

  // A backup file is named after its company: do not let one company's file be restored into another by mistake.
  const lower = file.name.toLowerCase();
  const other = listCompanies().find((c) => c.slug !== company.slug && lower.startsWith(`${c.slug}_`));
  if (other) return fail(`That backup belongs to ${other.name}, not ${company.name}.`);

  // Open it in memory to prove it is a real backup of this program (nothing on disk is touched).
  try {
    const { PGlite } = await import("@electric-sql/pglite");
    const probe = new PGlite({ ...PGLITE_OPTIONS, loadDataDir: file });
    await probe.waitReady;
    const rows = (await probe.query<{ n: string }>("SELECT COUNT(*) AS n FROM app_settings")).rows;
    await probe.close();
    if (!rows.length) throw new Error("empty");
  } catch {
    return fail("That file is not a valid backup of this program's data.");
  }

  return Response.json({ file: saveUploadedBackup(company.slug, Buffer.from(await file.arrayBuffer())) });
}
