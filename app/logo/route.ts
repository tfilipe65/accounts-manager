import { getSession } from "@/lib/auth";
import { queryOne } from "@/lib/db";

// The current company's logo, for the signed-in user. The page asks for /logo?v=<version> so a new logo shows at once.
export async function GET() {
  if (!(await getSession())) return new Response("Sign in first", { status: 401 });
  const row = await queryOne<{ logo_type: string | null; logo_data: string | null }>("SELECT logo_type, logo_data FROM app_settings WHERE id = 1");
  if (!row?.logo_data || !row.logo_type) return new Response("No logo", { status: 404 });
  return new Response(Buffer.from(row.logo_data, "base64"), {
    headers: { "Content-Type": row.logo_type, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" },
  });
}
