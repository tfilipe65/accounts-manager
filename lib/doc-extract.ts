// Reads a document (PDF or photo) into plain figures: a supplier bill or tax notice, a sales invoice, a wage receipt.
// This is the only file that talks to the outside service, so changing the provider means changing this file and
// lib/autofill-config.ts, nothing else. Everything it returns is a suggestion: the form is filled in and the person
// checks it before saving.

import type { AutofillConfig } from "@/lib/autofill-config";
import type { DocKind, ExtractedExpense, ExtractedSale, ExtractedPayslip, TaxKind } from "@/lib/doc-types";

export const ACCEPTED_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const MAX_BYTES = 10 * 1024 * 1024;

export class AutofillError extends Error {}

const COMMON_RULES = `Call the tool with what is printed on the document. Never invent a value: if something is not on the document use null.
Dates are YYYY-MM-DD. Amounts are plain numbers with a dot as decimal separator (1.234,50 on the document -> 1234.5). Documents are mostly Portuguese, sometimes English.`;

const nullableString = { type: ["string", "null"] };
const nullableNumber = { type: ["number", "null"] };

const KINDS: Record<DocKind, { tool: string; system: string; schema: Record<string, unknown> }> = {
  expense: {
    tool: "record_expense",
    system: `You read documents for a small company's accounts program. This one is either a SUPPLIER BILL (a bill the company received) or a TAX NOTICE (an "aviso" or "documento de pagamento" from the tax office, Autoridade Tributária, or from Segurança Social, asking for a payment).
${COMMON_RULES}
- supplier_* is the party that ISSUED the document (the seller, or the tax office / Social Security), not the company receiving it.
- date is the issue date of the document, not the due date.
- invoice_number is exactly as printed (e.g. "FT 2026/123"). For a tax notice use the payment reference printed on it.
- doc_type is "Credit Note" for a nota de crédito, otherwise "Invoice". On a credit note amounts are negative.
- lines: one per line of the bill, or per VAT rate if long. amount_inc_vat is the line total INCLUDING VAT (add the VAT yourself if the bill shows amounts without it). vat_perc is a fraction (23% -> 0.23, exempt -> 0).
- total_inc_vat is the grand total printed.
- TAX NOTICE: set tax_kind (iva = IVA/VAT; irc = corporate income tax incl. payments on account and the final payment; tsu = Social Security contributions; dmr = IRS withheld from EMPLOYEES' pay (DMR, declaração mensal de remunerações); ret = the monthly payment order for retentions (retenções na fonte) the company withheld from invoices of suppliers and self-employed people, which is separate from the DMR; imi, iuc; other = any other tax) and tax_period (the period it is for: "2026-11" for a month, "2026-Q3" for a quarter, "2026" for a year). Give ONE line: description naming the tax and period, vat_perc 0, amount_inc_vat the total to pay.
- A normal supplier bill has tax_kind null and tax_period null.`,
    schema: {
      supplier_name: nullableString,
      supplier_vat_number: nullableString,
      invoice_number: nullableString,
      date: nullableString,
      doc_type: { type: "string", enum: ["Invoice", "Credit Note"] },
      tax_kind: { type: ["string", "null"], enum: ["iva", "irc", "tsu", "dmr", "ret", "imi", "iuc", "other", null] },
      tax_period: nullableString,
      lines: {
        type: "array",
        items: {
          type: "object",
          properties: { description: { type: "string" }, vat_perc: { type: "number" }, amount_inc_vat: { type: "number" } },
          required: ["description", "vat_perc", "amount_inc_vat"],
        },
      },
      total_inc_vat: nullableNumber,
    },
  },
  sales: {
    tool: "record_sales_invoice",
    system: `You read a SALES INVOICE that the company issued to a customer, for a small accounts program.
${COMMON_RULES}
- customer_* is the party being billed (the buyer), not the company that issued the invoice.
- invoice_number is exactly as printed. date is the invoice date, not the due date.
- doc_type: "Credit Note" for a nota de crédito (then quantities or prices are negative), "Proforma" for a fatura pró-forma, otherwise "Invoice".
- lines: one per line. price_ex_vat is the unit price WITHOUT VAT. discount_perc is a fraction (10% -> 0.1, none -> 0). vat_perc is a fraction (23% -> 0.23, exempt -> 0).
- total_inc_vat is the grand total printed.`,
    schema: {
      customer_name: nullableString,
      customer_vat_number: nullableString,
      invoice_number: nullableString,
      date: nullableString,
      doc_type: { type: "string", enum: ["Invoice", "Credit Note", "Proforma"] },
      lines: {
        type: "array",
        items: {
          type: "object",
          properties: {
            description: { type: "string" },
            quantity: { type: "number" },
            price_ex_vat: { type: "number" },
            discount_perc: { type: "number" },
            vat_perc: { type: "number" },
          },
          required: ["description", "quantity", "price_ex_vat", "discount_perc", "vat_perc"],
        },
      },
      total_inc_vat: nullableNumber,
    },
  },
  payslip: {
    tool: "record_payslip",
    system: `You read a WAGE RECEIPT (recibo de vencimento / payslip) for one employee, for a small accounts program.
${COMMON_RULES}
- date is the pay date; if only the month is shown use the last day of that month.
- base_salary is the base monthly salary (vencimento base). holiday_pay and christmas_pay are the holiday and Christmas allowances (subsídio de férias / de Natal) paid in this month, null if not paid.
- gross_total is everything earned before deductions, including any allowances (meal allowance, overtime) not listed above.
- irs_withheld is the IRS withholding (retenção de IRS). employee_ss is the employee's social security contribution (TSU 11%). net_pay is the net amount paid (líquido).`,
    schema: {
      employee_name: nullableString,
      employee_vat_number: nullableString,
      employee_ss_number: nullableString,
      date: nullableString,
      base_salary: nullableNumber,
      holiday_pay: nullableNumber,
      christmas_pay: nullableNumber,
      gross_total: nullableNumber,
      irs_withheld: nullableNumber,
      employee_ss: nullableNumber,
      net_pay: nullableNumber,
    },
  },
};

