// Turns what was read from a document into what the form needs: which supplier / customer / employee it is, which account
// the lines usually go to, and what to look at before saving. Reads the database only; writes nothing.

import { query } from "@/lib/db";
import { accountNoByRole } from "@/lib/roles";
import { WITHHELD_METHOD_START } from "@/lib/account-rules";
import type { ExtractedExpense, ExtractedSale, ExtractedPayslip, ExpenseAutofill, SalesAutofill, PayslipAutofill, TaxKind } from "@/lib/doc-types";

const alnum = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** "PT 123 456 789" and "123456789" are the same number. */
const vatKey = (s: string) => alnum(s).replace(/^[A-Z]{2}(?=\d{8,})/, "");
const nameKey = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(lda|ltda|unipessoal|sa|s\.a|sociedade|limited|ltd|llc|inc|gmbh|bv)\b\.?/g, "")
    .replace(/[^a-z0-9]/g, "");
const cents = (n: number) => Math.round(n * 100) / 100;
/** Social Security (TSU), general regime: 11% is withheld from the employee, 23.75% is the employer's own, both of gross pay. */
const SS_EMPLOYEE = 0.11;
const SS_EMPLOYER = 0.2375;

type Party = { id: number; name: string; vat_number: string | null };

/** Finds a party by its tax number, then by exact name (ignoring accents, case and "Lda"). */
function findParty(list: Party[], vat: string | null, name: string | null): { id: number; by: "vat" | "name" } | null {
  if (vat) {
    const k = vatKey(vat);
    const hit = k.length >= 8 ? list.find((p) => p.vat_number && vatKey(p.vat_number) === k) : undefined;
    if (hit) return { id: hit.id, by: "vat" };
  }
  if (name) {
    const k = nameKey(name);
    const hits = k.length >= 4 ? list.filter((p) => nameKey(p.name) === k) : [];
    if (hits.length === 1) return { id: hits[0].id, by: "name" };
  }
  return null;
}

// ---------- supplier bills and tax notices ----------

const TAX_NAME: Record<TaxKind, string> = { iva: "IVA", irc: "IRC", tsu: "TSU", dmr: "DMR", ret: "Ret. IRS", imi: "IMI", iuc: "IUC", other: "Tax" };
/** Where each tax notice is booked, found by role (never by number), the same way in every company. */
async function taxAccountFor(tax: TaxKind): Promise<number | null> {
  const first = async (...roles: string[]) => {
    for (const r of roles) {
      const n = await accountNoByRole(r);
      if (n != null) return n;
    }
    return null;
  };
  switch (tax) {
    case "iva": return first("vat_settlement");
    case "irc": return first("income_tax");
    case "tsu": return first("employer_social_security_direct", "employer_social_security_office");
    case "dmr": return first("wages_direct", "wages_office");
    case "ret": return first("withholding_payable");
    case "imi":
    case "iuc": return (await query<{ account_no: number }>("SELECT account_no FROM accounts WHERE name ~* '\\m(IUC|IMI)\\M' ORDER BY account_no LIMIT 1"))[0]?.account_no ?? null;
    default: return null;
  }
}
/** What the person should know about how each notice is booked. */
const TAX_NOTE: Partial<Record<TaxKind, string>> = {
  dmr: "DMR (IRS on employees' pay): wages are entered at net pay, so this IRS was not recorded before. It is booked as a wages cost.",
  ret: "Retentions payment order: this pays the IRS Withheld debt created by the retention lines on supplier bills. It is not a cost.",
  tsu: "TSU: the employee's 11% and the employer's 23.75% are both costs, booked on wages and on employer social security.",
  iva: "IVA payment request: do NOT enter this as a bill. Pay it from Banks & Cash, posted to the VAT settlement account: the IVA Returns page and the tax reminders look for the payment there, and entering both would count it twice.",
};
const TAX_OFFICE: Partial<Record<TaxKind, RegExp>> = {
  iva: /tribut|financ|\bAT\b/i, irc: /tribut|financ|\bAT\b/i, dmr: /tribut|financ|\bAT\b/i, ret: /tribut|financ|\bAT\b/i, imi: /tribut|financ|\bAT\b|munic|c[aâ]mara/i, iuc: /tribut|financ|\bAT\b/i,
  tsu: /seguran[cç]a\s+social|igfss/i,
};

