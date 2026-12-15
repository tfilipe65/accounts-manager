"use client";

// A search box for a list page. It filters the rows of the page's table(s) (those marked `data-filter-table`) as you
// type: every word must be found somewhere in the row (names, numbers, descriptions, amounts, dates), ignoring capitals
// and accents. With `dates` it also has From / To boxes that limit the rows to a period. Rows that belong together
// (the parts of a split transaction) carry the same `data-group` and show or hide as one.

import { useEffect, useRef, useState } from "react";

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

const DMY = /^(\d{2})\/(\d{2})\/(\d{4})$/;

type Props = { placeholder?: string; dates?: boolean; className?: string };

export default function TableFilter({ placeholder = "Search…", dates = false, className = "" }: Props) {
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [count, setCount] = useState<{ shown: number; total: number } | null>(null);
  const frame = useRef(0);

  useEffect(() => {
    const words = fold(q).split(/\s+/).filter(Boolean);
    const active = words.length > 0 || !!from || !!to;

    const apply = () => {
      let shown = 0;
      let total = 0;
      for (const table of Array.from(document.querySelectorAll<HTMLElement>("[data-filter-table]"))) {
        // The rows of this table's own body only. ("tbody tr" alone would also match the header and total rows, because
        // the page sits inside the layout's print table, whose tbody is an ancestor of this whole table.)
        // data rows: not a one-cell note ("No employees yet") and not a row marked to stay (the brought-forward balance)
        const rows = Array.from(table.querySelectorAll<HTMLTableRowElement>(":scope > tbody > tr")).filter((r) => !r.hasAttribute("data-filter-keep") && (r.dataset.group || r.children.length > 1));
        // text and date of each row (a split's parts use the group's text and date)
        const info = rows.map((r) => {
          const cells = Array.from(r.children) as HTMLElement[];
          const text = fold(r.innerText || r.textContent || "");
          const dateCell = cells.slice(0, 4).map((c) => (c.textContent ?? "").trim()).find((t) => DMY.test(t));
          const m = dateCell ? DMY.exec(dateCell) : null;
          return { r, text: `${text} ${text.replace(/,/g, "")}`, date: m ? `${m[3]}-${m[2]}-${m[1]}` : null, group: r.dataset.group ?? null };
        });
        const groups = new Map<string, { text: string; date: string | null }>();
        for (const i of info) {
          if (!i.group) continue;
          const g = groups.get(i.group) ?? { text: "", date: null };
          g.text += " " + i.text;
          g.date = g.date ?? i.date;
          groups.set(i.group, g);
        }
        for (const i of info) {
          const g = i.group ? groups.get(i.group)! : null;
          const text = g ? g.text : i.text;
          const date = g ? g.date : i.date;
          let ok = words.every((w) => text.includes(w));
          if (ok && (from || to)) ok = !!date && (!from || date >= from) && (!to || date <= to);
          i.r.style.display = ok || !active ? "" : "none";
        }
        total += info.length;
        shown += info.filter((i) => i.r.style.display !== "none").length;
      }
      // a box (a card of the chart of accounts) with no visible row left is hidden as a whole
      for (const box of Array.from(document.querySelectorAll<HTMLElement>("[data-filter-box]"))) {
        const rows = Array.from(box.querySelectorAll<HTMLTableRowElement>("tbody > tr"));
        box.style.display = !active || rows.length === 0 || rows.some((r) => r.style.display !== "none") ? "" : "none";
      }
      setCount(active ? { shown, total } : null);
    };

    apply();
    // the page re-draws its rows after saving or deleting: filter the new rows too
    const observers = Array.from(document.querySelectorAll<HTMLElement>("[data-filter-table]")).map((t) => {
      const o = new MutationObserver(() => {
        cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(apply);
      });
      o.observe(t, { childList: true, subtree: true });
      return o;
    });
    return () => {
      observers.forEach((o) => o.disconnect());
      cancelAnimationFrame(frame.current);
    };
  }, [q, from, to]);

  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <div className="relative">
        <input
          type="text"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={placeholder}
          aria-label="Search this list"
          className="input !w-72 !pr-7"
        />
        {q && (
          <button type="button" onClick={() => setQ("")} title="Clear" className="absolute right-1.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-700">
            ×
          </button>
        )}
      </div>
      {dates && (
        <>
          <label className="flex items-center gap-1 text-xs text-neutral-600">
            From
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="input !w-36" />
          </label>
          <label className="flex items-center gap-1 text-xs text-neutral-600">
            To
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="input !w-36" />
          </label>
          {(from || to) && (
            <button
              type="button"
              onClick={() => {
                setFrom("");
                setTo("");
              }}
              className="text-xs text-primary hover:underline"
            >
              Clear dates
            </button>
          )}
        </>
      )}
      {count && (
        <span className="whitespace-nowrap text-xs text-neutral-500">
          {count.shown} of {count.total}
        </span>
      )}
    </div>
  );
}
