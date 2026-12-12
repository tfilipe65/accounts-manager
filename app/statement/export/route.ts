import { NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { getEffectiveReportingYear } from "@/lib/reporting-year";
import { getClientStatement } from "@/lib/actions/client-statement-actions";
import { parseStatementQuery } from "@/lib/statement-params";
import { csvResponse, toCsv } from "@/lib/csv";
import { getLabels } from "@/lib/labels";

// /statement/export?<same filters as the page>&view=summary|documents
export async function GET(req: NextRequest) {
  if (!(await getSession())) return new Response("Sign in first", { status: 401 });
  const q = Object.fromEntries(req.nextUrl.searchParams.entries());
  const params = parseStatementQuery(q, await getEffectiveReportingYear());
  const report = await getClientStatement(params);
  const money = (n: number) => n.toFixed(2);
  const name = `Statement of account ${params.from} to ${params.to}`;
  if (req.nextUrl.searchParams.get("view") === "summary") {
    return csvResponse(
      `${name} by ${params.groupBy}.csv`,
      toCsv(
        ["Group", "Transactions", "Income", "Top-ups", "Expenses", "Withdrawals", "Result"],
        report.groups.map((g) => [g.label, g.count, money(g.income), money(g.topUps), money(g.expenses), money(g.withdrawals), money(g.balance)])
      )
    );
  }
  const tax = (await getLabels()).tax;
  return csvResponse(
    `${name}.csv`,
    toCsv(
      ["Date", "Number", "Type", "Property ID", "Supplier / description", "Net", tax, "Total", "Outstanding (whole invoice)", "Balance"],
      [
        ["", "", "Balance brought forward", "", "", "", "", "", "", money(report.broughtForward)],
        ...report.rows.map((r) => [r.date, r.number, r.typeLabel, r.property, r.name, money(r.sNet), money(r.sVat), money(r.sGross), r.outstanding == null ? "" : money(r.outstanding), money(r.balance)]),
        ["", "", "Total / closing balance", "", "", money(report.totals.net), money(report.totals.vat), money(report.totals.gross), money(report.totals.outstanding), money(report.closing)],
      ]
    )
  );
}