/** "IVA 11.2026" / "IVA 09T.2026" / "TSU 11.2026" / "DMR 11.2026": the names the tax reminders and the IVA Returns page look for. */
export function taxInvoiceNumber(kind: TaxKind, period: string | null, printed: string | null): string | null {
  const name = TAX_NAME[kind];
  const month = period?.match(/^(\d{4})-(\d{2})$/);
  const quarter = period?.match(/^(\d{4})-Q([1-4])$/i);
  if (kind === "iva" && quarter) return `IVA ${String(Number(quarter[2]) * 3).padStart(2, "0")}T.${quarter[1]}`;
  if ((kind === "iva" || kind === "tsu" || kind === "dmr" || kind === "ret") && month) return `${name} ${month[2]}.${month[1]}`;
  const tail = [period, printed].filter(Boolean).join(" ");
  return tail ? `${name} ${tail}`.trim() : null;
}

export async function matchExpense(doc: ExtractedExpense): Promise<ExpenseAutofill> {
  const warnings: string[] = [];
  const suppliers = await query<Party>("SELECT id, name, vat_number FROM suppliers ORDER BY name");
  const tax = doc.tax_kind;

  let supplier_id = findParty(suppliers, doc.supplier_vat_number, doc.supplier_name)?.id ?? null;
  if (supplier_id == null && tax && TAX_OFFICE[tax]) {
    const hits = suppliers.filter((s) => TAX_OFFICE[tax]!.test(s.name));
    if (hits.length === 1) supplier_id = hits[0].id;
  }
  if (supplier_id == null) {
    warnings.push(
      doc.supplier_name
        ? `The issuer on the document (${doc.supplier_name}${doc.supplier_vat_number ? `, ${doc.supplier_vat_number}` : ""}) is not in your suppliers. Pick one, or add it under Suppliers first.`
        : "The issuer could not be read. Pick the supplier."
    );
  }

  // A DMR, TSU or retentions notice is for a month that has already ended (it arrives around the 20th of the next month), so the
  // bill is dated the last day of the month it covers. That keeps each month's cost, and the IRS Withheld owed, in the right month.
  let billDate = doc.date;
  const covered = tax === "dmr" || tax === "tsu" || tax === "ret" ? doc.tax_period?.match(/^(\d{4})-(\d{2})$/) : null;
  if (covered) billDate = `${covered[1]}-${covered[2]}-${String(new Date(Date.UTC(Number(covered[1]), Number(covered[2]), 0)).getUTCDate()).padStart(2, "0")}`;
  const oldWay = billDate != null && billDate < WITHHELD_METHOD_START;
  let invoice_number = doc.invoice_number;
  let tax_account_no: number | null = null;
  if (tax) {
    const named = taxInvoiceNumber(tax, doc.tax_period, doc.invoice_number);
    if (named) invoice_number = named;
    else warnings.push("This looks like a tax notice but its period could not be read. Name the bill like \"IVA 11.2026\" so the tax reminders recognise it.");
    tax_account_no = tax === "ret" && oldWay ? null : await taxAccountFor(tax);
    if (billDate && billDate !== doc.date) warnings.push(`Dated ${billDate}, the last day of the month this notice covers (the notice itself is dated ${doc.date ?? "?"}), so the cost falls in the right month.`);
    if (tax === "ret" && oldWay) warnings.push("Retentions before January 2027 were not recorded on IRS Withheld, so this payment order is entered the old way, as a cost: choose the account. From January 2027 the order clears IRS Withheld.");
    warnings.push(`Tax notice (${TAX_NAME[tax]}): entered as a bill named "${invoice_number ?? "?"}", the name the tax reminders look for. ${tax === "ret" && oldWay ? "" : TAX_NOTE[tax] ?? "Check the account."}`);
  }

  // Where this supplier's earlier bills went: the account used most often (and its usual VAT) fills the lines.
  let usual: { account_no: number } | null = null;
  if (supplier_id != null && !tax) {
    const r = await query<{ account_no: number }>(
      `SELECT l.account_no FROM purchase_invoice_lines l JOIN purchase_invoices p ON p.id = l.purchase_invoice_id
        WHERE p.supplier_id = $1 AND l.account_no IS NOT NULL
        GROUP BY l.account_no ORDER BY COUNT(*) DESC, MAX(p.date) DESC LIMIT 1`,
      [supplier_id]
    );
    if (r[0]) usual = { account_no: Number(r[0].account_no) };
    else warnings.push("This supplier has no earlier bills, so the accounts are left for you to choose.");
  }

  if (supplier_id != null && invoice_number) {
    const dup = await query<{ id: number }>("SELECT id FROM purchase_invoices WHERE supplier_id = $1 AND lower(invoice_number) = lower($2) LIMIT 1", [supplier_id, invoice_number]);
    if (dup[0]) warnings.push(`A bill ${invoice_number} from this supplier is already entered (check it is not a duplicate).`);
  }
  if (!billDate) warnings.push("The date could not be read.");
  if (!invoice_number) warnings.push("The invoice number could not be read.");

  let lines = doc.lines.map((l) => ({ description: l.description, account_no: usual?.account_no ?? tax_account_no ?? 0, vat_perc: l.vat_perc, amount_inc_vat: l.amount_inc_vat }));

  // A TSU bill is the employee's 11% (really wages) plus the employer's 23.75% (employer social security). Both are costs here, so the bill
  // is split automatically: the employee's share on the matching wages account, the employer's on employer social security.
  if (tax === "tsu" && tax_account_no != null && lines.length > 0) {
    const role = (await query<{ role: string | null }>("SELECT role FROM accounts WHERE account_no = $1", [tax_account_no]))[0]?.role;
    const wagesRole = role === "employer_social_security_direct" ? "wages_direct" : role === "employer_social_security_office" ? "wages_office" : null;
    const wages = wagesRole ? await accountNoByRole(wagesRole) : null;
    const total = cents(lines.reduce((s, l) => s + l.amount_inc_vat, 0));
    if (wages != null && total > 0) {
      const employee = cents((total * SS_EMPLOYEE) / (SS_EMPLOYEE + SS_EMPLOYER));
      const label = doc.tax_period ? `TSU ${doc.tax_period}` : "TSU";
      lines = [
        { description: `${label}: employee contributions (11%, part of wages)`, account_no: wages, vat_perc: 0, amount_inc_vat: employee },
        { description: `${label}: employer contribution (23.75%)`, account_no: tax_account_no, vat_perc: 0, amount_inc_vat: cents(total - employee) },
      ];
      warnings.push(`Split at the standard rates: the employee's 11% (${employee.toFixed(2)}) on the wages account, the employer's 23.75% (${cents(total - employee).toFixed(2)}) on employer social security. Check it if some staff have other rates or this bill is a correction.`);
    }
  }
  // "Retenção" is IRS the company withheld from a subcontractor's invoice and owes the tax office. The retention line is booked to the
  // IRS Withheld account (to be paid later with the monthly retentions payment order); the service line stays on its cost account.
  const isRetention = (l: { description: string; amount_inc_vat: number }) => l.amount_inc_vat < 0 && /reten/i.test(l.description);
  const retention = lines.filter(isRetention);
  if (!tax && retention.length > 0 && oldWay) warnings.push("This bill has a retention but is dated before January 2027, when IRS Withheld starts: the retention line stays on the account you choose, as before.");
  if (!tax && retention.length > 0 && !oldWay) {
    const withheld = await accountNoByRole("withholding_payable");
    if (withheld != null) {
      lines = lines.map((l) => (isRetention(l) ? { ...l, account_no: withheld } : l));
      warnings.push("This bill has a retention (IRS withheld). The retention line is booked to the IRS Withheld account, to be paid to the tax office later with the monthly retentions payment order. Choose the cost account for the service line.");
    } else warnings.push("This bill has a retention but this company has no IRS Withheld account. Choose the account.");
    // does the retention match the rate printed on it?
    const held = cents(Math.abs(retention.reduce((t, l) => t + l.amount_inc_vat, 0)));
    const rate = Number((retention[0].description.match(/(\d+(?:[.,]\d+)?)\s*%/)?.[1] ?? "").replace(",", "."));
    // the retention is worked out on the amount BEFORE IVA
    const charged = cents(lines.filter((l) => !isRetention(l)).reduce((t, l) => t + l.amount_inc_vat / (1 + l.vat_perc), 0));
    if (rate > 0 && held > 0 && Math.abs(cents((charged * rate) / 100) - held) > 0.02) {
      warnings.push(`Retention: ${rate}% of the amount before IVA (${charged.toFixed(2)}) would be ${cents((charged * rate) / 100).toFixed(2)}, but ${held.toFixed(2)} is withheld (that is ${rate}% of ${cents((held * 100) / rate).toFixed(2)}). Check what the retention is calculated on, and whether the amounts and IVA were read correctly.`);
    }
  }

  const sum = cents(lines.reduce((s, l) => s + l.amount_inc_vat, 0));
  // Double-entry guard: the money may already have left the bank, entered on its own (not against a bill). Saving the bill and
  // then paying it again would count the cost twice.
  const billTotal = Math.abs(doc.total_inc_vat ?? sum);
  if (billTotal > 0 && billDate) {
    const paid = await query<{ d: string; description: string | null; bank: string }>(
      `SELECT bt.payment_date::text AS d, bt.description, ba.name AS bank FROM bank_transactions bt JOIN bank_accounts ba ON ba.id = bt.bank_account_id
        WHERE bt.transfer_id IS NULL AND bt.purchase_invoice_id IS NULL AND bt.sales_invoice_id IS NULL AND ABS(bt.out_amount + bt.out_vat - $1) < 0.005
          AND bt.payment_date BETWEEN $2::date - 45 AND $2::date + 60 ORDER BY bt.payment_date LIMIT 3`,
      [billTotal, billDate]
    );
    for (const p of paid) {
      warnings.push(`A bank payment of exactly ${billTotal.toFixed(2)} was already entered on ${p.d} (${p.bank}${p.description ? `, "${p.description}"` : ""}) and is not linked to any bill. If it is the payment of this bill, do not enter it twice: link that payment to the bill.`);
    }
  }
  if (lines.length === 0) warnings.push("No lines could be read. Enter them by hand.");
  else if (doc.total_inc_vat != null && Math.abs(sum - doc.total_inc_vat) > 0.02) warnings.push(`The lines add up to ${sum.toFixed(2)} but the total printed is ${doc.total_inc_vat.toFixed(2)}. Check the amounts.`);
  return { kind: "expense", doc: { ...doc, date: billDate }, supplier_id, invoice_number, lines, tax_account_no, warnings };
}

