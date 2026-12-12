// The shapes passed between the reader (lib/doc-extract.ts), the matcher (lib/doc-match.ts), the upload endpoint and the
// forms. No database or server code here, so the forms can import it.

export type DocKind = "expense" | "sales" | "payslip";

export type TaxKind = "iva" | "irc" | "tsu" | "dmr" | "ret" | "imi" | "iuc" | "other";

/** A supplier bill, or a tax notice (an IVA / IRC / Social Security / IRS payment notice) that is entered as a bill. */
export type ExtractedExpense = {
  supplier_name: string | null;
  supplier_vat_number: string | null;
  /** As printed. For a tax notice: the payment reference. */
  invoice_number: string | null;
  /** YYYY-MM-DD */
  date: string | null;
  doc_type: "Invoice" | "Credit Note";
  /** Set when the document is a tax notice rather than a supplier bill. */
  tax_kind: TaxKind | null;
  /** The period a tax notice is for: "2026-11" (month) or "2026-Q3" (quarter) or "2026" (year). */
  tax_period: string | null;
  lines: { description: string; /** 0.23 for 23% */ vat_perc: number; /** gross, with VAT, negative on a credit note */ amount_inc_vat: number }[];
  total_inc_vat: number | null;
};

export type ExtractedSale = {
  customer_name: string | null;
  customer_vat_number: string | null;
  invoice_number: string | null;
  date: string | null;
  doc_type: "Invoice" | "Credit Note" | "Proforma";
  lines: { description: string; quantity: number; price_ex_vat: number; /** 0.1 for 10% */ discount_perc: number; vat_perc: number }[];
  total_inc_vat: number | null;
};

export type ExtractedPayslip = {
  employee_name: string | null;
  employee_vat_number: string | null;
  employee_ss_number: string | null;
  /** YYYY-MM-DD: the pay date, or the last day of the pay month */
  date: string | null;
  base_salary: number | null;
  holiday_pay: number | null;
  christmas_pay: number | null;
  /** Everything earned, before deductions (includes allowances not listed above). */
  gross_total: number | null;
  irs_withheld: number | null;
  employee_ss: number | null;
  net_pay: number | null;
};

type Common = { warnings: string[] };

export type ExpenseAutofill = Common & {
  kind: "expense";
  doc: ExtractedExpense;
  supplier_id: number | null;
  /** Invoice number to use: the bill's own, or for a tax notice "IVA 11.2026" etc. (the name the tax reminders look for). */
  invoice_number: string | null;
  lines: { description: string; account_no: number; vat_perc: number; amount_inc_vat: number }[];
  /** For a tax notice: the account that tax normally goes to, used only if the expense list allows it. */
  tax_account_no: number | null;
};

export type SalesAutofill = Common & {
  kind: "sales";
  doc: ExtractedSale;
  customer_id: number | null;
  lines: { product_service_id: number | null; subject: string; quantity: number; price_ex_vat: number; discount_perc: number; vat_perc: number; account_no: number }[];
};

export type PayslipAutofill = Common & {
  kind: "payslip";
  doc: ExtractedPayslip;
  employee_id: number | null;
  employee_name: string | null;
  /** What the payroll form takes. */
  form: { date: string | null; base: number; holiday: number | null; christmas: number | null; irs_perc: number | null; employee_ss_perc: number | null } | null;
};

export type AutofillResult = ExpenseAutofill | SalesAutofill | PayslipAutofill;
