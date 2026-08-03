-- 0007_sales_orders.sql
-- Sales orders, their lines, and stock reservations.
--
-- A sales order moves no stock by itself. It reserves stock; shipments (0008)
-- are what write to the ledger.

CREATE SEQUENCE sales_order_number_seq;

CREATE TABLE sales_orders (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    document_number text               NOT NULL
        DEFAULT next_document_number('SO', 'sales_order_number_seq'),

    -- RESTRICT: customers are soft deleted and appear on historical orders.
    customer_id     bigint             NOT NULL REFERENCES customers (id)  ON DELETE RESTRICT,
    -- The order ships from exactly one warehouse.
    warehouse_id    bigint             NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
    -- Snapshot of which list priced this order, for later "why this price?".
    price_list_id   bigint             REFERENCES price_lists (id) ON DELETE RESTRICT,

    status          sales_order_status NOT NULL DEFAULT 'draft',
    order_date      date               NOT NULL DEFAULT current_date,
    required_date   date,
    notes           text,

    created_by      bigint             NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    confirmed_at    timestamptz,
    cancelled_at    timestamptz,

    created_at      timestamptz        NOT NULL DEFAULT now(),
    updated_at      timestamptz        NOT NULL DEFAULT now(),

    CONSTRAINT sales_orders_document_number_key UNIQUE (document_number),

    -- Referenced by the composite FKs on shipments and stock_reservations, so
    -- that a child document can never name a different warehouse than its order.
    CONSTRAINT sales_orders_id_warehouse_key UNIQUE (id, warehouse_id),

    CONSTRAINT sales_orders_required_date_check
        CHECK (required_date IS NULL OR required_date >= order_date),
    CONSTRAINT sales_orders_cancelled_check
        CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

CREATE TABLE sales_order_lines (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- CASCADE: lines are part of the header. A draft order can be discarded
    -- wholesale; an order with shipments is protected by RESTRICT on shipments.
    sales_order_id   bigint         NOT NULL REFERENCES sales_orders (id) ON DELETE CASCADE,
    line_number      integer        NOT NULL,
    product_id       bigint         NOT NULL REFERENCES products (id) ON DELETE RESTRICT,

    quantity         numeric(18, 4) NOT NULL,
    unit_price       numeric(18, 4) NOT NULL,
    discount_percent numeric(5, 2)  NOT NULL DEFAULT 0,

    line_total       numeric(18, 2)
        GENERATED ALWAYS AS (round(quantity * unit_price * (1 - discount_percent / 100), 2)) STORED,

    -- Maintained by a trigger on shipment_lines (0008). The CHECK below is what
    -- makes over-shipping a database error rather than a support ticket.
    shipped_quantity numeric(18, 4) NOT NULL DEFAULT 0,

    created_at       timestamptz    NOT NULL DEFAULT now(),
    updated_at       timestamptz    NOT NULL DEFAULT now(),

    CONSTRAINT sales_order_lines_number_key   UNIQUE (sales_order_id, line_number),
    -- Targets for the composite FKs from shipment_lines and stock_reservations.
    CONSTRAINT sales_order_lines_id_order_key   UNIQUE (id, sales_order_id),
    CONSTRAINT sales_order_lines_id_product_key UNIQUE (id, product_id),

    CONSTRAINT sales_order_lines_quantity_check   CHECK (quantity > 0),
    CONSTRAINT sales_order_lines_unit_price_check CHECK (unit_price >= 0),
    CONSTRAINT sales_order_lines_discount_check   CHECK (discount_percent >= 0 AND discount_percent <= 100),
    CONSTRAINT sales_order_lines_shipped_check    CHECK (shipped_quantity >= 0 AND shipped_quantity <= quantity)
);

-- Requirement 8: orders by customer and date range.
CREATE INDEX sales_orders_customer_date_idx
    ON sales_orders (customer_id, order_date DESC, id DESC);

-- Company wide order book by date.
CREATE INDEX sales_orders_date_idx
    ON sales_orders (order_date DESC, id DESC);

-- The picking queue: small, hot, and read constantly.
CREATE INDEX sales_orders_open_idx
    ON sales_orders (warehouse_id, order_date)
    WHERE status IN ('confirmed', 'partially_shipped');

CREATE INDEX sales_order_lines_order_idx   ON sales_order_lines (sales_order_id);

-- Demand history for one product.
CREATE INDEX sales_order_lines_product_idx ON sales_order_lines (product_id);

SELECT attach_touch_trigger('sales_orders');
SELECT attach_touch_trigger('sales_order_lines');

-- ---------------------------------------------------------------------------
-- Reservations (requirement 5)
-- ---------------------------------------------------------------------------
-- A reservation is not a stock movement: nothing has physically moved, so
-- nothing belongs in the ledger. It only raises reserved_quantity, which lowers
-- available_quantity for everyone else.
CREATE TABLE stock_reservations (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    sales_order_id      bigint             NOT NULL,
    sales_order_line_id bigint             NOT NULL,
    product_id          bigint             NOT NULL REFERENCES products (id)   ON DELETE RESTRICT,
    warehouse_id        bigint             NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,

    quantity            numeric(18, 4)     NOT NULL,
    status              reservation_status NOT NULL DEFAULT 'active',
    released_at         timestamptz,

    created_by          bigint             NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    created_at          timestamptz        NOT NULL DEFAULT now(),
    updated_at          timestamptz        NOT NULL DEFAULT now(),

    CONSTRAINT stock_reservations_quantity_check CHECK (quantity > 0),
    CONSTRAINT stock_reservations_released_check
        CHECK ((status = 'active') OR (released_at IS NOT NULL)),

    -- The line must belong to the order named here...
    CONSTRAINT stock_reservations_line_order_fkey
        FOREIGN KEY (sales_order_line_id, sales_order_id)
        REFERENCES sales_order_lines (id, sales_order_id) ON DELETE CASCADE,

    -- ...the product must be the line's product...
    CONSTRAINT stock_reservations_line_product_fkey
        FOREIGN KEY (sales_order_line_id, product_id)
        REFERENCES sales_order_lines (id, product_id) ON DELETE CASCADE,

    -- ...and the warehouse must be the order's warehouse. Three composite
    -- foreign keys instead of a validation trigger: the database refuses to
    -- store a reservation that contradicts its order.
    CONSTRAINT stock_reservations_order_warehouse_fkey
        FOREIGN KEY (sales_order_id, warehouse_id)
        REFERENCES sales_orders (id, warehouse_id) ON DELETE CASCADE
);

-- One live reservation per order line; released and consumed rows accumulate
-- as history.
CREATE UNIQUE INDEX stock_reservations_one_active_per_line_idx
    ON stock_reservations (sales_order_line_id)
    WHERE status = 'active';

-- "How much of this product is reserved here, and by whom?"
CREATE INDEX stock_reservations_stock_idx
    ON stock_reservations (product_id, warehouse_id)
    WHERE status = 'active';

CREATE INDEX stock_reservations_order_idx ON stock_reservations (sales_order_id);

SELECT attach_touch_trigger('stock_reservations');

-- ---------------------------------------------------------------------------
-- Reservation rollup into stock_balances.reserved_quantity
-- ---------------------------------------------------------------------------
-- Same contract as the movement trigger: same transaction, delta based, and
-- SECURITY DEFINER so the application role never needs write access to
-- stock_balances.
CREATE OR REPLACE FUNCTION stock_reservations_apply()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_old numeric(18, 4) := 0;
    v_new numeric(18, 4) := 0;
BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        v_old := CASE WHEN OLD.status = 'active' THEN OLD.quantity ELSE 0 END;
    END IF;

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        v_new := CASE WHEN NEW.status = 'active' THEN NEW.quantity ELSE 0 END;
    END IF;

    -- Release against the old key first; an UPDATE may have moved the
    -- reservation to a different product or warehouse.
    IF v_old <> 0 THEN
        UPDATE stock_balances
           SET reserved_quantity = reserved_quantity - v_old,
               updated_at        = now()
         WHERE product_id = OLD.product_id
           AND warehouse_id = OLD.warehouse_id;
    END IF;

    IF v_new <> 0 THEN
        -- UPDATE first, for the same reason as the movement trigger: an
        -- ON CONFLICT DO UPDATE would evaluate the CHECK constraints against a
        -- proposed row of (quantity 0, reserved v_new) and reject every
        -- reservation, conflict or not.
        UPDATE stock_balances
           SET reserved_quantity = reserved_quantity + v_new,
               updated_at        = now()
         WHERE product_id   = NEW.product_id
           AND warehouse_id = NEW.warehouse_id;

        IF NOT FOUND THEN
            -- No balance row at all means no stock at all. The insert below
            -- proposes reserved > quantity and is refused by
            -- stock_balances_reserved_within_stock: you cannot reserve stock
            -- you do not hold.
            INSERT INTO stock_balances (product_id, warehouse_id, quantity, reserved_quantity)
            VALUES (NEW.product_id, NEW.warehouse_id, 0, v_new);
        END IF;
    END IF;

    RETURN NULL;
END;
$$;

CREATE TRIGGER stock_reservations_apply_to_balance
    AFTER INSERT OR UPDATE OR DELETE ON stock_reservations
    FOR EACH ROW EXECUTE FUNCTION stock_reservations_apply();

COMMENT ON TABLE stock_reservations IS
    'Soft hold on stock for a confirmed order line. Reservations never touch stock_movements -- reserving is a promise, not a physical move.';