// ---------- sales invoices ----------

export async function matchSale(doc: ExtractedSale): Promise<SalesAutofill> {
  const warnings: string[] = [];
  const customers = await query<Party>("SELECT id, name, vat_number FROM customers ORDER BY name");
  const customer_id = findParty(customers, doc.customer_vat_number, doc.customer_name)?.id ?? null;
  if (customer_id == null) {
    warnings.push(
      doc.customer_name
        ? `The customer on the invoice (${doc.customer_name}${doc.customer_vat_number ? `, ${doc.customer_vat_number}` : ""}) is not in your clients. Pick one, or add it under Clients first.`
        : "The customer could not be read. Pick the client."
    );
  }

  // The income account this customer's earlier invoices used most.
  let usual = 0;
  if (customer_id != null) {
    const r = await query<{ account_no: number }>(
      `SELECT l.account_no FROM sales_invoice_lines l JOIN sales_invoices s ON s.id = l.sales_invoice_id
        WHERE s.customer_id = $1 AND l.account_no IS NOT NULL
        GROUP BY l.account_no ORDER BY COUNT(*) DESC, MAX(s.date) DESC LIMIT 1`,
      [customer_id]
    );
    usual = r[0] ? Number(r[0].account_no) : 0;
    if (!usual) warnings.push("This client has no earlier invoices, so the accounts are left for you to choose.");
    if (doc.invoice_number) {
      const dup = await query<{ id: number }>("SELECT id FROM sales_invoices WHERE lower(invoice_number) = lower($1) LIMIT 1", [doc.invoice_number]);
      if (dup[0]) warnings.push(`An invoice ${doc.invoice_number} is already entered (check it is not a duplicate).`);
    }
  }

  const products = await query<{ id: number; name: string }>("SELECT id, name FROM products_services");
  const lines = doc.lines.map((l) => {
    const p = products.find((x) => nameKey(x.name) === nameKey(l.description) && nameKey(l.description).length >= 3);
    return {
      product_service_id: p?.id ?? null,
      subject: l.description,
      quantity: l.quantity,
      price_ex_vat: l.price_ex_vat,
      discount_perc: l.discount_perc,
      vat_perc: l.vat_perc,
      account_no: usual,
    };
  });
  if (!doc.date) warnings.push("The date could not be read.");
  if (!doc.invoice_number) warnings.push("The invoice number could not be read.");
  if (lines.length === 0) warnings.push("No lines could be read. Enter them by hand.");
  else if (doc.total_inc_vat != null) {
    const total = cents(lines.reduce((s, l) => s + l.quantity * l.price_ex_vat * (1 - l.discount_perc) * (1 + l.vat_perc), 0));
    if (Math.abs(total - doc.total_inc_vat) > 0.05) warnings.push(`The lines add up to ${total.toFixed(2)} but the total printed is ${doc.total_inc_vat.toFixed(2)}. Check quantities, prices and discounts.`);
  }
  return { kind: "sales", doc, customer_id, lines, warnings };
}

