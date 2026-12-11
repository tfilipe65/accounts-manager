-- Monthly VAT returns.
-- The accountants file each VAT return and the amount is paid from the bank to the tax office (the VAT settlement account):
-- that payment IS the return. The app posts one closing journal per return:
--     Dr output VAT            the output VAT of the period(s)
--     Cr input VAT             the input VAT the return deducted  (= output VAT - amount paid)
--     Cr VAT settlement        the amount owed to the tax office  (= the amount paid; the payment clears it)
-- and moves the input VAT the return did NOT deduct from "VAT recoverable" to a holding account ("VAT under review").
-- Someone then confirms it, which moves it from the holding account to the company's costs.

CREATE TABLE vat_returns (
  id SERIAL PRIMARY KEY,
  period_from DATE NOT NULL,                 -- first day of the first month the return covers
  period_to DATE NOT NULL,                   -- last day of the last month; the journals are dated this day
  output_vat NUMERIC(14, 2) NOT NULL,
  input_vat NUMERIC(14, 2) NOT NULL,         -- all the input VAT on the documents of the period(s)
  paid NUMERIC(14, 2) NOT NULL,              -- the amount of the return (owed to the tax office)
  deducted NUMERIC(14, 2) NOT NULL,          -- output VAT - paid: the input VAT the return deducted
  not_deducted NUMERIC(14, 2) NOT NULL,      -- input VAT - deducted: paid on purchases, not recovered (a minus is a credit)
  confirmed_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,  -- how much of not_deducted has been moved to costs
  status TEXT NOT NULL CHECK (status IN ('held', 'confirmed')),
  closing_entry_id UUID,
  review_entry_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- What each return was made of: the bank payments to the tax office and the tax office's bills booked on the settlement
-- account. return_id NULL = looked at and set aside (not a return: e.g. a bill that settles the opening balance).
CREATE TABLE vat_return_items (
  id SERIAL PRIMARY KEY,
  return_id INTEGER REFERENCES vat_returns (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('bank', 'bill')),
  ref_id INTEGER NOT NULL,                   -- bank_transactions.id or purchase_invoice_lines.id
  amount NUMERIC(14, 2) NOT NULL,
  note TEXT,
  UNIQUE (kind, ref_id)
);

-- Where the confirmed non-deductible VAT goes (a cost account).
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS account_no_vat_cost INTEGER REFERENCES accounts (account_no);
