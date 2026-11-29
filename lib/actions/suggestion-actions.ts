"use server";

// "What goes on the other side?" For someone who is not an accountant: after an account and an amount are entered on
// one side (debit or credit), suggest the accounts that usually take the opposite side. First what this company has done
// before (the same account paired in earlier entries), then what is usual for that kind of account.

import { query } from "@/lib/db";
import { requireSession } from "@/lib/auth";

export type Suggestion = { account_no: number; name: string; reason: string };

type Acc = { account_no: number; name: string; role: string | null; is_bank: boolean };

export async function suggestOpposite(input: {
  kind: "opening" | "journal";
  accountNo: number;
  side: "debit" | "credit";
}): Promise<Suggestion[]> {
  await requireSession();
  const { kind, accountNo, side } = input;
  if ((side !== "debit" && side !== "credit") || !Number.isInteger(accountNo)) return [];
  const accounts = await query<Acc>(
    `SELECT a.account_no, a.name, a.role, (ba.id IS NOT NULL) AS is_bank
     FROM accounts a LEFT JOIN bank_accounts ba ON ba.account_no = a.account_no
     ORDER BY a.account_no`
  );
  const byNo = new Map(accounts.map((a) => [a.account_no, a]));
  const out: Suggestion[] = [];
  const add = (no: number | undefined, reason: string) => {
    if (no == null || no === accountNo || out.some((s) => s.account_no === no)) return;
    const a = byNo.get(no);
    if (a) out.push({ account_no: a.account_no, name: a.name, reason });
  };

  // ---- 1. what this company did before
  const opposite = side === "debit" ? "credit" : "debit";
  const paired = await query<{ account_no: number; n: string }>(
    `SELECT je2.account_no, COUNT(*) AS n
     FROM journal_entries je
     JOIN journal_entries je2
       ON je2.id <> je.id
      AND (je2.entry_id = je.entry_id
           OR (je.entry_id IS NULL AND je2.entry_id IS NULL AND je2.date = je.date AND je2.description IS NOT DISTINCT FROM je.description))
     WHERE je.account_no = $1 AND je.${side} > 0 AND je2.${opposite} > 0
     GROUP BY je2.account_no ORDER BY n DESC LIMIT 4`,
    [accountNo]
  );
  for (const p of paired) add(p.account_no, `used with this account before (${p.n} ${Number(p.n) === 1 ? "time" : "times"})`);

  // the bank accounts that paid for it or received it (a bank entry on this account is the other side of that bank account)
  const banks = await query<{ account_no: number; n: string }>(
    `SELECT ba.account_no, COUNT(*) AS n
     FROM bank_transactions bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id
     WHERE bt.account_no = $1 AND ${side === "debit" ? "(bt.out_amount + bt.out_vat) > 0" : "(bt.in_amount + bt.in_vat) > 0"}
     GROUP BY ba.account_no ORDER BY n DESC LIMIT 2`,
    [accountNo]
  );
  for (const b of banks) add(b.account_no, `${side === "debit" ? "paid from" : "received into"} this bank account ${b.n} ${Number(b.n) === 1 ? "time" : "times"}`);

  // ---- 2. what is usual for this kind of account (groups by first digit; see lib/account-groups.ts)
  const group = Math.floor(accountNo / 1000);
  const sub = (n: number) => accounts.filter((a) => Math.floor(a.account_no / 100) === n);
  const bank = accounts.filter((a) => a.is_bank);
  const role = (r: string) => accounts.find((a) => a.role === r)?.account_no;
  const addAll = (list: Acc[], reason: string) => list.forEach((a) => add(a.account_no, reason));
  const loans = [...sub(65), ...sub(71)];

  if (kind === "opening") {
    if (side === "debit" && (group === 4 || group === 5)) {
      add(role("share_capital"), "the money the owners put in");
      add(role("retained_earnings"), "profit kept in the business from earlier years");
      addAll(loans, "money borrowed to pay for it");
      addAll(sub(61), "owed to a supplier for it");
    } else if ((side === "credit" && (group === 6 || group === 7 || group === 8)) || (side === "debit" && group === 8)) {
      addAll(bank, "money in the bank");
      addAll(sub(51), "what the business owns");
      addAll(sub(42), "what clients owe");
      addAll(sub(44), "stock on hand");
      if (side === "credit") add(role("retained_earnings"), "if it is a loss kept from earlier years");
    }
  } else {
    if (side === "debit" && (group === 2 || group === 3 || group === 9 || group === 4 || group === 5)) {
      addAll(bank, "paid from the bank");
      addAll(sub(61), "not paid yet: owed to a supplier");
      add(accounts.find((a) => a.account_no === 6504)?.account_no, "paid by an owner");
      addAll(loans, "paid with borrowed money");
    } else if (side === "debit" && (group === 6 || group === 7 || group === 8)) {
      addAll(bank, "paid from the bank");
    } else if (side === "debit" && group === 1) {
      addAll(bank, "refunded from the bank");
      addAll(sub(42), "taken off what a client owes");
    } else if (side === "credit" && group === 1) {
      addAll(bank, "money received in the bank");
      addAll(sub(42), "not paid yet: the client owes it");
    } else if (side === "credit" && (group === 6 || group === 7 || group === 8)) {
      addAll(bank, "money received in the bank");
      addAll(sub(51), "bought with it");
      addAll(sub(42), "what clients owe");
    } else if (side === "credit" && (group === 4 || group === 5)) {
      addAll(bank, "money received in the bank");
      addAll(sub(37), "a loss on it");
    } else if (side === "credit") {
      addAll(bank, "money back in the bank");
      addAll(sub(61), "taken off what is owed to a supplier");
    }
  }
  return out.slice(0, 6);
}
