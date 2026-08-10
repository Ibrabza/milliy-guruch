-- 0017_supplier_payments.sql
-- The money owed *to* suppliers, which is the half of the ledger 0014 left out.
--
-- ---------------------------------------------------------------------------
-- Why this is a table and not a column
-- ---------------------------------------------------------------------------
--
-- 0014 gave customers a payment ledger and argued the case at length: a running
-- balance stored on the party drifts the moment anything writes to it outside
-- the one path meant to, so the balance is derived by summing rows instead.
-- Every word of that applies here with the sign reversed.
--
--   supplier paid = SUM(supplier_payments.amount)
--   supplier debt = SUM(posted, unvoided receipt line totals) - paid
--
-- `goods_receipt_id` is what makes "paid at the time of delivery" expressible
-- without inventing a second concept: money handed over when the goods arrive
-- points at the receipt it settles, money sent later against an outstanding
-- balance points at nothing. Both are the same kind of event and both count
-- towards the same total -- exactly as customer_payments.sales_order_id works.
--
-- The symmetry is deliberate and worth preserving. A reader who has understood
-- one of these two tables has understood the other, and the wholesale service
-- computes both balances with the same shape of query.

CREATE TABLE supplier_payments (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    -- RESTRICT: suppliers are soft deleted (0014) and appear on historical
    -- payments, so the row must stay resolvable forever.
    supplier_id      bigint         NOT NULL REFERENCES suppliers (id) ON DELETE RESTRICT,

    -- NULL means a standalone payment against the running balance rather than
    -- against one delivery. RESTRICT because deleting a receipt that has money
    -- recorded against it would silently change what we owe.
    goods_receipt_id bigint         REFERENCES goods_receipts (id) ON DELETE RESTRICT,

    amount           numeric(18, 2) NOT NULL,

    -- The day the money changed hands, which is not always the day the row was
    -- written -- back-dated entries happen. Reports use paid_on.
    paid_on          date           NOT NULL DEFAULT current_date,
    note             text,

    created_by       bigint         NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    created_at       timestamptz    NOT NULL DEFAULT now(),
    updated_at       timestamptz    NOT NULL DEFAULT now(),

    -- A zero or negative payment is always a bug. Money coming back from a
    -- supplier is a different event -- a supplier return -- and has its own
    -- document rather than a negative amount here.
    CONSTRAINT supplier_payments_amount_check CHECK (amount > 0)
);

-- The two queries that exist: a supplier's payment history, and the
-- paid-at-delivery figure for one receipt.
CREATE INDEX supplier_payments_supplier_idx
    ON supplier_payments (supplier_id, paid_on DESC);

CREATE INDEX supplier_payments_receipt_idx
    ON supplier_payments (goods_receipt_id)
    WHERE goods_receipt_id IS NOT NULL;

CREATE TRIGGER supplier_payments_set_updated_at
    BEFORE UPDATE ON supplier_payments
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE supplier_payments IS
    'Money paid to suppliers. The mirror of customer_payments: what we owe a supplier is the total of their posted, unvoided receipt lines minus the total here.';

COMMENT ON COLUMN supplier_payments.goods_receipt_id IS
    'The delivery this payment settled, when it was paid on arrival. NULL for a payment against the running balance. Reported as the income''s paidAtIncome rather than as a standalone payment, so the two never double-count.';

-- ---------------------------------------------------------------------------
-- Generated codes for counter-created suppliers
-- ---------------------------------------------------------------------------
--
-- `suppliers.code` is NOT NULL and unique because it is printed on documents,
-- and the counter's form asks for a name and a phone -- nothing that could
-- serve as one. This is the same problem 0015 solved for products (ART-) and
-- customers (CL-), and it gets the same answer for the same reasons: a separate
-- sequence, because an id is a database key and a code is a business
-- identifier, and deriving one from the other ties them together for good.
--
-- Note that the counter needs no such thing for phones or names: they are not
-- identifiers and are allowed to collide.

CREATE SEQUENCE wholesale_supplier_code_seq AS bigint START 1;

-- An existing installation may already have suppliers in the SUP- namespace.
-- Start past whatever is there so the first generated value cannot collide with
-- one somebody typed by hand.
SELECT setval(
    'wholesale_supplier_code_seq',
    GREATEST(
        1,
        COALESCE((SELECT MAX(NULLIF(regexp_replace(code, '^SUP-', ''), '')::bigint)
                    FROM suppliers
                   WHERE code ~ '^SUP-[0-9]+$'), 0) + 1
    ),
    false
);

-- On the counter's view of a supplier: it is a name and a phone, exactly as a
-- client is. `suppliers.phone` already exists (0003) and 0014 already built the
-- name index the listing needs (suppliers_active_name_idx), so nothing further
-- is required here. This note exists so the next reader does not go looking for
-- the migration that "must" have added them.
