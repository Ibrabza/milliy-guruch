-- 0023_imported_customer_payments.sql
-- The marker the customer payment import needs, and the last of the set.
--
-- `supplier_payments` got this in 0022 and `customer_payments` did not, because
-- at that point nothing imported customer payments. That asymmetry was an
-- oversight rather than a decision: a wholesaler migrating off a spreadsheet
-- has a file of "who paid us what, when" exactly as often as they have the
-- supplier equivalent.
--
-- Payments move no stock, so this column buys nothing structural. It exists for
-- the reason its sibling does: an import that cannot be identified afterwards
-- cannot be undone, and every one of these files is uploaded by somebody who
-- may be about to upload it a second time.

ALTER TABLE customer_payments ADD COLUMN IF NOT EXISTS imported_at timestamptz;

CREATE INDEX IF NOT EXISTS customer_payments_imported_idx
    ON customer_payments (imported_at DESC)
    WHERE imported_at IS NOT NULL;

COMMENT ON COLUMN customer_payments.imported_at IS
    'Set when the payment came from a spreadsheet import. Lets a mistaken batch be found and removed. NULL for anything taken at the counter.';
