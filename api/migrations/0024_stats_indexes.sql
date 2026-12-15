-- 0024_stats_indexes.sql
-- Date-range indexes for the statistics dashboard (/api/stats).
--
-- Every dashboard query is "sum this table between two dates". Three of the
-- tables it reads were indexed for a different question -- "this customer's
-- payments", "this supplier's deliveries" -- with the party first and the date
-- second, which cannot serve a range scan across all parties. The other two
-- were already covered and are listed only so the next reader does not go
-- looking:
--
--   sales_orders.order_date   sales_orders_date_idx (0007)
--   expenses.spent_on         expenses_spent_on_idx (0019)
--
-- At one wholesaler's volume a sequential scan of any of these is milliseconds,
-- so none of this is urgent. It is cheap insurance against the dashboard being
-- the first screen to slow down as years of history accumulate, since it is
-- also the one screen whose every query spans the whole business.

-- customer_payments_customer_idx is (customer_id, paid_on): useless for
-- "every payment last month".
CREATE INDEX IF NOT EXISTS customer_payments_paid_on_idx
    ON customer_payments (paid_on);

-- Same shape on the supplier side (supplier_payments_supplier_idx).
CREATE INDEX IF NOT EXISTS supplier_payments_paid_on_idx
    ON supplier_payments (paid_on);

-- A delivery's date is COALESCE(received_at, posted_at, created_at) -- the
-- expression listIncomes reports, because received_at is optional on the
-- schema even though the counter always sets it. Indexing the expression
-- itself (immutable: COALESCE over three columns) is what lets the stats
-- service filter on exactly the date the screens show and still use an index.
-- Partial on posted receipts, the only ones any figure counts.
CREATE INDEX IF NOT EXISTS goods_receipts_effective_date_idx
    ON goods_receipts ((COALESCE(received_at, posted_at, created_at)))
    WHERE status = 'posted';
