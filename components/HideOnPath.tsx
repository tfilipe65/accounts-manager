"use client";

import { usePathname } from "next/navigation";

/**
 * Hides what it wraps on one area of the app. The layout is not re-run when you click from page to page, so a check on
 * the request path in the layout only works after a full reload; this one follows the address as you move around.
 */
export default function HideOnPath({ prefix, children }: { prefix: string; children: React.ReactNode }) {
  const pathname = usePathname();
  if (pathname.startsWith(prefix)) return null;
  return <>{children}</>;
}
