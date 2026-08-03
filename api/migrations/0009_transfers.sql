-- 0009_transfers.sql
-- Movement of stock between warehouses, in two phases.
--
-- Dispatch  -> transfer_out movements at the source, status becomes in_transit.
-- Receipt   -> transfer_in movements at the destination, status becomes received.
--
-- Between those two events the goods are on a truck: they belong to no
-- warehouse, and they are visible through the stock_in_transit view (0012)
-- rather than through stock_balances.

CREATE SEQUENCE warehouse_transfer_number_seq;

CREATE TABLE warehouse_transfers (
    id                       bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    document_number          text            NOT NULL
        DEFAULT next_document_number('TR', 'warehouse_transfer_number_seq'),

    source_warehouse_id      bigint          NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,
    destination_warehouse_id bigint          NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,

    status                   transfer_status NOT NULL DEFAULT 'draft',
    dispatched_at            timestamptz,
    received_at              timestamptz,
    notes                    text,

    created_by               bigint          NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    dispatched_by            bigint          REFERENCES users (id) ON DELETE RESTRICT,
    received_by              bigint          REFERENCES users (id) ON DELETE RESTRICT,

    created_at               timestamptz     NOT NULL DEFAULT now(),
    updated_at               timestamptz     NOT NULL DEFAULT now(),

    CONSTRAINT warehouse_transfers_document_number_key UNIQUE (document_number),
    -- Referenced by the composite FK on the lines.
    CONSTRAINT warehouse_transfers_id_source_key       UNIQUE (id, source_warehouse_id),

    CONSTRAINT warehouse_transfers_distinct_warehouses
        CHECK (source_warehouse_id <> destination_warehouse_id),

    -- The phases must be recorded in order and by somebody.
    CONSTRAINT warehouse_transfers_dispatch_check CHECK (
        (status IN ('draft', 'cancelled') AND dispatched_at IS NULL AND dispatched_by IS NULL)
        OR (status IN ('in_transit', 'received') AND dispatched_at IS NOT NULL AND dispatched_by IS NOT NULL)
    ),
    CONSTRAINT warehouse_transfers_receive_check CHECK (
        (status <> 'received' AND received_at IS NULL AND received_by IS NULL)
        OR (status = 'received' AND received_at IS NOT NULL AND received_by IS NOT NULL
            AND received_at >= dispatched_at)
    )
);

CREATE TABLE warehouse_transfer_lines (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    transfer_id       bigint         NOT NULL REFERENCES warehouse_transfers (id) ON DELETE CASCADE,
    line_number       integer        NOT NULL,
    product_id        bigint         NOT NULL REFERENCES products (id) ON DELETE RESTRICT,

    -- What left the source warehouse.
    quantity          numeric(18, 4) NOT NULL,
    -- What was counted on arrival. A shortfall is written off at the
    -- destination -- see docs/schema.md, "Transfer shortfalls".
    received_quantity numeric(18, 4) NOT NULL DEFAULT 0,

    created_at        timestamptz    NOT NULL DEFAULT now(),
    updated_at        timestamptz    NOT NULL DEFAULT now(),

    CONSTRAINT warehouse_transfer_lines_number_key   UNIQUE (transfer_id, line_number),
    CONSTRAINT warehouse_transfer_lines_quantity_check CHECK (quantity > 0),
    CONSTRAINT warehouse_transfer_lines_received_check
        CHECK (received_quantity >= 0 AND received_quantity <= quantity)
);

CREATE INDEX warehouse_transfers_source_idx
    ON warehouse_transfers (source_warehouse_id, dispatched_at DESC);

CREATE INDEX warehouse_transfers_destination_idx
    ON warehouse_transfers (destination_warehouse_id, dispatched_at DESC);

-- The "what is on the road right now" query, which runs on every stock screen.
CREATE INDEX warehouse_transfers_in_transit_idx
    ON warehouse_transfers (destination_warehouse_id, dispatched_at)
    WHERE status = 'in_transit';

CREATE INDEX warehouse_transfer_lines_transfer_idx ON warehouse_transfer_lines (transfer_id);
CREATE INDEX warehouse_transfer_lines_product_idx  ON warehouse_transfer_lines (product_id);

SELECT attach_touch_trigger('warehouse_transfers');
SELECT attach_touch_trigger('warehouse_transfer_lines');

COMMENT ON COLUMN warehouse_transfer_lines.received_quantity IS
    'Counted on arrival. The transfer_in movement posts exactly this amount, so a shortfall leaves the ledger as a net loss attributable to this transfer document (source -quantity, destination +received_quantity). Do not also raise a write-off for the difference -- that would subtract the loss twice.';
