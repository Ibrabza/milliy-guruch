-- 0011_movement_ref_integrity.sql
-- Referential integrity for the polymorphic (ref_type, ref_id) pointer.
--
-- Requirement 1 asks for a polymorphic reference; requirement 4 asks for a
-- foreign key on every relation. Those two cannot both be satisfied literally --
-- PostgreSQL has no FK that targets a different table per row. This migration
-- reconstructs the two guarantees an FK would have given us:
--
--   1. INSERT side  -- a movement cannot name a document that does not exist
--                      (and it must agree with that document's warehouse).
--   2. DELETE side  -- a document with movements against it cannot be deleted,
--                      which is exactly ON DELETE RESTRICT.
--
-- The alternative -- one nullable typed FK column per document type plus a
-- CHECK that exactly one is set -- is discussed in docs/schema.md.

-- ---------------------------------------------------------------------------
-- 1. INSERT side
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION stock_movements_validate_ref()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_warehouse_id bigint;
    v_found        boolean := true;
BEGIN
    CASE NEW.ref_type
        WHEN 'goods_receipt' THEN
            SELECT warehouse_id INTO v_warehouse_id
              FROM goods_receipts WHERE id = NEW.ref_id;

        WHEN 'shipment' THEN
            SELECT warehouse_id INTO v_warehouse_id
              FROM shipments WHERE id = NEW.ref_id;

        WHEN 'return' THEN
            SELECT warehouse_id INTO v_warehouse_id
              FROM returns WHERE id = NEW.ref_id;

        WHEN 'write_off' THEN
            SELECT warehouse_id INTO v_warehouse_id
              FROM write_offs WHERE id = NEW.ref_id;

        WHEN 'adjustment' THEN
            SELECT warehouse_id INTO v_warehouse_id
              FROM inventory_adjustments WHERE id = NEW.ref_id;

        WHEN 'transfer' THEN
            -- Direction decides which end of the transfer this movement is:
            -- goods may only leave the source and only arrive at the destination.
            IF NEW.movement_type = 'transfer_out' THEN
                SELECT source_warehouse_id INTO v_warehouse_id
                  FROM warehouse_transfers WHERE id = NEW.ref_id;
            ELSE
                SELECT destination_warehouse_id INTO v_warehouse_id
                  FROM warehouse_transfers WHERE id = NEW.ref_id;
            END IF;
    END CASE;

    IF NOT FOUND THEN
        v_found := false;
    END IF;

    IF NOT v_found OR v_warehouse_id IS NULL THEN
        RAISE EXCEPTION
            'stock movement references a % with id % that does not exist',
            NEW.ref_type, NEW.ref_id
            USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF v_warehouse_id <> NEW.warehouse_id THEN
        RAISE EXCEPTION
            'stock movement warehouse % does not match % %, which is warehouse %',
            NEW.warehouse_id, NEW.ref_type, NEW.ref_id, v_warehouse_id
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER stock_movements_validate_ref
    BEFORE INSERT ON stock_movements
    FOR EACH ROW EXECUTE FUNCTION stock_movements_validate_ref();

-- ---------------------------------------------------------------------------
-- 2. DELETE side (and posted-document immutability)
-- ---------------------------------------------------------------------------
-- Attached as: EXECUTE FUNCTION document_protect_posted('<ref_type>', '<immutable col>', ...)
--
-- Once a document has produced movements it is history:
--   * it cannot be deleted,
--   * its warehouse columns cannot be re-pointed, and
--   * it cannot leave a terminal status (posted / received).
-- Corrections are made by raising a compensating document.
CREATE OR REPLACE FUNCTION document_protect_posted()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    v_ref_type    movement_ref_type := TG_ARGV[0]::movement_ref_type;
    v_id          bigint;
    v_has_movements boolean;
    v_column      text;
    v_old_status  text;
    v_new_status  text;
BEGIN
    IF TG_OP = 'DELETE' THEN
        v_id := OLD.id;
    ELSE
        v_id := NEW.id;
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM stock_movements m
         WHERE m.ref_type = v_ref_type AND m.ref_id = v_id
    ) INTO v_has_movements;

    IF NOT v_has_movements THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION
            '% % has stock movements and cannot be deleted', TG_TABLE_NAME, v_id
            USING
                ERRCODE = 'restrict_violation',
                HINT    = 'Raise a compensating document (return, write-off or inventory adjustment) instead.';
    END IF;

    -- Immutable columns, named by the trigger definition.
    IF array_length(TG_ARGV, 1) > 1 THEN
        FOREACH v_column IN ARRAY TG_ARGV[1:array_length(TG_ARGV, 1) - 1] LOOP
            IF (to_jsonb(OLD) ->> v_column) IS DISTINCT FROM (to_jsonb(NEW) ->> v_column) THEN
                RAISE EXCEPTION
                    'cannot change %.% on % %: it already has stock movements',
                    TG_TABLE_NAME, v_column, TG_TABLE_NAME, v_id
                    USING ERRCODE = 'restrict_violation';
            END IF;
        END LOOP;
    END IF;

    -- Status is compared as text so that this one function serves both
    -- document_status and transfer_status tables.
    v_old_status := to_jsonb(OLD) ->> 'status';
    v_new_status := to_jsonb(NEW) ->> 'status';

    IF v_old_status IN ('posted', 'received') AND v_new_status IS DISTINCT FROM v_old_status THEN
        RAISE EXCEPTION
            'cannot move % % out of status %: it already has stock movements',
            TG_TABLE_NAME, v_id, v_old_status
            USING
                ERRCODE = 'restrict_violation',
                HINT    = 'Raise a compensating document instead of un-posting.';
    END IF;

    RETURN NEW;
END;
$$;

-- Note on ordering: draft -> posted is always allowed, because at that instant
-- no movements exist yet. The posting transaction may therefore update the
-- header and insert the movements in either order.

CREATE TRIGGER goods_receipts_protect_posted
    BEFORE UPDATE OR DELETE ON goods_receipts
    FOR EACH ROW EXECUTE FUNCTION document_protect_posted('goods_receipt', 'warehouse_id');

CREATE TRIGGER shipments_protect_posted
    BEFORE UPDATE OR DELETE ON shipments
    FOR EACH ROW EXECUTE FUNCTION document_protect_posted('shipment', 'warehouse_id', 'sales_order_id');

CREATE TRIGGER returns_protect_posted
    BEFORE UPDATE OR DELETE ON returns
    FOR EACH ROW EXECUTE FUNCTION document_protect_posted('return', 'warehouse_id', 'direction');

CREATE TRIGGER write_offs_protect_posted
    BEFORE UPDATE OR DELETE ON write_offs
    FOR EACH ROW EXECUTE FUNCTION document_protect_posted('write_off', 'warehouse_id');

CREATE TRIGGER inventory_adjustments_protect_posted
    BEFORE UPDATE OR DELETE ON inventory_adjustments
    FOR EACH ROW EXECUTE FUNCTION document_protect_posted('adjustment', 'warehouse_id');

-- Transfers keep a mutable status after their first movements: dispatch writes
-- transfer_out and moves the document to in_transit, then arrival writes
-- transfer_in and moves it to received. Only the endpoints are frozen.
CREATE TRIGGER warehouse_transfers_protect_posted
    BEFORE UPDATE OR DELETE ON warehouse_transfers
    FOR EACH ROW EXECUTE FUNCTION document_protect_posted(
        'transfer', 'source_warehouse_id', 'destination_warehouse_id');
