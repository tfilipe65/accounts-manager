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
rows = []
for r in ws.iter_rows(min_row=6, values_only=True):
    if r[0] is None or r[2] is None:
        continue
    no = "" if r[6] is None else str(r[6])
    no = re.sub(r"\.0$", "", no)
    rows.append({"d": r[0], "id": r[1], "type": r[2], "acct": r[3] or "", "amt": r[4], "proj": r[5] or "", "no": no, "cust": r[7] or "", "memo": r[8] or ""})
with open(dst, "w", encoding="utf-8") as f:
    json.dump(rows, f, ensure_ascii=False)
print(f"{len(rows)} rows written to {dst}")
