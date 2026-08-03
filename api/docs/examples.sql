-- ===========================================================================
-- examples.sql -- worked queries for the wholesale schema
-- ===========================================================================
-- $1, $2, ... are node-postgres parameter placeholders; these are meant to be
-- pasted into repository/service code, not run as-is.
--
-- Contents
--   1. Recording a goods receipt
--   2. Reserving stock for a confirmed order
--   3. Recording a shipment  <-- the concurrency-critical one
--   4. Current remaining stock per warehouse
--   5. Low stock report
--   6. Stock movement history for one product
--   7. Orders by customer and date range
--   8. Two-phase warehouse transfer
--   9. Resolving a customer price
--  10. Verifying the cached rollup
-- ===========================================================================


-- ---------------------------------------------------------------------------
-- 1. RECORDING A GOODS RECEIPT
-- ---------------------------------------------------------------------------
-- Inbound stock never needs locking: adding to a balance cannot make it
-- negative, and the ON CONFLICT DO UPDATE inside the rollup trigger takes the
-- row lock it needs by itself.
--
-- $1 = goods_receipt_id, $2 = user_id
BEGIN;

    -- Post the header first (draft -> posted is always allowed; the immutability
    -- guard only bites once movements exist).
    UPDATE goods_receipts
       SET status      = 'posted',
           posted_by   = $2,
           posted_at   = now(),
           received_at = COALESCE(received_at, now())
     WHERE id = $1
       AND status = 'draft';
    -- 0 rows updated => the receipt was already posted; ROLLBACK.

    -- One movement per line. The rollup trigger updates stock_balances in this
    -- same transaction, so the invariant can never be observed broken.
    INSERT INTO stock_movements (
        product_id, warehouse_id, movement_type, quantity, unit_cost,
        ref_type, ref_id, ref_line_id, occurred_at, created_by
    )
    SELECT
        grl.product_id,
        gr.warehouse_id,
        'receipt',
        grl.quantity,          -- positive: the sign CHECK enforces it
        grl.unit_cost,
        'goods_receipt',
        gr.id,
        grl.id,
        gr.received_at,
        $2
    FROM goods_receipts gr
    JOIN goods_receipt_lines grl ON grl.goods_receipt_id = gr.id
    WHERE gr.id = $1;

    -- Keep the last purchase cost handy for the next receipt's default.
    UPDATE product_suppliers ps
       SET last_cost  = grl.unit_cost,
           updated_at = now()
      FROM goods_receipt_lines grl
      JOIN goods_receipts gr ON gr.id = grl.goods_receipt_id
     WHERE grl.goods_receipt_id = $1
       AND ps.product_id  = grl.product_id
       AND ps.supplier_id = gr.supplier_id;

COMMIT;


-- ---------------------------------------------------------------------------
-- 2. RESERVING STOCK FOR A CONFIRMED ORDER
-- ---------------------------------------------------------------------------
-- Reserving is not a movement: nothing has physically moved. It raises
-- stock_balances.reserved_quantity, which lowers available_quantity for
-- everyone else.
--
-- The CHECK (reserved_quantity <= quantity) is what makes this safe under
-- concurrency -- two sales managers reserving the last pallet at the same
-- moment cannot both win; the second transaction fails the constraint.
--
-- $1 = sales_order_id, $2 = user_id
BEGIN;

    -- Lock the balances first so the error surfaces as a clean "not enough
    -- stock" rather than as a constraint violation on commit.
    SELECT b.product_id, b.available_quantity
      FROM stock_balances b
     WHERE b.warehouse_id = (SELECT warehouse_id FROM sales_orders WHERE id = $1)
       AND b.product_id IN (SELECT product_id FROM sales_order_lines WHERE sales_order_id = $1)
     ORDER BY b.product_id            -- deterministic order: see section 3
       FOR UPDATE OF b;

    INSERT INTO stock_reservations (
        sales_order_id, sales_order_line_id, product_id, warehouse_id,
        quantity, status, created_by
    )
    SELECT so.id, sol.id, sol.product_id, so.warehouse_id,
           sol.quantity - sol.shipped_quantity, 'active', $2
      FROM sales_orders so
      JOIN sales_order_lines sol ON sol.sales_order_id = so.id
     WHERE so.id = $1
       AND sol.quantity > sol.shipped_quantity;

    UPDATE sales_orders
       SET status = 'confirmed', confirmed_at = now()
     WHERE id = $1 AND status = 'draft';

COMMIT;

