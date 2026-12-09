"""Reads a folder of QuickBooks Online report exports (Excel) and writes JSON the importer can read.

    python scripts/quickbooks-to-json.py <folder with the .xlsx files> <output folder>

Reads Journal.xlsx (every transaction with its lines), Customers.xlsx and Suppliers.xlsx. The other reports in the folder
(trial balance, balance sheet, profit and loss, general ledger) are not needed: the importer derives and checks all totals
from the journal itself. Nothing is written back to the Excel files. Output goes to a folder that is not tracked by git
(db/workbook-export/...), because it holds real company data.
"""
import json
import os
import re
import sys
import unicodedata
import warnings

import openpyxl

warnings.filterwarnings("ignore")

if len(sys.argv) != 3:
    sys.exit(__doc__)
src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)


# QuickBooks in Portuguese names the transaction types in Portuguese; the importer works with the English names.
TYPE_PT = {
    "conta": "Bill", "pagamento de conta": "Bill Payment (Cheque)", "despesas": "Expense", "despesa": "Expense", "fatura": "Invoice",
    "pagamento": "Payment", "credito do fornecedor": "Supplier Credit", "transferir": "Transfer", "transferencia": "Transfer",
    "deposito": "Deposit", "nota de credito": "Credit Note", "despesa de cheque": "Cheque Expense",
    "lancamento contabil": "Journal Entry", "reembolso": "Refund", "pagamento de impostos": "Tax Payment", "ajuste de impostos": "Tax Adjustment",
}


def plain(x):
    return "".join(c for c in unicodedata.normalize("NFD", str(x)) if unicodedata.category(c) != "Mn").lower().strip()


def english_type(t):
    if t is None:
        return t
    return TYPE_PT.get(plain(t), t)


def first_existing(*names):
    for n in names:
        if os.path.exists(os.path.join(src, n)):
            return n
    sys.exit("None of these files is in the folder: " + ", ".join(names))


def sheet(name):
    wb = openpyxl.load_workbook(os.path.join(src, name), read_only=True, data_only=True)
    return wb.active


# ---- Journal: one transaction = a dated first row plus its further lines; a row with no account is the balancing total
txs, cur = [], None
for i, r in enumerate(sheet(first_existing("Journal.xlsx", "Diário.xlsx")).iter_rows(values_only=True), 1):
    if i <= 4:
        continue
    _, date, typ, no, name, memo, acct, dr, cr = (list(r) + [None] * 9)[:9]
    if date is not None and not re.match(r"\d\d-\d\d-\d{4}$", str(date)):  # a page header ("Date" / "Data")
        continue
    typ = english_type(typ)
    if date is not None:
        cur = {"row": i, "date": date, "type": typ, "no": no, "name": name, "lines": []}
        txs.append(cur)
        cur["lines"].append({"memo": memo, "acct": acct, "dr": dr, "cr": cr})
    elif acct is None and memo is None and (dr is not None or cr is not None):
        continue  # the balancing total row
    elif cur is not None and (acct is not None or dr is not None or cr is not None):
        cur["lines"].append({"memo": memo, "acct": acct, "dr": dr, "cr": cr})
with open(os.path.join(out, "journal.json"), "w", encoding="utf-8") as f:
    json.dump(txs, f, ensure_ascii=False)
print("journal transactions:", len(txs))


# ---- contacts
def contacts(name, kind):
    rows = []
    for i, r in enumerate(sheet(name).iter_rows(values_only=True), 1):
        r = (list(r) + [None] * 8)[:8]
        if i <= 4 or r[1] is None or plain(r[1]) in ("customer", "supplier", "cliente", "fornecedor"):
            continue
        rows.append({"name": r[1], "phone": r[2], "email": r[3], "full_name": r[4], "address": r[5], "account_no": r[6] if kind == "supplier" else None})
    return rows


with open(os.path.join(out, "contacts.json"), "w", encoding="utf-8") as f:
    json.dump({"customers": contacts(first_existing("Customers.xlsx", "Clientes.xlsx"), "customer"), "suppliers": contacts(first_existing("Suppliers.xlsx", "Fornecedores.xlsx"), "supplier")}, f, ensure_ascii=False)
print("contacts written")
