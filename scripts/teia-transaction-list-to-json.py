"""Reads the QuickBooks Online "Transaction List (all)" export (Excel, one row per transaction line, with Project and Customer) and writes
JSON for scripts\teia-project-links.mjs.

  python scripts\teia-transaction-list-to-json.py "<Transaction List (all).xlsx>" <output.json>
"""
import json
import re
import sys

import openpyxl

src, dst = sys.argv[1], sys.argv[2]
wb = openpyxl.load_workbook(src, read_only=True, data_only=True)
ws = wb.active
all_rows = list(ws.iter_rows(values_only=True))
# the columns are found by their header names (QuickBooks changes their order from one export to the next)
head_at = next(i for i, r in enumerate(all_rows) if r and r[0] == "Transaction date")
col = {str(h).strip(): i for i, h in enumerate(all_rows[head_at]) if h}
for need in ("Transaction date", "Transaction ID", "Transaction type", "Account Name", "Amount", "Project", "Customer", "Memo", "Number"):
    if need not in col:
        sys.exit(f"The export has no '{need}' column. In QuickBooks use Customize > Rows/Columns and tick Project, Customer, Memo and Number.")
get = lambda r, name: r[col[name]] if col[name] < len(r) else None
rows = []
for r in all_rows[head_at + 1:]:
    if get(r, "Transaction date") is None or get(r, "Transaction type") is None:
        continue
    no = get(r, "Number")
    no = "" if no is None else re.sub(r"\.0$", "", str(no))
    rows.append({"d": get(r, "Transaction date"), "id": get(r, "Transaction ID"), "type": get(r, "Transaction type"), "acct": get(r, "Account Name") or "", "amt": get(r, "Amount"), "proj": get(r, "Project") or "", "no": no, "cust": get(r, "Customer") or "", "memo": get(r, "Memo") or ""})
with open(dst, "w", encoding="utf-8") as f:
    json.dump(rows, f, ensure_ascii=False)
print(f"{len(rows)} rows written to {dst}")
