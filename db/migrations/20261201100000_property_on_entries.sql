-- Property management with owners' money (the Client Account company): every movement of money must say which
-- property (= which owner) it belongs to, so the money can be separated by owner without errors.
--
--  * A bank entry made straight to an account (an owner's top-up, a withdrawal, a fee) carries its property in
--    bank_transactions.project_id.
--  * A bank entry that pays or receives an invoice does NOT store a property: it follows the property on the invoice
--    lines. One source of truth, so the two can never disagree.
--  * bank_transaction_property answers "which property does this bank movement belong to" for both kinds. It is empty
--    for company-level movements (a transfer between our own accounts) and for a payment of an invoice that spans
--    several properties; the owner reports list those so they get fixed.
--  * projects gain the owner (a client) and the minimum balance the owner's account should keep.
--  * app_settings.property_required: when on, every bank entry and every invoice line must name a property.

ALTER TABLE bank_transactions ADD COLUMN project_id INTEGER REFERENCES projects(id);
CREATE INDEX bank_transactions_project_idx ON bank_transactions (project_id) WHERE project_id IS NOT NULL;

ALTER TABLE projects
  ADD COLUMN minimum_balance NUMERIC,
  ADD COLUMN owner_customer_id INTEGER REFERENCES customers(id);

ALTER TABLE app_settings ADD COLUMN property_required BOOLEAN NOT NULL DEFAULT false;

CREATE VIEW bank_transaction_property AS
SELECT bt.id AS bank_transaction_id,
       COALESCE(
         bt.project_id,
         CASE
           WHEN bt.sales_invoice_id IS NOT NULL THEN (
             SELECT CASE WHEN COUNT(*) = COUNT(l.project_id) AND COUNT(DISTINCT l.project_id) = 1 THEN MIN(l.project_id) END
             FROM sales_invoice_lines l WHERE l.sales_invoice_id = bt.sales_invoice_id)
           WHEN bt.purchase_invoice_id IS NOT NULL THEN (
             SELECT CASE WHEN COUNT(*) = COUNT(l.project_id) AND COUNT(DISTINCT l.project_id) = 1 THEN MIN(l.project_id) END
             FROM purchase_invoice_lines l WHERE l.purchase_invoice_id = bt.purchase_invoice_id)
         END
       ) AS project_id
FROM bank_transactions bt;
