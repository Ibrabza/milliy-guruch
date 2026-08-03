-- 0008_shipments.sql
-- Outbound documents. One sales order can ship in several deliveries, so the
-- shipment is a document in its own right rather than a status on the order.

CREATE SEQUENCE shipment_number_seq;

CREATE TABLE shipments (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    document_number text            NOT NULL
        DEFAULT next_document_number('SH', 'shipment_number_seq'),

    sales_order_id  bigint          NOT NULL,
    -- Denormalised from the order so movement inserts do not need a join. The
    -- composite FK below guarantees it cannot drift from the order's warehouse.
    warehouse_id    bigint          NOT NULL REFERENCES warehouses (id) ON DELETE RESTRICT,

    status          document_status NOT NULL DEFAULT 'draft',
    shipped_at      timestamptz,
    carrier         text,
    tracking_number text,
    notes           text,

    created_by      bigint          NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    posted_by       bigint          REFERENCES users (id) ON DELETE RESTRICT,
    posted_at       timestamptz,

    created_at      timestamptz     NOT NULL DEFAULT now(),
    updated_at      timestamptz     NOT NULL DEFAULT now(),

    CONSTRAINT shipments_document_number_key UNIQUE (document_number),
    -- Referenced by shipment_lines so a line cannot belong to another order.
    CONSTRAINT shipments_id_order_key        UNIQUE (id, sales_order_id),

    -- RESTRICT: an order with shipments against it cannot be deleted.
    CONSTRAINT shipments_order_warehouse_fkey
        FOREIGN KEY (sales_order_id, warehouse_id)
        REFERENCES sales_orders (id, warehouse_id) ON DELETE RESTRICT,

    CONSTRAINT shipments_posted_fields_check CHECK (
        (status = 'posted' AND posted_by IS NOT NULL AND posted_at IS NOT NULL)
        OR (status <> 'posted' AND posted_by IS NULL AND posted_at IS NULL)
    )
);

CREATE TABLE shipment_lines (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    shipment_id         bigint         NOT NULL,
    -- Denormalised for the composite FKs; kept honest by them.
    sales_order_id      bigint         NOT NULL,
    sales_order_line_id bigint         NOT NULL,
    product_id          bigint         NOT NULL REFERENCES products (id) ON DELETE RESTRICT,

    line_number         integer        NOT NULL,
    quantity            numeric(18, 4) NOT NULL,
    -- Price snapshot at dispatch, for the delivery note and invoicing.
    unit_price          numeric(18, 4) NOT NULL DEFAULT 0,

    created_at          timestamptz    NOT NULL DEFAULT now(),
    updated_at          timestamptz    NOT NULL DEFAULT now(),

    CONSTRAINT shipment_lines_number_key    UNIQUE (shipment_id, line_number),
    CONSTRAINT shipment_lines_quantity_check   CHECK (quantity > 0),
    CONSTRAINT shipment_lines_unit_price_check CHECK (unit_price >= 0),

    -- CASCADE: lines die with their (draft) header.
    CONSTRAINT shipment_lines_shipment_order_fkey
        FOREIGN KEY (shipment_id, sales_order_id)
        REFERENCES shipments (id, sales_order_id) ON DELETE CASCADE,

    -- The order line must belong to the same order...
    CONSTRAINT shipment_lines_order_line_fkey
        FOREIGN KEY (sales_order_line_id, sales_order_id)
        REFERENCES sales_order_lines (id, sales_order_id) ON DELETE RESTRICT,

    -- ...and must be for the product being shipped.
    CONSTRAINT shipment_lines_line_product_fkey
        FOREIGN KEY (sales_order_line_id, product_id)
        REFERENCES sales_order_lines (id, product_id) ON DELETE RESTRICT
);

CREATE INDEX shipments_order_idx       ON shipments (sales_order_id);
CREATE INDEX shipments_warehouse_time_idx ON shipments (warehouse_id, shipped_at DESC);

-- Picking / packing work list.
CREATE INDEX shipments_open_idx
    ON shipments (warehouse_id, created_at)
    WHERE status = 'draft';