export type Extracted<K extends DocKind> = K extends "expense" ? ExtractedExpense : K extends "sales" ? ExtractedSale : ExtractedPayslip;

type ToolDef = { name: string; description: string; input_schema: unknown };
type ToolUse = { name: string; input: Record<string, unknown> } | { name: null; text: string };

/** One call to the reading service. Returns the tool the model called with its input, or what it said if it called none. */
async function callReader(system: string, tools: ToolDef[], file: { bytes: Buffer; mime: string }, instruction: string, cfg: AutofillConfig): Promise<ToolUse> {
  const data = file.bytes.toString("base64");
  const block =
    file.mime === "application/pdf"
      ? { type: "document", source: { type: "base64", media_type: file.mime, data } }
      : { type: "image", source: { type: "base64", media_type: file.mime, data } };

  let res: Response;
  try {
    res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": cfg.apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model: cfg.model,
        max_tokens: 2500,
        system,
        tools,
        tool_choice: { type: "auto" }, // this model does not accept a forced tool; the instruction tells it to call one
        messages: [{ role: "user", content: [block, { type: "text", text: instruction }] }],
      }),
      signal: AbortSignal.timeout(90_000),
    });
  } catch {
    throw new AutofillError("The reading service did not answer. Check the internet connection and try again.");
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new AutofillError("The autofill key was refused. Ask the administrator to check it.");
    if (res.status === 429) throw new AutofillError("The reading service is busy or its limit is used up. Try again in a minute.");
    // The service says what it did not like (never contains the key); shown to the administrator to help fix it.
    let detail = "";
    try {
      const e = (await res.json()) as { error?: { message?: string } };
      if (e.error?.message) detail = `: ${e.error.message.slice(0, 300)}`;
    } catch {
      // no readable detail
    }
    throw new AutofillError(`The reading service returned an error (${res.status})${detail}`);
  }
  const body = (await res.json()) as { content?: { type: string; name?: string; input?: unknown; text?: string }[] };
  const used = body.content?.find((c) => c.type === "tool_use" && c.input && typeof c.input === "object");
  if (used) return { name: used.name ?? "", input: used.input as Record<string, unknown> };
  return { name: null, text: (body.content?.find((c) => c.type === "text")?.text ?? "").slice(0, 200) };
}

const toolDef = (k: (typeof KINDS)[DocKind]): ToolDef => ({
  name: k.tool,
  description: "Record the data printed on the document.",
  input_schema: { type: "object", properties: k.schema, required: Object.keys(k.schema) },
});

const clean = (kind: DocKind, raw: Record<string, unknown>) => (kind === "expense" ? cleanExpense(raw) : kind === "sales" ? cleanSale(raw) : cleanPayslip(raw));

/** The kind of document is already known (a form that takes one kind). */
export async function extractDocument<K extends DocKind>(kind: K, file: { bytes: Buffer; mime: string }, cfg: AutofillConfig): Promise<Extracted<K>> {
  const k = KINDS[kind];
  const r = await callReader(k.system, [toolDef(k)], file, `Read this document and record it by calling the ${k.tool} tool. Do not answer in text.`, cfg);
  if (r.name !== k.tool) throw new AutofillError("Could not read anything from that file. Is it the right kind of document?");
  return clean(kind, r.input) as Extracted<K>;
}

