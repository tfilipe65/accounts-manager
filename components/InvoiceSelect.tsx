"use client";

// An invoice picker you can type into, like the account picker: the list narrows as you type any part of the line
// (supplier or customer, invoice number, amount: "wurth", "FA2608", "784") and Enter takes the highlighted one. It replaces
// the plain <select> of open invoices, which is long. Works controlled (value/onChange) or as a plain form field
// (name/defaultValue, submitted through a hidden input). The list is drawn on top of the page (a portal), so it is never
// clipped by a scrolling table.

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { InvoiceOption } from "@/lib/invoice-labels";

type Props = {
  invoices: InvoiceOption[];
  /** Controlled use: the chosen invoice id as text, or "" for none. */
  value?: string;
  onChange?: (id: string) => void;
  /** Plain form use. */
  name?: string;
  defaultValue?: number | string | null;
  required?: boolean;
  placeholder?: string;
  className?: string;
};

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export default function InvoiceSelect({ invoices, value, onChange, name, defaultValue, required, placeholder = "Type to find an invoice", className = "input" }: Props) {
  const controlled = value !== undefined;
  const [inner, setInner] = useState<string>(defaultValue != null && defaultValue !== "" ? String(defaultValue) : "");
  const current = controlled ? value : inner;
  const selected = invoices.find((i) => String(i.id) === current);
  const selectedText = selected ? selected.label : current ? `Invoice ${current}` : "";

  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null); // null = show the chosen invoice, string = being typed
  const [hot, setHot] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [box, setBox] = useState<{ left: number; top: number; bottom: number; width: number; up: boolean } | null>(null);
  const listId = useId();

  const matches = useMemo(() => {
    const words = fold(text ?? "").split(/\s+/).filter(Boolean);
    if (words.length === 0) return invoices;
    return invoices.filter((i) => {
      const hay = fold(i.label);
      return words.every((w) => hay.includes(w));
    });
  }, [invoices, text]);

  // Place the list under the field (above it when there is no room below).
  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const r = inputRef.current?.getBoundingClientRect();
      if (!r) return;
      const room = window.innerHeight - r.bottom;
      setBox({ left: r.left, top: r.bottom, bottom: window.innerHeight - r.top, width: Math.max(r.width, 320), up: room < 220 && r.top > room });
    }
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [open]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-hot="true"]')?.scrollIntoView({ block: "nearest" });
  }, [hot, open, matches.length]);

  // Required: the form refuses to submit until an invoice is chosen.
  useEffect(() => {
    inputRef.current?.setCustomValidity(required && !current ? "Select an invoice from the list" : "");
  }, [required, current]);

  function choose(i: InvoiceOption) {
    const next = String(i.id);
    if (!controlled) setInner(next);
    onChange?.(next);
    setText(null);
    setOpen(false);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) setOpen(true);
      else setHot((h) => Math.min(matches.length - 1, h + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHot((h) => Math.max(0, h - 1));
    } else if (e.key === "Enter") {
      if (open) {
        e.preventDefault(); // never submits the form while the list is open
        if (matches.length > 0) choose(matches[Math.min(hot, matches.length - 1)]);
      }
    } else if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        e.stopPropagation(); // closes the list only, not a window it sits in
        setText(null);
        setOpen(false);
      }
    }
  }

  const shown = text ?? selectedText;

  return (
    <>
      {name && <input type="hidden" name={name} value={current} />}
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        spellCheck={false}
        className={className}
        placeholder={placeholder}
        value={shown}
        title={selectedText}
        onFocus={(e) => {
          e.currentTarget.select();
          setHot(0);
          setOpen(true);
        }}
        onChange={(e) => {
          setText(e.target.value);
          setHot(0);
          setOpen(true);
        }}
        onBlur={() => {
          // Leaving the field: what was typed but not chosen is dropped, the old choice stays.
          setText(null);
          setOpen(false);
        }}
        onKeyDown={onKeyDown}
      />
      {open &&
        box &&
        createPortal(
          <ul
            ref={listRef}
            id={listId}
            role="listbox"
            // mousedown (not click) so the field does not lose focus before the choice registers
            onMouseDown={(e) => e.preventDefault()}
            style={{
              position: "fixed",
              left: box.left,
              width: box.width,
              ...(box.up ? { bottom: box.bottom } : { top: box.top }),
              maxHeight: "16rem",
              zIndex: 1000,
            }}
            className="overflow-auto rounded-md border border-line bg-surface py-1 text-sm shadow-lg"
          >
            {matches.length === 0 && <li className="px-3 py-2 text-neutral-500">No open invoice matches</li>}
            {matches.map((i, n) => (
              <li
                key={i.id}
                role="option"
                aria-selected={String(i.id) === current}
                data-hot={n === hot}
                onMouseEnter={() => setHot(n)}
                onClick={() => choose(i)}
                className={`cursor-pointer px-3 py-1.5 ${String(i.id) === current ? "font-semibold" : ""}`}
                style={{ backgroundColor: n === hot ? "rgba(128,128,128,0.25)" : undefined }}
              >
                {i.label}
              </li>
            ))}
          </ul>,
          document.body
        )}
    </>
  );
}
