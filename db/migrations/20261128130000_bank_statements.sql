-- Bank statement upload and reconciliation. Each accepted statement is recorded with the lines that were
-- reconciled, so uploading the same file (or an overlapping one) again never reconciles a line twice.
CREATE TABLE bank_statements (
  id SERIAL PRIMARY KEY,
  bank_account_id INTEGER NOT NULL REFERENCES bank_accounts(id),
  filename TEXT,
  closing_balance NUMERIC(14,2),
  closing_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE bank_statement_lines (
  id SERIAL PRIMARY KEY,
  statement_id INTEGER NOT NULL REFERENCES bank_statements(id) ON DELETE CASCADE,
  bank_account_id INTEGER NOT NULL REFERENCES bank_accounts(id),
  line_date DATE NOT NULL,
  description TEXT,
  amount NUMERIC(14,2) NOT NULL,
  balance NUMERIC(14,2),
  line_hash TEXT NOT NULL,
  -- the register entries this line was matched with or created
  transaction_ids INTEGER[] NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX bank_statement_lines_hash_idx ON bank_statement_lines (bank_account_id, line_hash);