CREATE INDEX shipment_lines_shipment_idx  ON shipment_lines (shipment_id);
CREATE INDEX shipment_lines_order_line_idx ON shipment_lines (sales_order_line_id);
CREATE INDEX shipment_lines_product_idx   ON shipment_lines (product_id);

SELECT attach_touch_trigger('shipments');
SELECT attach_touch_trigger('shipment_lines');

-- ---------------------------------------------------------------------------
-- Keeping sales_order_lines.shipped_quantity honest
-- ---------------------------------------------------------------------------
-- Rule: a shipment line counts towards its order line's shipped_quantity for as
-- long as the shipment exists and is not cancelled. Combined with the CHECK
-- (shipped_quantity <= quantity) on sales_order_lines, shipping more than was
-- ordered is a database error.
--
-- Reserving the quantity at draft time (not at posting) is deliberate: two
-- pickers building two shipments for the same order cannot both claim the same
-- remaining quantity.

CREATE OR REPLACE FUNCTION sales_order_line_add_shipped(p_line_id bigint, p_delta numeric)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    UPDATE sales_order_lines
       SET shipped_quantity = shipped_quantity + p_delta,
           updated_at       = now()
     WHERE id = p_line_id;
END;
$$;

CREATE OR REPLACE FUNCTION shipment_lines_apply_shipped()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_status document_status;
BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        SELECT status INTO v_status FROM shipments WHERE id = OLD.shipment_id;
        -- v_status IS NULL means the header is being deleted; the BEFORE DELETE
        -- trigger on shipments has already reversed the whole document.
        IF v_status IS NOT NULL AND v_status <> 'cancelled' THEN
            PERFORM sales_order_line_add_shipped(OLD.sales_order_line_id, -OLD.quantity);
        END IF;
    END IF;

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        SELECT status INTO v_status FROM shipments WHERE id = NEW.shipment_id;
        IF v_status IS NOT NULL AND v_status <> 'cancelled' THEN
            PERFORM sales_order_line_add_shipped(NEW.sales_order_line_id, NEW.quantity);
        END IF;
    END IF;

    RETURN NULL;
END;
$$;

CREATE TRIGGER shipment_lines_apply_shipped
    AFTER INSERT OR UPDATE OR DELETE ON shipment_lines
    FOR EACH ROW EXECUTE FUNCTION shipment_lines_apply_shipped();

-- Cancelling (or un-cancelling) a shipment reverses its whole contribution.
CREATE OR REPLACE FUNCTION shipments_apply_status_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_sign numeric;
BEGIN
    IF (OLD.status = 'cancelled') = (NEW.status = 'cancelled') THEN
        RETURN NULL;
    END IF;

    v_sign := CASE WHEN NEW.status = 'cancelled' THEN -1 ELSE 1 END;

    UPDATE sales_order_lines sol
       SET shipped_quantity = sol.shipped_quantity + v_sign * sl.quantity,
           updated_at       = now()
      FROM shipment_lines sl
     WHERE sl.shipment_id = NEW.id
       AND sol.id = sl.sales_order_line_id;

    RETURN NULL;
END;
$$;

CREATE TRIGGER shipments_status_change
    AFTER UPDATE OF status ON shipments
    FOR EACH ROW EXECUTE FUNCTION shipments_apply_status_change();

-- Deleting a live (non-cancelled) shipment reverses it before the cascade
-- removes the lines, so BEFORE DELETE on the header rather than on the lines.
CREATE OR REPLACE FUNCTION shipments_reverse_on_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF OLD.status <> 'cancelled' THEN
        UPDATE sales_order_lines sol
           SET shipped_quantity = sol.shipped_quantity - sl.quantity,
               updated_at       = now()
          FROM shipment_lines sl
         WHERE sl.shipment_id = OLD.id
           AND sol.id = sl.sales_order_line_id;
    END IF;

    RETURN OLD;
END;
$$;

CREATE TRIGGER shipments_reverse_on_delete
    BEFORE DELETE ON shipments
    FOR EACH ROW EXECUTE FUNCTION shipments_reverse_on_delete();

COMMENT ON TABLE shipments IS
    'One physical delivery against a sales order. Posting a shipment is what writes shipment movements to the ledger.';
