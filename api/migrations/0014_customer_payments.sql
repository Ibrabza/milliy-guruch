-- ---------------------------------------------------------------------------
-- Customer payments: the money ledger
-- ---------------------------------------------------------------------------
--
-- Stock has an append-only ledger and a rollup; money had neither. The client
-- screens are built around a running "Долг / Оплачено" balance, and nothing in
-- the schema so far records that a customer handed over cash.
--
-- This is the money equivalent of stock_movements: one row per payment, never
-- updated, with the balance derived by summing rather than stored on the
-- customer. A stored balance would drift the moment anything wrote to it
-- outside the one path meant to, which is precisely the failure the stock
-- ledger is shaped to avoid.
--
--   client paid = SUM(customer_payments.amount)
--   client loan = SUM(posted order totals) - paid, floored at zero
--
-- sales_order_id is what makes "paid at the time of sale" expressible without a
-- second concept: a payment taken at the till points at the order it settles, a
-- payment against an outstanding balance points at nothing. Both are the same
-- kind of event and both count towards the same total.

CREATE TABLE customer_payments (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    -- RESTRICT: customers are soft deleted and appear on historical payments.
    customer_id    bigint         NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,

    -- NULL means a standalone payment against the running balance rather than
    -- against one sale. RESTRICT because deleting an order that has money
    -- recorded against it would silently change what a customer owes.
    sales_order_id bigint         REFERENCES sales_orders (id) ON DELETE RESTRICT,

    amount         numeric(18, 2) NOT NULL,

    -- The day the money changed hands, which is not always the day the row was
    -- written -- back-dated entries happen. Reports use paid_on.
    paid_on        date           NOT NULL DEFAULT current_date,
    note           text,

    created_by     bigint         NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    created_at     timestamptz    NOT NULL DEFAULT now(),
    updated_at     timestamptz    NOT NULL DEFAULT now(),

    -- A zero or negative payment is always a bug. A refund is a different
    -- event and would need its own type rather than a negative amount here.
    CONSTRAINT customer_payments_amount_check CHECK (amount > 0)
);

-- The two queries that exist: a customer's payment history, and the
-- paid-at-sale figure for one order.
CREATE INDEX customer_payments_customer_idx
    ON customer_payments (customer_id, paid_on DESC);

CREATE INDEX customer_payments_order_idx
    ON customer_payments (sales_order_id)
    WHERE sales_order_id IS NOT NULL;

CREATE TRIGGER customer_payments_set_updated_at
    BEFORE UPDATE ON customer_payments
    FOR EACH ROW EXECUTE FUNCTION set_updated_at();
