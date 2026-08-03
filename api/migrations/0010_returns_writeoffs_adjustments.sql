-- 0010_returns_writeoffs_adjustments.sql
-- The three remaining documents that move stock:
--   returns              -- goods back from a customer, or back to a supplier
--   write_offs           -- damage, expiry, theft, shrinkage
--   inventory_adjustments -- stock count corrections
--
-- Adjustments exist because the ledger is append-only: a mis-keyed movement can
-- only be corrected by a new, signed movement, and that movement needs a
-- document to point at.

-- ---------------------------------------------------------------------------
-- Returns (both directions in one table)
-- ---------------------------------------------------------------------------
CREATE SEQUENCE return_number_seq;

CREATE TABLE returns (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    document_number  text             NOT NULL
        DEFAULT next_document_number('RT', 'return_number_seq'),

    direction        return_direction NOT NULL,
    warehouse_id     bigint           NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,

    -- Exactly one counterparty, decided by direction (CHECK below).
    customer_id      bigint           REFERENCES customers (id) ON DELETE RESTRICT,
    supplier_id      bigint           REFERENCES suppliers (id) ON DELETE RESTRICT,

    -- Optional provenance. RESTRICT so the original document survives.
    sales_order_id   bigint           REFERENCES sales_orders (id)  ON DELETE RESTRICT,
    goods_receipt_id bigint           REFERENCES goods_receipts (id) ON DELETE RESTRICT,

    status           document_status  NOT NULL DEFAULT 'draft',
    reason           text,
    returned_at      timestamptz,

    created_by       bigint           NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    posted_by        bigint           REFERENCES users (id) ON DELETE RESTRICT,
    posted_at        timestamptz,

    created_at       timestamptz      NOT NULL DEFAULT now(),
    updated_at       timestamptz      NOT NULL DEFAULT now(),

    CONSTRAINT returns_document_number_key UNIQUE (document_number),

    -- A customer return has a customer and no supplier, and vice versa.
    CONSTRAINT returns_counterparty_check CHECK (
        (direction = 'customer_return' AND customer_id IS NOT NULL AND supplier_id IS NULL)
        OR (direction = 'supplier_return' AND supplier_id IS NOT NULL AND customer_id IS NULL)
    ),

    -- Provenance must match the direction too.
    CONSTRAINT returns_source_document_check CHECK (
        (direction = 'customer_return' AND goods_receipt_id IS NULL)
        OR (direction = 'supplier_return' AND sales_order_id IS NULL)
    ),

    CONSTRAINT returns_posted_fields_check CHECK (
        (status = 'posted' AND posted_by IS NOT NULL AND posted_at IS NOT NULL)
        OR (status <> 'posted' AND posted_by IS NULL AND posted_at IS NULL)
    )
);

CREATE TABLE return_lines (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    return_id       bigint         NOT NULL REFERENCES returns (id) ON DELETE CASCADE,
    line_number     integer        NOT NULL,
    product_id      bigint         NOT NULL REFERENCES products (id) ON DELETE RESTRICT,

    quantity        numeric(18, 4) NOT NULL,
    unit_price      numeric(18, 4) NOT NULL DEFAULT 0,

    -- Damaged goods come back but never rejoin sellable stock. Only restockable
    -- lines produce a movement; the rest are recorded for the credit note only.
    is_restockable  boolean        NOT NULL DEFAULT true,
    condition_note  text,

    created_at      timestamptz    NOT NULL DEFAULT now(),
    updated_at      timestamptz    NOT NULL DEFAULT now(),

    CONSTRAINT return_lines_number_key     UNIQUE (return_id, line_number),
    CONSTRAINT return_lines_quantity_check   CHECK (quantity > 0),
    CONSTRAINT return_lines_unit_price_check CHECK (unit_price >= 0)
);

CREATE INDEX returns_customer_time_idx ON returns (customer_id, returned_at DESC)
    WHERE customer_id IS NOT NULL;
CREATE INDEX returns_supplier_time_idx ON returns (supplier_id, returned_at DESC)
    WHERE supplier_id IS NOT NULL;
CREATE INDEX returns_warehouse_time_idx ON returns (warehouse_id, returned_at DESC);
CREATE INDEX return_lines_return_idx    ON return_lines (return_id);
CREATE INDEX return_lines_product_idx   ON return_lines (product_id);

SELECT attach_touch_trigger('returns');
SELECT attach_touch_trigger('return_lines');

-- ---------------------------------------------------------------------------
-- Write-offs
-- ---------------------------------------------------------------------------
CREATE SEQUENCE write_off_number_seq;

CREATE TABLE write_offs (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    document_number text             NOT NULL
        DEFAULT next_document_number('WO', 'write_off_number_seq'),

    warehouse_id    bigint           NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
    reason          write_off_reason NOT NULL,
    status          document_status  NOT NULL DEFAULT 'draft',
    notes           text,

    created_by      bigint           NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    -- Writing stock off destroys value, so it carries an approver separate from
    -- the person who raised it.
    approved_by     bigint           REFERENCES users (id) ON DELETE RESTRICT,
    posted_by       bigint           REFERENCES users (id) ON DELETE RESTRICT,
    posted_at       timestamptz,

    created_at      timestamptz      NOT NULL DEFAULT now(),
    updated_at      timestamptz      NOT NULL DEFAULT now(),

    CONSTRAINT write_offs_document_number_key UNIQUE (document_number),
    CONSTRAINT write_offs_posted_fields_check CHECK (
        (status = 'posted' AND posted_by IS NOT NULL AND posted_at IS NOT NULL
             AND approved_by IS NOT NULL)
        OR (status <> 'posted' AND posted_by IS NULL AND posted_at IS NULL)
    )
);