// ---------- wage receipts ----------

export async function matchPayslip(doc: ExtractedPayslip): Promise<PayslipAutofill> {
  const warnings: string[] = [];
  const emps = await query<{ id: number; name: string; vat_number: string | null; ss: string | null }>("SELECT id, name, vat_number, social_security_number AS ss FROM employees");
  let hit = findParty(emps, doc.employee_vat_number, doc.employee_name);
  if (!hit && doc.employee_ss_number) {
    const k = alnum(doc.employee_ss_number);
    const e = k.length >= 8 ? emps.find((x) => x.ss && alnum(x.ss) === k) : undefined;
    if (e) hit = { id: e.id, by: "vat" };
  }
  const employee_id = hit?.id ?? null;
  const employee_name = employee_id != null ? (emps.find((e) => e.id === employee_id)?.name ?? null) : doc.employee_name;
  if (employee_id == null) warnings.push(`The employee on the receipt${doc.employee_name ? ` (${doc.employee_name})` : ""} is not in your list of employees.`);

  const holiday = doc.holiday_pay ?? 0;
  const christmas = doc.christmas_pay ?? 0;
  const gross = doc.gross_total ?? (doc.base_salary != null ? cents(doc.base_salary + holiday + christmas) : null);
  let form: PayslipAutofill["form"] = null;
  if (gross != null && gross > 0) {
    // The form takes salary + the two allowances; anything else earned (meal allowance, overtime) is added to the salary so the gross is right.
    const base = cents(gross - holiday - christmas);
    const extra = doc.base_salary != null ? cents(base - doc.base_salary) : 0;
    if (extra > 0.01) warnings.push(`The receipt shows ${extra.toFixed(2)} of other pay (allowances, overtime). It is included in the monthly salary field so the gross matches.`);
    form = {
      date: doc.date,
      base,
      holiday: doc.holiday_pay,
      christmas: doc.christmas_pay,
      irs_perc: doc.irs_withheld != null ? cents((doc.irs_withheld / gross) * 100) : null,
      employee_ss_perc: doc.employee_ss != null ? cents((doc.employee_ss / gross) * 100) : null,
    };
    if (doc.net_pay != null && doc.irs_withheld != null && doc.employee_ss != null) {
      const expected = cents(gross - doc.irs_withheld - doc.employee_ss);
      if (Math.abs(expected - doc.net_pay) > 0.02) warnings.push(`Gross less IRS and social security is ${expected.toFixed(2)}, but the receipt's net pay is ${doc.net_pay.toFixed(2)}: there is another deduction or addition that this form does not have.`);
    }
  } else {
    warnings.push("The gross pay could not be read. Enter it by hand.");
  }
  if (!doc.date) warnings.push("The pay date could not be read.");
  warnings.push("The employer's social security rate is not on a receipt: it stays at the usual rate. Check it.");
  return { kind: "payslip", doc, employee_id, employee_name, form, warnings };
}
