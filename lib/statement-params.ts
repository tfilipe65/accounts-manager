// Reads the Client Statement of Account filters out of a page or export URL, with the reporting year as the default period.

import type { StatementParams } from "@/lib/actions/client-statement-actions";
import type { ReportQuery } from "@/lib/report-params";

const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? "") : (v ?? ""));
const int = (v: string): number | null => (v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

export function parseStatementQuery(q: ReportQuery, year: number): StatementParams {
  const groupBy = (["account", "month"].includes(one(q.group)) ? one(q.group) : "project") as StatementParams["groupBy"];
  return {
    from: isDate(one(q.from)) ? one(q.from) : `${year}-01-01`,
    to: isDate(one(q.to)) ? one(q.to) : `${year}-12-31`,
    ownerId: int(one(q.owner)),
    projectId: int(one(q.project)),
    accountNo: int(one(q.account)),
    groupBy,
  };
}
