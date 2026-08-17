-- 0021_imported_sales.sql
-- Marking a sale that came from a spreadsheet rather than from the counter.
--
-- ---------------------------------------------------------------------------
-- What an imported sale is, and is not
-- ---------------------------------------------------------------------------
--
-- A sale recorded at the counter is two documents: a `sales_orders` row, which
-- is what the customer owes, and a `shipments` row, which is what left the
-- warehouse. Only the second one touches stock.
--
-- A sale imported from a spreadsheet gets the first and not the second, and
-- that is the whole design. The goods left months ago; the shelves already
-- reflect it. Writing shipments for them would decrement stock a second time
-- for movements that have already happened -- and on any real history it would
-- simply fail, because `stock_balances_quantity_non_negative` refuses to let a
-- balance go below zero. The money is what is missing from the system, so the
-- money is what the import writes.
--
-- The absence of a shipment is therefore not an omission to be tidied up later.
-- It is the honest statement that this system never shipped these goods.
--
-- ---------------------------------------------------------------------------
-- Why the column exists
-- ---------------------------------------------------------------------------
--
-- Two reasons, and the second is the one that matters.
--
-- 1. It can be reported on: "these forty sales came from the March import".
--
-- 2. It is how the code knows not to reverse stock that never moved. Deleting a
--    counter sale posts a compensating adjustment to put the goods back;
--    deleting an imported sale must not, because nothing came off the shelf
--    when it was created. The application reads that from the presence of a
--    shipment rather than from this column -- a shipment is the thing that
--    actually moved stock, so it is the honest test -- but this column is what
--    makes the distinction visible to a human reading the table.

ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS imported_at timestamptz;

-- Only the imported rows, which are the minority and the ones anybody filters
-- for. A full index would be mostly NULLs.
CREATE INDEX IF NOT EXISTS sales_orders_imported_idx
    ON sales_orders (imported_at DESC)
    WHERE imported_at IS NOT NULL;

COMMENT ON COLUMN sales_orders.imported_at IS
    'Set when the order came from a spreadsheet import rather than the counter. Such orders have no shipment and moved no stock: the goods left before this system existed. NULL for everything recorded here.';
