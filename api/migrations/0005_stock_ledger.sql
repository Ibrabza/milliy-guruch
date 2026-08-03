-- 0005_stock_ledger.sql
-- The append-only stock ledger and its cached rollup.
--
-- This is the core of the system. Everything else is a document that produces
-- rows here.

-- ---------------------------------------------------------------------------
-- stock_movements: append only, signed quantity
-- ---------------------------------------------------------------------------
CREATE TABLE stock_movements (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    -- RESTRICT on both: the ledger is the audit trail. Nothing that has ever
    -- moved stock may be deleted out from under it.
    product_id    bigint            NOT NULL REFERENCES products (id)   ON DELETE RESTRICT,
    warehouse_id  bigint            NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,

    movement_type movement_type     NOT NULL,

    -- SIGNED. Positive adds to the warehouse, negative removes from it.
    -- NUMERIC because rice is sold by the kilo and cable by the metre.
    quantity      numeric(18, 4)    NOT NULL,

    -- Valuation input, carried per movement so a future FIFO/average-cost
    -- layer has the raw data. NULL where cost is unknown (e.g. a transfer_in).
    unit_cost     numeric(18, 4),

    -- Polymorphic pointer back to the document that caused this movement.
    -- Deliberately NOT a foreign key -- see 0011, where a trigger validates the
    -- target exists, plus a delete guard on every document table.
    ref_type      movement_ref_type NOT NULL,
    ref_id        bigint            NOT NULL,
    ref_line_id   bigint,

    -- When the goods physically moved, which is not always when the row was
    -- written (back-dated postings happen). Reports use occurred_at.
    occurred_at   timestamptz       NOT NULL DEFAULT now(),

    created_by    bigint            NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    note          text,
    created_at    timestamptz       NOT NULL DEFAULT now(),
    updated_at    timestamptz       NOT NULL DEFAULT now(),

    -- A zero movement is always a bug.
    CONSTRAINT stock_movements_quantity_nonzero CHECK (quantity <> 0),

    CONSTRAINT stock_movements_unit_cost_check
        CHECK (unit_cost IS NULL OR unit_cost >= 0),

    -- The sign must agree with the type, so "receipt" can never subtract.
    CONSTRAINT stock_movements_sign_matches_type CHECK (
        CASE movement_type
            WHEN 'receipt'         THEN quantity > 0
            WHEN 'customer_return' THEN quantity > 0
            WHEN 'transfer_in'     THEN quantity > 0
            WHEN 'shipment'        THEN quantity < 0
            WHEN 'supplier_return' THEN quantity < 0
            WHEN 'write_off'       THEN quantity < 0
            WHEN 'transfer_out'    THEN quantity < 0
            WHEN 'adjustment'      THEN quantity <> 0
            ELSE false
        END
    ),

    -- The movement type must agree with the kind of document it points at.
    CONSTRAINT stock_movements_type_matches_ref CHECK (
        CASE movement_type
            WHEN 'receipt'         THEN ref_type = 'goods_receipt'
            WHEN 'shipment'        THEN ref_type = 'shipment'
            WHEN 'customer_return' THEN ref_type = 'return'
            WHEN 'supplier_return' THEN ref_type = 'return'
            WHEN 'write_off'       THEN ref_type = 'write_off'
            WHEN 'transfer_out'    THEN ref_type = 'transfer'
            WHEN 'transfer_in'     THEN ref_type = 'transfer'
            WHEN 'adjustment'      THEN ref_type = 'adjustment'
            ELSE false
        END
    )
);

COMMENT ON TABLE stock_movements IS
    'Append-only ledger. UPDATE, DELETE and TRUNCATE are blocked by trigger. Corrections are made by inserting a compensating movement (usually via an inventory_adjustment), never by editing history.';

-- Movement history for one product, newest first -- the most common report.
CREATE INDEX stock_movements_product_time_idx
    ON stock_movements (product_id, occurred_at DESC, id DESC);

-- Same, scoped to one warehouse; also the index that a balance recompute uses.
CREATE INDEX stock_movements_product_warehouse_time_idx
    ON stock_movements (product_id, warehouse_id, occurred_at DESC, id DESC);

-- "What moved in this warehouse today" -- the warehouse day book.
CREATE INDEX stock_movements_warehouse_time_idx
    ON stock_movements (warehouse_id, occurred_at DESC, id DESC);

-- Document -> its movements. Drives "show the stock effect of this shipment"
-- and the delete guards in 0011.
CREATE INDEX stock_movements_ref_idx
    ON stock_movements (ref_type, ref_id);

-- Company wide chronological reporting.
CREATE INDEX stock_movements_occurred_at_idx
    ON stock_movements (occurred_at DESC);

-- ---------------------------------------------------------------------------
-- Append-only enforcement
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION stock_movements_forbid_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'stock_movements is append-only: % is not permitted on this table', TG_OP
        USING
            ERRCODE = 'restrict_violation',
            HINT    = 'Insert a compensating movement (inventory_adjustment) instead of editing history.';
    RETURN NULL;
END;
$$;

CREATE TRIGGER stock_movements_no_mutation
    BEFORE UPDATE OR DELETE ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION stock_movements_forbid_mutation();

CREATE TRIGGER stock_movements_no_truncate
    BEFORE TRUNCATE ON stock_movements
    FOR EACH STATEMENT EXECUTE FUNCTION stock_movements_forbid_mutation();

