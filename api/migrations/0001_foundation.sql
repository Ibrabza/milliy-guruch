-- 0001_foundation.sql
-- Extensions, enum types and shared helper functions.
--
-- Every migration file is executed inside a single transaction by the runner
-- (src/db/migrate.js), so no BEGIN/COMMIT appears here.

-- ---------------------------------------------------------------------------
-- Extensions
-- ---------------------------------------------------------------------------

-- btree_gist lets an EXCLUDE constraint mix equality columns (price_list_id,
-- product_id) with a range overlap operator. Used to stop two price list rows
-- from covering the same product on the same day.
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- pg_trgm powers "search products by name" without a full text search stack.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ---------------------------------------------------------------------------
-- Enum types
-- ---------------------------------------------------------------------------

-- Exactly two roles, by design. There is deliberately no permissions/ACL table:
-- the role is a single enum column, and the application maps it to what a user
-- may do.
--
--   root_admin -- full access, including user management and deletions
--   accountant -- day-to-day operations: receipts, shipments, orders, reports
--
-- Note that "including deletions" is a *permission*, not an override of
-- integrity. A root_admin still cannot hard-delete a product that appears in
-- history or delete a posted document -- those are ON DELETE RESTRICT and the
-- delete guards in 0011, and they apply to every role equally.
CREATE TYPE user_role AS ENUM (
    'root_admin',
    'accountant'
);

-- Unit the product is stocked and sold in. Fractional units (kg, m, l) are the
-- reason every quantity column is NUMERIC rather than INTEGER.
CREATE TYPE unit_of_measure AS ENUM (
    'pcs',
    'box',
    'pack',
    'pallet',
    'kg',
    'g',
    'ton',
    'l',
    'ml',
    'm',
    'cm'
);

-- Why the stock moved. The sign of stock_movements.quantity is constrained per
-- type (see 0005), so the type alone tells you the direction.
CREATE TYPE movement_type AS ENUM (
    'receipt',          -- + goods arriving from a supplier
    'shipment',         -- - goods leaving for a customer
    'customer_return',  -- + customer sent goods back
    'supplier_return',  -- - we sent goods back to a supplier
    'write_off',        -- - damage, theft, expiry, shrinkage
    'transfer_out',     -- - dispatched from the source warehouse
    'transfer_in',      -- + received at the destination warehouse
    'adjustment'        -- +/- stock count correction
);

-- The document class a movement points back to, i.e. the "table" half of the
-- polymorphic (ref_type, ref_id) pair.
CREATE TYPE movement_ref_type AS ENUM (
    'goods_receipt',
    'shipment',
    'transfer',
    'return',
    'write_off',
    'adjustment'
);

-- Lifecycle shared by the simple documents: it is editable while draft, it
-- writes to the ledger when posted, and posting can never be undone by an
-- update -- only by a compensating document.
CREATE TYPE document_status AS ENUM (
    'draft',
    'posted',
    'cancelled'
);

-- Sales orders need more states because they can ship in several deliveries.
CREATE TYPE sales_order_status AS ENUM (
    'draft',
    'confirmed',          -- stock reserved, nothing shipped yet
    'partially_shipped',
    'shipped',            -- every line fully shipped
    'completed',          -- shipped and settled
    'cancelled'
);

-- Transfers are two phase, so "in_transit" is a real state: the goods have left
-- the source warehouse and have not arrived at the destination yet.
CREATE TYPE transfer_status AS ENUM (
    'draft',
    'in_transit',
    'received',
    'cancelled'
);

CREATE TYPE return_direction AS ENUM (
    'customer_return',
    'supplier_return'
);

CREATE TYPE write_off_reason AS ENUM (
    'damage',
    'expiry',
    'theft',
    'shrinkage',
    'transit_loss',
    'sample',
    'other'
);

CREATE TYPE reservation_status AS ENUM (
    'active',    -- counts towards stock_balances.reserved_quantity
    'released',  -- order cancelled or line reduced
    'consumed'   -- turned into a shipment
);

-- ---------------------------------------------------------------------------
-- Helper functions
-- ---------------------------------------------------------------------------

-- Maintains updated_at. Requirement 6 says every table carries created_at and
-- updated_at; doing it in a trigger means no application code path can forget.
CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;

-- Attaching the same trigger to ~20 tables by hand is noise, so this wraps it.
-- Call once per table: SELECT attach_touch_trigger('products');
CREATE OR REPLACE FUNCTION attach_touch_trigger(p_table regclass)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
    v_trigger_name text;
BEGIN
    v_trigger_name := 'trg_' || replace(p_table::text, '.', '_') || '_touch';

    EXECUTE format(
        'CREATE TRIGGER %I BEFORE UPDATE ON %s
             FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
        v_trigger_name,
        p_table
    );
END;
$$;

-- Human readable document numbers: SO-2026-000123.
--
-- The counter does not reset in January -- a sequence cannot be reset
-- transactionally without locking, and a gap free per-year counter would
-- serialise every insert. If accounting requires a strict per-year sequence,
-- generate the number at posting time from a dedicated counter table instead.
CREATE OR REPLACE FUNCTION next_document_number(p_prefix text, p_sequence text)
RETURNS text
LANGUAGE sql
VOLATILE
AS $$
    SELECT p_prefix
        || '-' || to_char(now(), 'YYYY')
        || '-' || lpad(nextval(p_sequence::regclass)::text, 6, '0');
$$;