/** The kind is not known (the Documents page): the reader decides whether it is a bill or tax notice, or a sales invoice. */
export async function extractAny(
  file: { bytes: Buffer; mime: string },
  cfg: AutofillConfig,
  company: { name: string; vat: string | null },
): Promise<{ kind: DocKind; doc: ExtractedExpense | ExtractedSale | ExtractedPayslip }> {
  const system = `You read documents for the accounts program of one small company and decide what each document is, then record it by calling exactly ONE tool.
The company whose accounts these are: "${company.name}"${company.vat ? ` (VAT number ${company.vat})` : ""}. Its name and VAT number may be written slightly differently on the document.
- A bill or invoice issued BY someone else TO this company, or a payment notice from the tax office or Social Security: call record_expense.
- An invoice issued BY this company to a customer: call record_sales_invoice.
- Anything else (wage receipt or payslip, bank statement, quote, contract, letter, price list): call no tool and say in one short sentence what it is.

${KINDS.expense.system}

${KINDS.sales.system}`;
  // Wage receipts are not read here: these companies record net salaries and the DMR and TSU bills, and the payroll form would count the same cost twice.
  const kinds: DocKind[] = ["expense", "sales"];
  const r = await callReader(system, kinds.map((k) => toolDef(KINDS[k])), file, "Decide what this document is and record it by calling the matching tool.", cfg);
  if (r.name === null) throw new AutofillError(r.text ? `Not a bill, invoice or tax notice: ${r.text}` : "Could not tell what kind of document that is.");
  const kind = kinds.find((k) => KINDS[k].tool === r.name);
  if (!kind) throw new AutofillError("Could not tell what kind of document that is.");
  return { kind, doc: clean(kind, r.input) };
}

// Whatever came back is checked and tidied: a wrong shape becomes an empty field, never an exception in the form.
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const cents = (n: number) => Math.round(n * 100) / 100;
const isoDate = (v: unknown) => {
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) ? s : null;
};
const rows = (v: unknown) => (Array.isArray(v) ? v : []).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
const fraction = (v: unknown) => Math.min(Math.max(num(v) ?? 0, 0), 1);
const TAX_KINDS: TaxKind[] = ["iva", "irc", "tsu", "dmr", "ret", "imi", "iuc", "other"];

export function cleanExpense(raw: Record<string, unknown>): ExtractedExpense {
  const tax = TAX_KINDS.find((t) => t === raw.tax_kind) ?? null;
  return {
    supplier_name: str(raw.supplier_name),
    supplier_vat_number: str(raw.supplier_vat_number),
    invoice_number: str(raw.invoice_number),
    date: isoDate(raw.date),
    doc_type: raw.doc_type === "Credit Note" ? "Credit Note" : "Invoice",
    tax_kind: tax,
    tax_period: tax ? str(raw.tax_period) : null,
    lines: rows(raw.lines)
      .map((l) => ({ description: str(l.description) ?? "", vat_perc: fraction(l.vat_perc), amount_inc_vat: cents(num(l.amount_inc_vat) ?? 0) }))
      .filter((l) => l.amount_inc_vat !== 0),
    total_inc_vat: num(raw.total_inc_vat),
  };
}

export function cleanSale(raw: Record<string, unknown>): ExtractedSale {
  return {
    customer_name: str(raw.customer_name),
    customer_vat_number: str(raw.customer_vat_number),
    invoice_number: str(raw.invoice_number),
    date: isoDate(raw.date),
    doc_type: raw.doc_type === "Credit Note" || raw.doc_type === "Proforma" ? raw.doc_type : "Invoice",
    lines: rows(raw.lines)
      .map((l) => ({
        description: str(l.description) ?? "",
        quantity: num(l.quantity) ?? 1,
        price_ex_vat: num(l.price_ex_vat) ?? 0,
        discount_perc: fraction(l.discount_perc),
        vat_perc: fraction(l.vat_perc),
      }))
      .filter((l) => l.price_ex_vat !== 0 && l.quantity !== 0),
    total_inc_vat: num(raw.total_inc_vat),
  };
}

export function cleanPayslip(raw: Record<string, unknown>): ExtractedPayslip {
  const pos = (v: unknown) => {
    const n = num(v);
    return n == null ? null : cents(Math.abs(n));
  };
  return {
    employee_name: str(raw.employee_name),
    employee_vat_number: str(raw.employee_vat_number),
    employee_ss_number: str(raw.employee_ss_number),
    date: isoDate(raw.date),
    base_salary: pos(raw.base_salary),
    holiday_pay: pos(raw.holiday_pay),
    christmas_pay: pos(raw.christmas_pay),
    gross_total: pos(raw.gross_total),
    irs_withheld: pos(raw.irs_withheld),
    employee_ss: pos(raw.employee_ss),
    net_pay: pos(raw.net_pay),
  };
}
