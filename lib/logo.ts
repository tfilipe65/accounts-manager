// The company logo and letterhead (read by the page layout, the logo route and Settings).

import { queryOne } from "@/lib/db";

/** A short token that changes whenever the logo does (null when there is no logo), used to refresh the browser's copy. */
export async function getLogoVersion(): Promise<string | null> {
  const row = await queryOne<{ v: string | null }>(
    "SELECT CASE WHEN logo_data IS NULL THEN NULL ELSE COALESCE(EXTRACT(EPOCH FROM logo_updated_at)::bigint::text, '1') END AS v FROM app_settings WHERE id = 1"
  );
  return row?.v ?? null;
}

export type Letterhead = {
  name: string;
  nif: string | null;
  address: string | null;
  contact: string | null;
  logoVersion: string | null;
};

/** What is printed at the top of every document: logo, company name and the company's own details. */
export async function getLetterhead(): Promise<Letterhead> {
  const row = await queryOne<{
    company_name: string | null; vat_number: string | null; address: string | null; zip: string | null; city: string | null;
    telephone: string | null; email: string | null; website: string | null;
  }>("SELECT company_name, vat_number, address, zip, city, telephone, email, website FROM app_settings WHERE id = 1");
  const place = [row?.zip, row?.city].filter(Boolean).join(" ");
  return {
    name: row?.company_name ?? "",
    nif: row?.vat_number || null,
    address: [row?.address, place].filter(Boolean).join(", ") || null,
    contact: [row?.telephone, row?.email, row?.website].filter(Boolean).join(" · ") || null,
    logoVersion: await getLogoVersion(),
  };
}
