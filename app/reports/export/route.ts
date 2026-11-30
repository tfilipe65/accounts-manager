import { NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { getEffectiveReportingYear } from "@/lib/reporting-year";
import { getInvoiceReport, getMoneyStatement } from "@/lib/actions/report-actions";
import { listBankAccounts } from "@/lib/actions/banking-actions";
import { parseReportQuery } from "@/lib/report-params";
import { csvResponse, toCsv } from "@/lib/csv";
import { getLabels } from "@/lib/labels";

// /reports/export?<same filters as the page>&view=summary|documents|bank
export async function GET(req: NextRequest) {
  if (!(await getSession())) return new Response("Sign in first", { status: 401 });
  const q = Object.fromEntries(req.nextUrl.searchParams.entries());
  const year = await getEffectiveReportingYear();
  const { view, params, bankAccountId, allBanks } = parseReportQuery(q, year);
  const what = req.nextUrl.searchParams.get("view");
  const money = (n: number) => n.toFixed(2);

  if (view === "bank") {
    // the bank and cash statement: one account, or all of them, optionally for one property (same choices as the page)
    const banks = await listBankAccounts(undefined, true);
    const bank = banks.find((b) => b.id === bankAccountId) ?? banks[0];
    const statement = allBanks || bank ? await getMoneyStatement(params.from, params.to, params.projectId, allBanks ? null : (bank?.id ?? null)) : null;
    if (!statement) return new Response("No account", { status: 404 });
    const body = toCsv(
      ["Date", "Description", "Linked to", "Client / supplier", "Property", "Account", "In", "Out", "Balance"],
      [
        ["", "Opening balance", "", "", "", "", "", "", money(statement.broughtForward)],
        ...statement.rows.map((t) => [t.date, t.description, t.link_label, t.party, t.property, t.bank, t.inn ? money(t.inn) : "", t.out ? money(t.out) : "", money(t.balance)]),
        ["", "Closing balance", "", "", "", "", money(statement.totalIn), money(statement.totalOut), money(statement.closing)],
      ]
    );
    return csvResponse(`${statement.account?.name ?? "All accounts"} ${params.from} to ${params.to}.csv`, body);
  }

  const report = await getInvoiceReport(params);
  const name = `${view === "income" ? "Income" : "Expenses"} ${params.from} to ${params.to}`;
  if (what === "summary") {
    return csvResponse(
      `${name} by ${params.groupBy}.csv`,
      toCsv(
        ["Group", "Documents", "Net", (await getLabels()).tax, "Total"],
        report.groups.map((g) => [g.label, g.count, money(g.net), money(g.vat), money(g.gross)])
      )
    );
  }
  return csvResponse(
    `${name}.csv`,
    toCsv(
      ["Date", "Number", "Type", view === "income" ? "Client" : "Supplier", "Net", (await getLabels()).tax, "Total", "Outstanding (whole invoice)"],
      report.documents.map((d) => [d.date, d.number, d.docType, d.party, money(d.net), money(d.vat), money(d.gross), money(d.invoiceOutstanding)])
    )
  );
}
