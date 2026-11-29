"use client";

import { useEffect, useState } from "react";
import { suggestOpposite, type Suggestion } from "@/lib/actions/suggestion-actions";
import { formatMoney as fmt } from "@/lib/formatters";

/**
 * Under an entry that is on one side (debit or credit): the accounts that usually take the other side, as buttons.
 * Picking one adds the matching line, so nobody has to know which side is which.
 */
export default function OppositeSuggestions({
  kind,
  accountNo,
  side,
  amount,
  onPick,
  pickedAccountNo,
  pickLabel,
}: {
  kind: "opening" | "journal";
  accountNo: number | "";
  side: "debit" | "credit" | null;
  amount: number;
  onPick: (s: Suggestion) => void;
  pickedAccountNo?: number | null;
  /** What the button does, e.g. "adds the matching line". */
  pickLabel: string;
}) {
  const [list, setList] = useState<Suggestion[]>([]);
  useEffect(() => {
    let live = true;
    if (accountNo === "" || !side) {
      setList([]);
      return;
    }
    suggestOpposite({ kind, accountNo: Number(accountNo), side }).then((r) => live && setList(r)).catch(() => live && setList([]));
    return () => {
      live = false;
    };
  }, [kind, accountNo, side]);

  if (accountNo === "" || !side || amount <= 0 || list.length === 0) return null;
  const other = side === "debit" ? "credit" : "debit";
  return (
    <div className="flex flex-col gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
      <p>
        You put <strong>{fmt(amount)}</strong> on the <strong>{side}</strong> side. The other side (<strong>{other}</strong>) usually goes on one of these; pick one and it {pickLabel}:
      </p>
      <div className="flex flex-wrap gap-2">
        {list.map((s) => (
          <button
            key={s.account_no}
            type="button"
            onClick={() => onPick(s)}
            title={s.reason}
            className={`flex flex-col items-start rounded-md border px-3 py-1.5 text-left text-xs hover:bg-background ${
              pickedAccountNo === s.account_no ? "border-primary bg-background ring-1 ring-primary" : "border-line bg-surface"
            }`}
          >
            <span className="font-semibold text-primary">
              {s.account_no} {s.name}
            </span>
            <span className="italic text-neutral-500">{s.reason}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