-- Releasing a reservation (order cancelled, or line reduced):
UPDATE stock_reservations
   SET status = 'released', released_at = now()
 WHERE sales_order_id = $1 AND status = 'active';


-- ===========================================================================
-- 3. RECORDING A SHIPMENT  --  how to lock so overselling is impossible
-- ===========================================================================
-- The problem
-- -----------
-- Two warehouse workers post a shipment for the same SKU from the same
-- warehouse at the same instant. Both read "80 on hand", both decide 50 is
-- fine, both insert a -50 movement. Without locking, the naive outcome is
-- -20 on hand.
--
-- Why the CHECK constraint alone is not the answer
-- ------------------------------------------------
-- stock_balances_quantity_non_negative WOULD catch this: the rollup trigger
-- updates the same balance row from both transactions, the second one blocks
-- on the row lock until the first commits, then re-evaluates the CHECK against
-- the committed value 30 and aborts with a constraint violation.
--
-- So the database is already safe. Locking explicitly buys three things:
--   * the failure arrives as a domain error ("insufficient stock for SKU X:
--     30 available, 50 requested") instead of an opaque check violation,
--   * it arrives BEFORE the transaction did any other work, and
--   * the availability decision and the write happen under one lock, so no
--     intermediate read can ever be stale.
--
-- The rule
-- --------
-- Lock every (product, warehouse) balance row this shipment touches, in ONE
-- statement, ORDER BY product_id, before reading availability. One statement
-- with a deterministic order is what prevents two multi-line shipments with
-- overlapping products from deadlocking each other: both take the locks in
-- ascending product_id order, so one simply waits.
--
-- $1 = shipment_id, $2 = user_id
-- ===========================================================================
BEGIN;

    -- ---- STEP 1: freeze every balance row this shipment touches -----------
    -- FOR UPDATE OF b locks only stock_balances, not shipment_lines.
    -- Any concurrent shipment for the same SKU now waits here.
    SELECT b.product_id,
           b.quantity,
           b.reserved_quantity,
           b.available_quantity
      FROM stock_balances b
     WHERE b.warehouse_id = (SELECT warehouse_id FROM shipments WHERE id = $1)
       AND b.product_id IN (SELECT product_id FROM shipment_lines WHERE shipment_id = $1)
     ORDER BY b.product_id
       FOR UPDATE OF b;

    -- ---- STEP 2: decide, under that lock ---------------------------------
    -- Claimable = what is free to anyone, PLUS what this order already had
    -- reserved for itself. Without the second term a fully reserved order
    -- could never ship, because its own reservation would block it.
    --
    -- Every row this returns is a line that cannot be fulfilled. If it returns
    -- anything, ROLLBACK and report it to the user.
    SELECT sl.product_id,
           sum(sl.quantity)                       AS requested,
           b.quantity                             AS on_hand,
           b.available_quantity + COALESCE(own.reserved, 0) AS claimable
      FROM shipment_lines sl
      JOIN shipments s      ON s.id = sl.shipment_id
      JOIN stock_balances b ON b.product_id = sl.product_id
                           AND b.warehouse_id = s.warehouse_id
      LEFT JOIN LATERAL (
          SELECT sum(r.quantity) AS reserved
            FROM stock_reservations r
           WHERE r.sales_order_id = s.sales_order_id
             AND r.product_id     = sl.product_id
             AND r.warehouse_id   = s.warehouse_id
             AND r.status         = 'active'
      ) own ON true
     WHERE sl.shipment_id = $1
     GROUP BY sl.product_id, b.quantity, b.available_quantity, own.reserved
    HAVING sum(sl.quantity) > b.available_quantity + COALESCE(own.reserved, 0);

    -- ---- STEP 3: consume the reservations BEFORE writing the movements ----
    -- ORDER MATTERS. stock_balances carries CHECK (reserved_quantity <=
    -- quantity). Shipping 100 units that are 100 reserved would, if the
    -- movement went first, momentarily leave quantity = 0 with
    -- reserved_quantity = 100 and abort the transaction. Release the promise,
    -- then move the goods.
    --
    -- A partial shipment only consumes its own share: the reservation shrinks
    -- and stays active, so the unshipped remainder of the order stays held.
    UPDATE stock_reservations r
       SET quantity    = CASE WHEN r.quantity > x.shipped
                              THEN r.quantity - x.shipped
                              ELSE r.quantity END,
           status      = CASE WHEN r.quantity > x.shipped
                              THEN 'active'::reservation_status
                              ELSE 'consumed'::reservation_status END,
           released_at = CASE WHEN r.quantity > x.shipped THEN NULL ELSE now() END,
           updated_at  = now()
      FROM (
          SELECT sl.sales_order_line_id, sum(sl.quantity) AS shipped
            FROM shipment_lines sl
           WHERE sl.shipment_id = $1
           GROUP BY sl.sales_order_line_id
      ) x
     WHERE r.sales_order_line_id = x.sales_order_line_id
       AND r.status = 'active';

    -- ---- STEP 4: write the ledger ----------------------------------------
    -- Negative quantity: the sign CHECK requires it for 'shipment'.
    INSERT INTO stock_movements (
        product_id, warehouse_id, movement_type, quantity, unit_cost,
        ref_type, ref_id, ref_line_id, occurred_at, created_by
    )
    SELECT sl.product_id,
           s.warehouse_id,
           'shipment',
           -sl.quantity,
           p.default_cost,
           'shipment',
           s.id,
           sl.id,
           COALESCE(s.shipped_at, now()),
           $2
      FROM shipments s
      JOIN shipment_lines sl ON sl.shipment_id = s.id
      JOIN products p        ON p.id = sl.product_id
     WHERE s.id = $1;

    -- ---- STEP 5: post the documents --------------------------------------
    UPDATE shipments
       SET status     = 'posted',
           posted_by  = $2,
           posted_at  = now(),
           shipped_at = COALESCE(shipped_at, now())
     WHERE id = $1 AND status = 'draft';

    -- shipped_quantity on the order lines is already maintained by trigger, so
    -- the order status follows directly from the lines.
    UPDATE sales_orders so
       SET status = CASE
                        WHEN NOT EXISTS (
                            SELECT 1 FROM sales_order_lines sol
                             WHERE sol.sales_order_id = so.id
                               AND sol.shipped_quantity < sol.quantity
                        ) THEN 'shipped'::sales_order_status
                        ELSE 'partially_shipped'::sales_order_status
                    END
     WHERE so.id = (SELECT sales_order_id FROM shipments WHERE id = $1)
       AND so.status IN ('confirmed', 'partially_shipped');

COMMIT;

-- ---------------------------------------------------------------------------
-- 3b. Proving it: run these two sessions side by side
-- ---------------------------------------------------------------------------
-- Starting point: 80 units of product 1 in warehouse 1, nothing reserved.
--
--   Session A                          Session B
--   ---------------------------------  ---------------------------------
--   BEGIN;
--   SELECT ... FOR UPDATE;   -- gets 80
--                                      BEGIN;
--                                      SELECT ... FOR UPDATE;  -- BLOCKS
--   INSERT movement -50;
--   COMMIT;                            -- unblocks, now reads 30
--                                      -- step 2 returns a row: 50 > 30
--                                      ROLLBACK;
--
-- Without step 1, session B would read 80 before A committed and insert a
-- second -50. The rollup trigger would then still stop it -- the balance CHECK
-- fires on the trigger's UPDATE -- but as a constraint violation on an already
-- half-done transaction rather than as a clean pre-flight failure.


-- ---------------------------------------------------------------------------
-- 4. CURRENT REMAINING STOCK PER WAREHOUSE
-- ---------------------------------------------------------------------------
-- Index-only scan on stock_balances_warehouse_idx for the balance side.
-- $1 = warehouse_id
SELECT sku,
       product_name,
       unit_of_measure,
       on_hand_quantity,
       reserved_quantity,
       available_quantity
  FROM v_stock_availability
 WHERE warehouse_id = $1
   AND on_hand_quantity > 0
 ORDER BY sku;

-- One SKU across every warehouse, plus the company total.
-- $1 = product_id
SELECT warehouse_code,
       on_hand_quantity,
       reserved_quantity,
       available_quantity,
       sum(on_hand_quantity)   OVER () AS company_on_hand,
       sum(available_quantity) OVER () AS company_available
  FROM v_stock_availability
 WHERE product_id = $1
 ORDER BY warehouse_code;

-- Same figure straight from the ledger, bypassing the cache. This is what the
-- rollup is asserted against; it should always agree.
-- $1 = product_id, $2 = warehouse_id
SELECT COALESCE(sum(quantity), 0) AS on_hand
  FROM stock_movements
 WHERE product_id = $1 AND warehouse_id = $2;


-- ---------------------------------------------------------------------------
-- 5. LOW STOCK REPORT
-- ---------------------------------------------------------------------------
-- Everything at or below its reorder point in one warehouse, worst first.
-- $1 = warehouse_id
SELECT sku,
       product_name,
       available_quantity,
       reorder_point,
       reorder_point - available_quantity AS shortfall
  FROM v_stock_availability
 WHERE warehouse_id = $1
   AND is_low_stock
 ORDER BY (reorder_point - available_quantity) DESC;

-- Company wide, including SKUs that have a balance row nowhere (never stocked)
-- is a different question -- this one covers SKUs that are low where they are
-- held, which is the restocking question.
SELECT warehouse_code, sku, product_name, available_quantity, reorder_point
  FROM v_stock_availability
 WHERE is_low_stock
 ORDER BY warehouse_code, sku;


-- ---------------------------------------------------------------------------
-- 6. STOCK MOVEMENT HISTORY FOR ONE PRODUCT
-- ---------------------------------------------------------------------------
-- Ledger report with a running balance, resolving the polymorphic reference to
-- the document number of whatever caused each row.
-- Uses stock_movements_product_warehouse_time_idx.
--
-- $1 = product_id, $2 = warehouse_id, $3 = from timestamptz, $4 = to timestamptz
SELECT m.occurred_at,
       m.movement_type,
       m.quantity,
       sum(m.quantity) OVER (ORDER BY m.occurred_at, m.id) AS running_balance,
       m.ref_type,
       m.ref_id,
       CASE m.ref_type
           WHEN 'goods_receipt' THEN (SELECT document_number FROM goods_receipts       WHERE id = m.ref_id)
           WHEN 'shipment'      THEN (SELECT document_number FROM shipments            WHERE id = m.ref_id)
           WHEN 'transfer'      THEN (SELECT document_number FROM warehouse_transfers  WHERE id = m.ref_id)
           WHEN 'return'        THEN (SELECT document_number FROM returns              WHERE id = m.ref_id)
           WHEN 'write_off'     THEN (SELECT document_number FROM write_offs           WHERE id = m.ref_id)
           WHEN 'adjustment'    THEN (SELECT document_number FROM inventory_adjustments WHERE id = m.ref_id)
       END AS document_number,
       u.full_name AS created_by,
       m.note
  FROM stock_movements m
  JOIN users u ON u.id = m.created_by
 WHERE m.product_id   = $1
   AND m.warehouse_id = $2
   AND m.occurred_at >= $3
   AND m.occurred_at  < $4
 ORDER BY m.occurred_at, m.id;

-- Opening and closing balance for a period, from the ledger alone.
-- $1 = product_id, $2 = warehouse_id, $3 = from, $4 = to
SELECT
    COALESCE(sum(quantity) FILTER (WHERE occurred_at <  $3), 0) AS opening_balance,
    COALESCE(sum(quantity) FILTER (WHERE occurred_at >= $3 AND occurred_at < $4 AND quantity > 0), 0) AS total_in,
    COALESCE(sum(quantity) FILTER (WHERE occurred_at >= $3 AND occurred_at < $4 AND quantity < 0), 0) AS total_out,
    COALESCE(sum(quantity) FILTER (WHERE occurred_at <  $4), 0) AS closing_balance
  FROM stock_movements
 WHERE product_id = $1 AND warehouse_id = $2;

-- Movement breakdown by type for a warehouse over a period -- the shape of an
-- inventory activity report.
-- $1 = warehouse_id, $2 = from, $3 = to
SELECT movement_type,
       count(*)      AS movement_count,
       sum(quantity) AS net_quantity
  FROM stock_movements
 WHERE warehouse_id = $1
   AND occurred_at >= $2
   AND occurred_at  < $3
 GROUP BY movement_type
 ORDER BY movement_type;


-- ---------------------------------------------------------------------------
-- 7. ORDERS BY CUSTOMER AND DATE RANGE
-- ---------------------------------------------------------------------------
-- Uses sales_orders_customer_date_idx.
-- $1 = customer_id, $2 = from date, $3 = to date
SELECT so.document_number,
       so.order_date,
       so.status,
       w.code AS warehouse_code,
       t.line_count,
       t.order_total,
       t.ordered_quantity,
       t.shipped_quantity
  FROM sales_orders so
  JOIN warehouses w           ON w.id = so.warehouse_id
  JOIN v_sales_order_totals t ON t.sales_order_id = so.id
 WHERE so.customer_id = $1
   AND so.order_date >= $2
   AND so.order_date <= $3
 ORDER BY so.order_date DESC, so.id DESC;


-- ---------------------------------------------------------------------------
-- 8. TWO-PHASE WAREHOUSE TRANSFER
-- ---------------------------------------------------------------------------
-- Phase 1: dispatch. Same locking discipline as a shipment -- stock is leaving
-- a warehouse, so it can be oversold.
-- $1 = transfer_id, $2 = user_id
BEGIN;

    SELECT b.product_id, b.available_quantity
      FROM stock_balances b
     WHERE b.warehouse_id = (SELECT source_warehouse_id FROM warehouse_transfers WHERE id = $1)
       AND b.product_id IN (SELECT product_id FROM warehouse_transfer_lines WHERE transfer_id = $1)
     ORDER BY b.product_id
       FOR UPDATE OF b;

    UPDATE warehouse_transfers
       SET status = 'in_transit', dispatched_at = now(), dispatched_by = $2
     WHERE id = $1 AND status = 'draft';

    INSERT INTO stock_movements (
        product_id, warehouse_id, movement_type, quantity,
        ref_type, ref_id, ref_line_id, occurred_at, created_by
    )
    SELECT tl.product_id, t.source_warehouse_id, 'transfer_out', -tl.quantity,
           'transfer', t.id, tl.id, t.dispatched_at, $2
      FROM warehouse_transfers t
      JOIN warehouse_transfer_lines tl ON tl.transfer_id = t.id
     WHERE t.id = $1;

COMMIT;

-- Phase 2: arrival. Record what was actually counted off the truck, then post
-- transfer_in for exactly that. A shortfall stays a net loss attributable to
-- this transfer -- do not also raise a write-off, that would subtract it twice.
--
-- $1 = transfer_id, $2 = user_id, $3 = jsonb [{"line_id":1,"received":10}, ...]
BEGIN;

    UPDATE warehouse_transfer_lines tl
       SET received_quantity = c.received,
           updated_at        = now()
      FROM jsonb_to_recordset($3) AS c(line_id bigint, received numeric)
     WHERE tl.id = c.line_id
       AND tl.transfer_id = $1;

    UPDATE warehouse_transfers
       SET status = 'received', received_at = now(), received_by = $2
     WHERE id = $1 AND status = 'in_transit';

    INSERT INTO stock_movements (
        product_id, warehouse_id, movement_type, quantity,
        ref_type, ref_id, ref_line_id, occurred_at, created_by, note
    )
    SELECT tl.product_id, t.destination_warehouse_id, 'transfer_in', tl.received_quantity,
           'transfer', t.id, tl.id, t.received_at, $2,
           CASE WHEN tl.received_quantity < tl.quantity
                THEN 'transit shortfall: ' || (tl.quantity - tl.received_quantity)::text
           END
      FROM warehouse_transfers t
      JOIN warehouse_transfer_lines tl ON tl.transfer_id = t.id
     WHERE t.id = $1
       AND tl.received_quantity > 0;   -- a zero movement is rejected by CHECK

COMMIT;


-- ---------------------------------------------------------------------------
-- 9. RESOLVING A CUSTOMER PRICE
-- ---------------------------------------------------------------------------
-- Customer list tier -> default list tier -> products.base_price.
-- Within a list, the highest quantity break that the order quantity reaches
-- wins; the EXCLUDE constraint guarantees at most one row per tier per day.
--
-- $1 = customer_id, $2 = product_id, $3 = quantity, $4 = date
SELECT COALESCE(
    (SELECT pli.unit_price
       FROM price_list_items pli
       JOIN customers c ON c.price_list_id = pli.price_list_id
      WHERE c.id = $1
        AND pli.product_id   = $2
        AND pli.min_quantity <= $3
        AND $4 BETWEEN pli.valid_from AND COALESCE(pli.valid_to, 'infinity'::date)
      ORDER BY pli.min_quantity DESC
      LIMIT 1),
    (SELECT pli.unit_price
       FROM price_list_items pli
       JOIN price_lists pl ON pl.id = pli.price_list_id
      WHERE pl.is_default
        AND pl.is_active
        AND pli.product_id   = $2
        AND pli.min_quantity <= $3
        AND $4 BETWEEN pli.valid_from AND COALESCE(pli.valid_to, 'infinity'::date)
      ORDER BY pli.min_quantity DESC
      LIMIT 1),
    (SELECT base_price FROM products WHERE id = $2)
) AS unit_price;


-- ---------------------------------------------------------------------------
-- 10. VERIFYING THE CACHED ROLLUP
-- ---------------------------------------------------------------------------
-- Requirement 2 as an assertion. Both must return zero rows; wire them into
-- the test suite and a nightly job.
SELECT * FROM verify_stock_balances();
SELECT * FROM verify_stock_reservations();

-- If they ever do not, the ledger wins:
SELECT rebuild_stock_balances();
