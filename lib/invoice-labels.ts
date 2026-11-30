/**
 * "FT 2026/0062 — Name (3,705.32 due)", "(830.00 still due)" when part-paid, "(fully paid)" when settled.
 * A credit note not yet refunded or applied reads "(credit note, 123.00 to refund)".
 */
export function owedLabel(base: string, gross: number, paid: number): string {
  const owed = gross - paid;
  const m = (n: number) => n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (gross < 0 && owed <= -0.005) return `${base} (credit note, ${m(-owed)} to refund)`;
  if (owed < 0.005) return `${base} (fully paid)`;
  if (paid >= 0.005) return `${base} (${m(owed)} still due)`;
  return `${base} (${m(owed)} due)`;
}

/** An invoice offered in a dropdown: the label shown, and the description a payment of it starts with. */
export type InvoiceOption = { id: number; label: string; text?: string };

/**
 * The description a bank entry starts with when it is linked to an invoice. It is in Portuguese whatever the screen
 * language: it is what the bank statement and the accountant see.
 */
export function paymentText(kind: "sales" | "purchase", creditNote: boolean, invoiceNumber: string, name: string): string {
  if (creditNote) return `Reembolso de nota de crédito ${invoiceNumber} — ${name}`;
  return kind === "purchase" ? `Pagamento de fatura ${invoiceNumber} — ${name}` : `Recebimento de fatura ${invoiceNumber} — ${name}`;
}
