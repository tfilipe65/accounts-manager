import { getSession, getAllowedSections } from "@/lib/auth";
import { isAdminOnlySection } from "@/lib/sections";
import NoAccessPage from "@/app/no-access/page";

/**
 * The permission check for one area of the app. Every area folder (app/employees, app/income, ...) wraps its pages in
 * this through its own layout.tsx. It has to live THERE: Next re-runs a folder's layout when you click into that area
 * (the root layout is not re-run, which is why a check in the root layout kept showing "No access" on pages the user
 * was allowed to open). A refused page is not even rendered, so its data never reaches the browser.
 */
export default async function SectionGate({ section, children }: { section: string; children: React.ReactNode }) {
  const session = await getSession();
  if (!session) return <>{children}</>; // signing in is handled by the middleware
  const allowed = await getAllowedSections(session);
  const refused = (!!allowed && !allowed.includes(section)) || (session.role !== "ADMIN" && isAdminOnlySection(section));
  return refused ? <NoAccessPage /> : <>{children}</>;
}