-- Belt and braces: privileges as well as triggers. The table owner still
-- bypasses these, so run the application as a non-owner role.
REVOKE UPDATE, DELETE, TRUNCATE ON stock_movements FROM PUBLIC;

-- No touch trigger on this table: updated_at exists for schema uniformity
-- (requirement 6) but can never change, because UPDATE is blocked.

-- ---------------------------------------------------------------------------
-- stock_balances: cached rollup of the ledger
-- ---------------------------------------------------------------------------
CREATE TABLE stock_balances (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    product_id         bigint         NOT NULL REFERENCES products (id)   ON DELETE RESTRICT,
    warehouse_id       bigint         NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,

    -- Invariant: quantity = SUM(stock_movements.quantity) for this key.
    quantity           numeric(18, 4) NOT NULL DEFAULT 0,

    -- Physically present but promised to a confirmed sales order.
    reserved_quantity  numeric(18, 4) NOT NULL DEFAULT 0,

    -- Stored (not virtual) so it can be indexed for low-stock scans.
    available_quantity numeric(18, 4)
        GENERATED ALWAYS AS (quantity - reserved_quantity) STORED,

    last_movement_id   bigint         REFERENCES stock_movements (id) ON DELETE RESTRICT,

    created_at         timestamptz    NOT NULL DEFAULT now(),
    updated_at         timestamptz    NOT NULL DEFAULT now(),

    -- Requirement 4: one balance row per product per warehouse.
    CONSTRAINT stock_balances_product_warehouse_key UNIQUE (product_id, warehouse_id),

    -- Requirement 4: no negative stock, ever. This is the constraint that makes
    -- overselling impossible even if application logic is wrong -- the movement
    -- insert propagates here through a trigger and fails the whole transaction.
    CONSTRAINT stock_balances_quantity_non_negative CHECK (quantity >= 0),
    CONSTRAINT stock_balances_reserved_non_negative CHECK (reserved_quantity >= 0),

    -- You cannot promise more than you physically hold.
    CONSTRAINT stock_balances_reserved_within_stock CHECK (reserved_quantity <= quantity)
);

COMMENT ON TABLE stock_balances IS
    'Cached rollup keyed on (product_id, warehouse_id). Maintained exclusively by triggers in the same transaction as the movement insert. Verify with verify_stock_balances(); repair with rebuild_stock_balances().';

-- Current stock for one warehouse. INCLUDE makes the common listing an
-- index-only scan, and it is also the driver for the low-stock report.
CREATE INDEX stock_balances_warehouse_idx
    ON stock_balances (warehouse_id, product_id)
    INCLUDE (quantity, reserved_quantity, available_quantity);

-- Low stock and out of stock scans, cheapest first.
CREATE INDEX stock_balances_warehouse_available_idx
    ON stock_balances (warehouse_id, available_quantity);

-- "Where is this SKU held, and how much is free?"
CREATE INDEX stock_balances_product_available_idx
    ON stock_balances (product_id, available_quantity DESC);

SELECT attach_touch_trigger('stock_balances');

-- ---------------------------------------------------------------------------
-- The rollup trigger (requirement 2)
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER so that the application role can be denied INSERT/UPDATE/
-- DELETE on stock_balances entirely: the only way to change a balance is then
-- to insert a movement. See docs/schema.md, "Locking down the rollup".
-- UPDATE-then-INSERT rather than INSERT ... ON CONFLICT DO UPDATE.
--
-- This is not a style choice. ON CONFLICT DO UPDATE evaluates CHECK
-- constraints against the *proposed* insert tuple before the conflict is
-- detected, so a -50 shipment against an existing balance of 80 would be
-- checked as a row with quantity = -50 and rejected by
-- stock_balances_quantity_non_negative, even though the update path would
-- have produced a perfectly legal 30.
CREATE OR REPLACE FUNCTION stock_balances_apply_movement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    UPDATE stock_balances
       SET quantity         = quantity + NEW.quantity,
           last_movement_id = NEW.id,
           updated_at       = now()
     WHERE product_id   = NEW.product_id
       AND warehouse_id = NEW.warehouse_id;

    IF NOT FOUND THEN
        -- First ever movement for this (product, warehouse).
        BEGIN
            INSERT INTO stock_balances (product_id, warehouse_id, quantity, last_movement_id)
            VALUES (NEW.product_id, NEW.warehouse_id, NEW.quantity, NEW.id);
        EXCEPTION WHEN unique_violation THEN
            -- A concurrent transaction created the row first; fold into it.
            UPDATE stock_balances
               SET quantity         = quantity + NEW.quantity,
                   last_movement_id = NEW.id,
                   updated_at       = now()
             WHERE product_id   = NEW.product_id
               AND warehouse_id = NEW.warehouse_id;
        END;
    END IF;

    RETURN NULL;  -- AFTER trigger, return value ignored
END;
$$;

COMMENT ON FUNCTION stock_balances_apply_movement() IS
    'Applies one ledger row to the rollup. Runs in the same transaction as the INSERT, so stock_balances.quantity can never diverge from SUM(stock_movements.quantity). The UPDATE also takes the row lock that serialises concurrent movements for the same (product, warehouse).';

CREATE TRIGGER stock_movements_apply_to_balance
    AFTER INSERT ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION stock_balances_apply_movement();