CREATE TABLE write_off_lines (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    write_off_id bigint         NOT NULL REFERENCES write_offs (id) ON DELETE CASCADE,
    line_number  integer        NOT NULL,
    product_id   bigint         NOT NULL REFERENCES products (id) ON DELETE RESTRICT,

    -- Positive on the document; the ledger movement is negative.
    quantity     numeric(18, 4) NOT NULL,
    unit_cost    numeric(18, 4) NOT NULL DEFAULT 0,
    line_total   numeric(18, 2)
        GENERATED ALWAYS AS (round(quantity * unit_cost, 2)) STORED,

    created_at   timestamptz    NOT NULL DEFAULT now(),
    updated_at   timestamptz    NOT NULL DEFAULT now(),

    CONSTRAINT write_off_lines_number_key    UNIQUE (write_off_id, line_number),
    CONSTRAINT write_off_lines_quantity_check  CHECK (quantity > 0),
    CONSTRAINT write_off_lines_unit_cost_check CHECK (unit_cost >= 0)
);

CREATE INDEX write_offs_warehouse_time_idx ON write_offs (warehouse_id, posted_at DESC);
CREATE INDEX write_offs_reason_idx         ON write_offs (reason, posted_at DESC);
CREATE INDEX write_off_lines_write_off_idx ON write_off_lines (write_off_id);
CREATE INDEX write_off_lines_product_idx   ON write_off_lines (product_id);

SELECT attach_touch_trigger('write_offs');
SELECT attach_touch_trigger('write_off_lines');

-- ---------------------------------------------------------------------------
-- Inventory adjustments (stock counts)
-- ---------------------------------------------------------------------------
CREATE SEQUENCE inventory_adjustment_number_seq;

CREATE TABLE inventory_adjustments (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    document_number text            NOT NULL
        DEFAULT next_document_number('AD', 'inventory_adjustment_number_seq'),

    warehouse_id    bigint          NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
    status          document_status NOT NULL DEFAULT 'draft',
    reason          text,
    counted_at      timestamptz,

    created_by      bigint          NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    approved_by     bigint          REFERENCES users (id) ON DELETE RESTRICT,
    posted_by       bigint          REFERENCES users (id) ON DELETE RESTRICT,
    posted_at       timestamptz,

    created_at      timestamptz     NOT NULL DEFAULT now(),
    updated_at      timestamptz     NOT NULL DEFAULT now(),

    CONSTRAINT inventory_adjustments_document_number_key UNIQUE (document_number),
    CONSTRAINT inventory_adjustments_posted_fields_check CHECK (
        (status = 'posted' AND posted_by IS NOT NULL AND posted_at IS NOT NULL
             AND approved_by IS NOT NULL)
        OR (status <> 'posted' AND posted_by IS NULL AND posted_at IS NULL)
    )
);

CREATE TABLE inventory_adjustment_lines (
    id                       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    inventory_adjustment_id  bigint         NOT NULL
        REFERENCES inventory_adjustments (id) ON DELETE CASCADE,
    line_number              integer        NOT NULL,
    product_id               bigint         NOT NULL REFERENCES products (id) ON DELETE RESTRICT,

    -- What the shelf actually holds.
    counted_quantity         numeric(18, 4) NOT NULL,
    -- What stock_balances said at the moment of counting, captured so the
    -- variance is reproducible after later movements.
    system_quantity          numeric(18, 4) NOT NULL,
    difference               numeric(18, 4)
        GENERATED ALWAYS AS (counted_quantity - system_quantity) STORED,

    created_at               timestamptz    NOT NULL DEFAULT now(),
    updated_at               timestamptz    NOT NULL DEFAULT now(),

    CONSTRAINT inventory_adjustment_lines_number_key UNIQUE (inventory_adjustment_id, line_number),
    CONSTRAINT inventory_adjustment_lines_counted_check CHECK (counted_quantity >= 0),
    CONSTRAINT inventory_adjustment_lines_system_check  CHECK (system_quantity >= 0),
    -- A zero variance line writes no movement, so it does not belong here.
    -- (Written against the base columns: CHECK cannot reference a generated one.)
    CONSTRAINT inventory_adjustment_lines_variance_check CHECK (counted_quantity <> system_quantity)
);

CREATE INDEX inventory_adjustments_warehouse_time_idx
    ON inventory_adjustments (warehouse_id, counted_at DESC);
CREATE INDEX inventory_adjustment_lines_adjustment_idx
    ON inventory_adjustment_lines (inventory_adjustment_id);
CREATE INDEX inventory_adjustment_lines_product_idx
    ON inventory_adjustment_lines (product_id);

SELECT attach_touch_trigger('inventory_adjustments');
SELECT attach_touch_trigger('inventory_adjustment_lines');

COMMENT ON TABLE inventory_adjustments IS
    'Stock count corrections. The only document that may produce a movement of either sign, and the sanctioned way to fix a bad posting in an append-only ledger.';
