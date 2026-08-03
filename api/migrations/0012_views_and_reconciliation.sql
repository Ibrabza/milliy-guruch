-- 0012_views_and_reconciliation.sql
-- Reporting views, plus the tools that prove (and repair) the cached rollup.

-- ---------------------------------------------------------------------------
-- Availability: on hand, reserved, free, and the low-stock flag
-- ---------------------------------------------------------------------------
CREATE VIEW v_stock_availability AS
SELECT
    b.product_id,
    p.sku,
    p.name AS product_name,
    p.unit_of_measure,
    b.warehouse_id,
    w.code AS warehouse_code,
    w.name AS warehouse_name,
    b.quantity           AS on_hand_quantity,
    b.reserved_quantity,
    b.available_quantity,
    COALESCE(pws.reorder_point, p.reorder_point) AS reorder_point,
    (b.available_quantity <= COALESCE(pws.reorder_point, p.reorder_point)) AS is_low_stock
FROM stock_balances b
JOIN products   p ON p.id = b.product_id
JOIN warehouses w ON w.id = b.warehouse_id
LEFT JOIN product_warehouse_settings pws
       ON pws.product_id = b.product_id
      AND pws.warehouse_id = b.warehouse_id
WHERE p.deleted_at IS NULL;

COMMENT ON VIEW v_stock_availability IS
    'Current stock per product per warehouse with the per-warehouse reorder point resolved. Backed by the stock_balances_warehouse_idx covering index.';

-- ---------------------------------------------------------------------------
-- Goods that have left one warehouse and not yet arrived at the other
-- ---------------------------------------------------------------------------
CREATE VIEW v_stock_in_transit AS
SELECT
    t.id                       AS transfer_id,
    t.document_number,
    t.source_warehouse_id,
    t.destination_warehouse_id,
    t.dispatched_at,
    tl.product_id,
    p.sku,
    tl.quantity                AS dispatched_quantity,
    tl.received_quantity,
    tl.quantity - tl.received_quantity AS in_transit_quantity
FROM warehouse_transfers t
JOIN warehouse_transfer_lines tl ON tl.transfer_id = t.id
JOIN products p ON p.id = tl.product_id
WHERE t.status = 'in_transit'
  AND tl.quantity > tl.received_quantity;

COMMENT ON VIEW v_stock_in_transit IS
    'In-transit stock belongs to no warehouse, so it deliberately does not appear in stock_balances. Add this view to a stock report when the business wants "on hand + on the road".';

-- ---------------------------------------------------------------------------
-- Order values, derived rather than stored, so they cannot drift from the lines
-- ---------------------------------------------------------------------------
CREATE VIEW v_sales_order_totals AS
SELECT
    so.id AS sales_order_id,
    so.document_number,
    so.customer_id,
    so.order_date,
    so.status,
    count(sol.id)                          AS line_count,
    COALESCE(sum(sol.line_total), 0)::numeric(18, 2) AS order_total,
    COALESCE(sum(sol.quantity), 0)         AS ordered_quantity,
    COALESCE(sum(sol.shipped_quantity), 0) AS shipped_quantity
FROM sales_orders so
LEFT JOIN sales_order_lines sol ON sol.sales_order_id = so.id
GROUP BY so.id;

-- ---------------------------------------------------------------------------
-- Proving the invariant of requirement 2
-- ---------------------------------------------------------------------------
-- Returns one row per (product, warehouse) where the cached balance disagrees
-- with the ledger. An empty result is the invariant holding. Run it in tests
-- and from a nightly job.
CREATE OR REPLACE FUNCTION verify_stock_balances()
RETURNS TABLE (
    product_id      bigint,
    warehouse_id    bigint,
    cached_quantity numeric(18, 4),
    ledger_quantity numeric(18, 4),
    difference      numeric(18, 4)
)
LANGUAGE sql
STABLE
AS $$
    SELECT
        COALESCE(b.product_id, l.product_id)     AS product_id,
        COALESCE(b.warehouse_id, l.warehouse_id) AS warehouse_id,
        COALESCE(b.quantity, 0)                  AS cached_quantity,
        COALESCE(l.ledger_quantity, 0)           AS ledger_quantity,
        COALESCE(b.quantity, 0) - COALESCE(l.ledger_quantity, 0) AS difference
    FROM stock_balances b
    FULL OUTER JOIN (
        SELECT m.product_id,
               m.warehouse_id,
               sum(m.quantity)::numeric(18, 4) AS ledger_quantity
          FROM stock_movements m
         GROUP BY m.product_id, m.warehouse_id
    ) l ON l.product_id = b.product_id AND l.warehouse_id = b.warehouse_id
    WHERE COALESCE(b.quantity, 0) IS DISTINCT FROM COALESCE(l.ledger_quantity, 0);
$$;

COMMENT ON FUNCTION verify_stock_balances() IS
    'Requirement 2 as an executable assertion: SELECT count(*) FROM verify_stock_balances() must be 0.';

-- Same idea for reservations.
CREATE OR REPLACE FUNCTION verify_stock_reservations()
RETURNS TABLE (
    product_id      bigint,
    warehouse_id    bigint,
    cached_reserved numeric(18, 4),
    actual_reserved numeric(18, 4)
)
LANGUAGE sql
STABLE
AS $$
    SELECT
        b.product_id,
        b.warehouse_id,
        b.reserved_quantity,
        COALESCE(r.total, 0)::numeric(18, 4)
    FROM stock_balances b
    LEFT JOIN (
        SELECT product_id, warehouse_id, sum(quantity) AS total
          FROM stock_reservations
         WHERE status = 'active'
         GROUP BY product_id, warehouse_id
    ) r ON r.product_id = b.product_id AND r.warehouse_id = b.warehouse_id
    WHERE b.reserved_quantity IS DISTINCT FROM COALESCE(r.total, 0)::numeric(18, 4);
$$;

-- ---------------------------------------------------------------------------
-- Disaster recovery: recompute the rollup from the ledger
-- ---------------------------------------------------------------------------
-- The ledger is the source of truth, so the rollup is always reconstructible.
-- Take an exclusive lock: a rebuild that races with live postings would write
-- back a stale sum.
CREATE OR REPLACE FUNCTION rebuild_stock_balances()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_rows bigint;
BEGIN
    LOCK TABLE stock_balances IN EXCLUSIVE MODE;

    -- Zero first, so intermediate states never trip reserved <= quantity.
    UPDATE stock_balances SET quantity = 0, reserved_quantity = 0;

    INSERT INTO stock_balances AS b (product_id, warehouse_id, quantity, last_movement_id)
    SELECT m.product_id, m.warehouse_id, sum(m.quantity), max(m.id)
      FROM stock_movements m
     GROUP BY m.product_id, m.warehouse_id
    ON CONFLICT (product_id, warehouse_id) DO UPDATE
        SET quantity         = EXCLUDED.quantity,
            last_movement_id = EXCLUDED.last_movement_id,
            updated_at       = now();

    GET DIAGNOSTICS v_rows = ROW_COUNT;

    UPDATE stock_balances b
       SET reserved_quantity = COALESCE((
               SELECT sum(r.quantity)
                 FROM stock_reservations r
                WHERE r.product_id = b.product_id
                  AND r.warehouse_id = b.warehouse_id
                  AND r.status = 'active'
           ), 0),
           updated_at = now();

    RETURN v_rows;
END;
$$;

COMMENT ON FUNCTION rebuild_stock_balances() IS
    'Recomputes the whole rollup from stock_movements and active reservations. Safe to run at any time; takes an EXCLUSIVE lock on stock_balances.';
