-- Tax payment reminders: so a tax deadline (the tax office charges penalties on late payment) is never forgotten.
-- The deadlines are worked out by the app (lib/tax-reminders.ts): IVA, DMR (IRS withheld), Social Security (TSU) and IRC.
-- A reminder is cleared when the payment is found in the books, or when someone marks it done / not applicable.

-- One row per tax: switched on or off, the day of the month it falls due, and for IVA the filing regime.
CREATE TABLE tax_reminder_settings (
  tax TEXT PRIMARY KEY CHECK (tax IN ('iva', 'dmr', 'tsu', 'irc')),
  enabled BOOLEAN NOT NULL DEFAULT true,
  due_day INTEGER CHECK (due_day BETWEEN 1 AND 31),
  regime TEXT CHECK (regime IN ('monthly', 'quarterly'))
);
INSERT INTO tax_reminder_settings (tax, enabled, due_day, regime) VALUES
  ('iva', true, 25, 'monthly'),
  ('dmr', true, 20, NULL),
  ('tsu', true, 20, NULL),
  ('irc', true, NULL, NULL);

-- A company that already enters its IVA as "IVA 09T.2026" (quarterly) starts on the quarterly regime.
UPDATE tax_reminder_settings SET regime = 'quarterly'
WHERE tax = 'iva' AND EXISTS (SELECT 1 FROM purchase_invoices WHERE invoice_number ~* '^IVA [0-9]{2}T[./][0-9]{4}');

-- Yearly taxes on a fixed date that someone types in (IUC, IMI instalments, ...).
CREATE TABLE tax_reminder_custom (
  id SERIAL PRIMARY KEY,
  label TEXT NOT NULL,
  month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
  day INTEGER NOT NULL CHECK (day BETWEEN 1 AND 31)
);

-- A reminder somebody has dealt with by hand: paid (done) or nothing to pay this time (na).
CREATE TABLE tax_reminder_marks (
  key TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('done', 'na')),
  note TEXT,
  marked_by TEXT,
  marked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Deadlines before this date are not reminded: the books were entered long after them.
ALTER TABLE app_settings ADD COLUMN IF NOT EXISTS tax_reminders_since DATE NOT NULL DEFAULT CURRENT_DATE;
