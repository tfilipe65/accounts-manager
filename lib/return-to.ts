// "Go back to where you came from" after saving an edit: the page that links to an edit page adds ?next=<its own address>,
// and the edit page sends you there after Save. Only addresses inside the app are accepted.

/** The address to return to, or null when there is none or it is not an address inside the app. */
export function safeReturn(next?: string | null): string | null {
  if (!next) return null;
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\") || /^\/[a-z]+:/i.test(next)) return null;
  return next;
}

/** An edit link that remembers the page it was clicked on. */
export function withReturn(href: string, returnTo?: string | null): string {
  return returnTo ? `${href}${href.includes("?") ? "&" : "?"}next=${encodeURIComponent(returnTo)}` : href;
}
