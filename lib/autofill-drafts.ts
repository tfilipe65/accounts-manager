// The Documents page keeps what was read from each dropped file in this browser (localStorage), so the list survives
// a page change and the form it opens can pick the figures up. Nothing here is saved to the accounts: a form is only
// filled in, and the person presses Save. Client-side only.

import type { AutofillResult } from "@/lib/doc-types";

export type InboxItem = {
  id: string;
  name: string;
  size: number;
  at: number;
  status: "reading" | "ready" | "error";
  error?: string;
};

export type Draft = { id: string; name: string; at: number; result: AutofillResult; openedAt?: number };

const listKey = (slug: string) => `autofill-inbox:${slug}`;
const draftKey = (id: string) => `autofill-draft:${id}`;

export function loadInbox(slug: string): InboxItem[] {
  try {
    const items = JSON.parse(localStorage.getItem(listKey(slug)) || "[]") as InboxItem[];
    // a file that was still being read when the page closed will never finish
    return items.filter((i) => i.status !== "reading");
  } catch {
    return [];
  }
}

export function saveInbox(slug: string, items: InboxItem[]) {
  try {
    localStorage.setItem(listKey(slug), JSON.stringify(items));
  } catch {
    // storage full or blocked: the list just will not survive a reload
  }
}

export function loadDraft(id: string): Draft | null {
  try {
    const raw = localStorage.getItem(draftKey(id));
    return raw ? (JSON.parse(raw) as Draft) : null;
  } catch {
    return null;
  }
}

export function saveDraft(d: Draft) {
  try {
    localStorage.setItem(draftKey(d.id), JSON.stringify(d));
  } catch {
    // see above
  }
}

export function removeDraft(id: string) {
  try {
    localStorage.removeItem(draftKey(id));
  } catch {
    // nothing to remove
  }
}

export function markOpened(id: string) {
  const d = loadDraft(id);
  if (d && !d.openedAt) saveDraft({ ...d, openedAt: Date.now() });
}

export const newId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
