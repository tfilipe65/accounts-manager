"""Reads the QuickBooks Online "Profit and Loss by Customer" export (Excel) and writes, for every PROJECT column, the income, cost of sales
and other expenses, as JSON for scripts\teia-project-links.mjs (--pl).

A project is a column that is directly followed by a "Total for <customer>" column (QuickBooks lists the customer, then its project,
then the customer's total). Customers without a project are not written.

  python scripts\teia-pl-by-customer-to-json.py "<Profit and Loss by Customer.xlsx>" <output.json>
"""
import json
import sys

import openpyxl

src, dst = sys.argv[1], sys.argv[2]
wb = openpyxl.load_workbook(src, data_only=True)
rows = [list(r) for r in wb.active.iter_rows(values_only=True)]
header_row = next(i for i, r in enumerate(rows) if r and r[0] in ("", None) and any(str(c).startswith("Total for") for c in r if c))
hdr = rows[header_row]


def value(label, col):
    for r in rows:
        if r[0] == label:
            return float(r[col] or 0)
    return 0.0


projects = []
for i, h in enumerate(hdr):
    if i == 0 or not h or str(h).startswith("Total"):
        continue
    nxt = hdr[i + 1] if i + 1 < len(hdr) else None
    if nxt and str(nxt).startswith("Total for"):
        projects.append({"name": str(h), "income": round(value("Total Income", i), 2), "cogs": round(value("Total Cost of Sales", i), 2), "expenses": round(value("Total Expenses", i), 2)})
with open(dst, "w", encoding="utf-8") as f:
    json.dump(projects, f, ensure_ascii=False)
print(f"{len(projects)} projects written to {dst}")
for p in projects:
    print(f"  {p['name']:32} income {p['income']:>14,.2f}  cost of sales {p['cogs']:>14,.2f}  expenses {p['expenses']:>10,.2f}")
