-- Credit cards. A card is a bank account (its own register, its own ledger account) that is allowed to run below zero: the
-- balance is what is owed to the card company. Its ledger account sits with the short-term borrowings (a liability), so
-- the balance sheet shows the debt there and not as a negative bank balance. Paying the card is a transfer from the
-- current account; each purchase is an entry on the card account.
ALTER TABLE bank_accounts ADD COLUMN is_credit_card BOOLEAN NOT NULL DEFAULT false;
