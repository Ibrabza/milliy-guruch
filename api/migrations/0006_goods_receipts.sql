-- 0006_goods_receipts.sql
-- Inbound documents: goods arriving from a supplier.

CREATE SEQUENCE goods_receipt_number_seq;

CREATE TABLE goods_receipts (
    id                      bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    document_number         text            NOT NULL
        DEFAULT next_document_number('GR', 'goods_receipt_number_seq'),

    -- RESTRICT everywhere on a document: once it exists it is an accounting
    -- record, and the master data it points at must stay resolvable.
    supplier_id             bigint          NOT NULL REFERENCES suppliers (id)  ON DELETE RESTRICT,
    warehouse_id            bigint          NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,

    status                  document_status NOT NULL DEFAULT 'draft',
    supplier_invoice_number text,
    received_at             timestamptz,
    notes                   text,

    created_by              bigint          NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    posted_by               bigint          REFERENCES users (id) ON DELETE RESTRICT,
    posted_at               timestamptz,

    created_at              timestamptz     NOT NULL DEFAULT now(),
    updated_at              timestamptz     NOT NULL DEFAULT now(),

    CONSTRAINT goods_receipts_document_number_key UNIQUE (document_number),

    -- A posted document must say who posted it and when; that pair is what the
    -- ledger rows are justified by.
    CONSTRAINT goods_receipts_posted_fields_check CHECK (
        (status = 'posted' AND posted_by IS NOT NULL AND posted_at IS NOT NULL)
        OR (status <> 'posted' AND posted_by IS NULL AND posted_at IS NULL)
    )
);

CREATE TABLE goods_receipt_lines (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- CASCADE: lines belong to their header. Deleting a *draft* receipt should
    -- take its lines with it. A posted receipt cannot be deleted at all -- the
    -- delete guard in 0011 blocks it once movements exist.
    goods_receipt_id bigint         NOT NULL REFERENCES goods_receipts (id) ON DELETE CASCADE,
    line_number      integer        NOT NULL,
    product_id       bigint         NOT NULL REFERENCES products (id) ON DELETE RESTRICT,

    -- Positive on the document. The sign lives in the ledger, not here.
    quantity         numeric(18, 4) NOT NULL,
    unit_cost        numeric(18, 4) NOT NULL DEFAULT 0,

    line_total       numeric(18, 2)
        GENERATED ALWAYS AS (round(quantity * unit_cost, 2)) STORED,

    created_at       timestamptz    NOT NULL DEFAULT now(),
    updated_at       timestamptz    NOT NULL DEFAULT now(),

    CONSTRAINT goods_receipt_lines_number_key    UNIQUE (goods_receipt_id, line_number),
    CONSTRAINT goods_receipt_lines_quantity_check  CHECK (quantity > 0),
    CONSTRAINT goods_receipt_lines_unit_cost_check CHECK (unit_cost >= 0)
);

-- Supplier statement reconciliation: "everything received from supplier X in Q2".
CREATE INDEX goods_receipts_supplier_time_idx
    ON goods_receipts (supplier_id, received_at DESC);

-- Warehouse inbound log.
CREATE INDEX goods_receipts_warehouse_time_idx
    ON goods_receipts (warehouse_id, received_at DESC);

-- Work list for warehouse staff.
CREATE INDEX goods_receipts_open_idx
    ON goods_receipts (status, created_at DESC)
    WHERE status = 'draft';

CREATE INDEX goods_receipt_lines_receipt_idx ON goods_receipt_lines (goods_receipt_id);

-- Purchase history for one product across suppliers.
CREATE INDEX goods_receipt_lines_product_idx ON goods_receipt_lines (product_id);

SELECT attach_touch_trigger('goods_receipts');
SELECT attach_touch_trigger('goods_receipt_lines');

COMMENT ON TABLE goods_receipts IS
    'Standalone supplier receipt. There is no purchase order table in this schema; a receipt is the first document in the inbound flow.';
COMMENT ON COLUMN goods_receipt_lines.quantity IS
    'Always positive. Posting the receipt writes a movement of type receipt with quantity = +this value.';
