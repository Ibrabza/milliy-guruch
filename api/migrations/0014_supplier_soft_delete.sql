-- 0014_supplier_soft_delete.sql
-- Give suppliers the soft delete that products and customers already have.
--
-- 0003 created products and customers with deleted_at and suppliers without.
-- That asymmetry does not survive contact with the requirement that a supplier
-- be retired rather than destroyed, and it is not defensible on its own terms
-- either: a supplier is named by goods_receipts, product_suppliers,
-- products.primary_supplier_id and returns, so a hard DELETE is refused by
-- ON DELETE RESTRICT exactly as it is for the other two. Without deleted_at the
-- only available answer to "remove this supplier" was is_active = false, which
-- already means something different -- "we are not buying from them at the
-- moment" rather than "this record should no longer appear anywhere".

ALTER TABLE suppliers ADD COLUMN deleted_at timestamptz;

COMMENT ON COLUMN suppliers.deleted_at IS
    'Soft delete. Suppliers appear on historical goods receipts and must never be hard deleted once used; every FK to this table is ON DELETE RESTRICT as a second line of defence. Distinct from is_active, which means "not currently trading with" rather than "retired".';

-- Mirrors customers_active_name_idx from 0003: the listing endpoints filter
-- deleted_at IS NULL and order by name, and a partial index keeps retired rows
-- out of the index entirely rather than merely out of the results.
CREATE INDEX suppliers_active_name_idx
    ON suppliers (lower(name))
    WHERE deleted_at IS NULL;

-- Free text supplier lookup, matching the equivalent on customers and products.
CREATE INDEX suppliers_name_trgm_idx
    ON suppliers USING gin (name gin_trgm_ops)
    WHERE deleted_at IS NULL;

-- Note on what is deliberately NOT changed: suppliers_code_key stays a plain
-- UNIQUE (code) across soft deleted rows, exactly as customers_code_key and
-- products_sku_key do. A retired supplier code must never be handed to somebody
-- else, or historical receipts become ambiguous about who actually delivered.
