-- 0022_supplier_opening_and_imports.sql
-- The supplier side of the migration story: what we had already bought and paid
-- before this system, and which documents came from a spreadsheet.
--
-- The mirror of 0020 (customers) and 0021 (sales), and the reasoning in both
-- applies here unchanged with the money flowing the other way. Read those first
-- if this is the file you landed on.

-- ---------------------------------------------------------------------------
-- Opening balances
-- ---------------------------------------------------------------------------
--
-- What we owe a supplier is derived: the total of their posted, unvoided
-- receipt lines minus the total of their payments. A supplier we have bought
-- from for years and are only now entering into a system has no receipts here
-- to derive from -- just three numbers in somebody's Excel file.
--
-- Two columns hold what the previous books said. Everything after the import is
-- documents, as before.
--
--     supplier paid = opening_paid        + SUM(supplier_payments.amount)
--     we owe them   = opening_debt        + SUM(receipt line totals) - SUM(payments)
--     opening_debt  = opening_trade_total - opening_paid
--
-- Unlike the customer side, nothing outside the database needs teaching about
-- these: `supplierBalances` already computes the supplier totals in SQL, so
-- adding them to that one query makes imported figures correct everywhere at
-- once. That is the payoff for having put the arithmetic on this side.

ALTER TABLE suppliers
    ADD COLUMN IF NOT EXISTS opening_trade_total numeric(18, 2) NOT NULL DEFAULT 0;
ALTER TABLE suppliers
    ADD COLUMN IF NOT EXISTS opening_paid numeric(18, 2) NOT NULL DEFAULT 0;

ALTER TABLE suppliers
    ADD CONSTRAINT suppliers_opening_trade_total_check CHECK (opening_trade_total >= 0);
ALTER TABLE suppliers
    ADD CONSTRAINT suppliers_opening_paid_check CHECK (opening_paid >= 0);

-- As on customers, `opening_paid` may exceed `opening_trade_total`: a supplier
-- we have overpaid is a real state, and refusing it would make whoever is
-- importing edit their spreadsheet until the database stopped complaining --
-- losing the very discrepancy the import should be surfacing.

COMMENT ON COLUMN suppliers.opening_trade_total IS
    'What we had bought from this supplier in total before this system, from the imported books.';
COMMENT ON COLUMN suppliers.opening_paid IS
    'What we had already paid them. Their opening debt is opening_trade_total - opening_paid.';

-- ---------------------------------------------------------------------------
-- Imported deliveries
-- ---------------------------------------------------------------------------
--
-- The exact counterpart of sales_orders.imported_at (0021). An imported
-- delivery is a `goods_receipts` row with lines and **no stock movements**: the
-- goods arrived before this system existed and the shelves already count them.
-- Writing movements would add the same stock twice.
--
-- Note the asymmetry with a sale, which is prevented from double-counting by a
-- constraint -- stock cannot go negative, so an over-large sales import fails
-- loudly. An over-large *purchase* import has no such backstop: it would
-- silently inflate every balance in the warehouse. That makes this marker, and
-- the code that respects it, more important on this side rather than less.

ALTER TABLE goods_receipts ADD COLUMN IF NOT EXISTS imported_at timestamptz;

CREATE INDEX IF NOT EXISTS goods_receipts_imported_idx
    ON goods_receipts (imported_at DESC)
    WHERE imported_at IS NOT NULL;

COMMENT ON COLUMN goods_receipts.imported_at IS
    'Set when the receipt came from a spreadsheet import rather than the counter. Such receipts have no stock movements: the goods arrived before this system existed. NULL for everything recorded here.';

-- ---------------------------------------------------------------------------
-- Imported payments
-- ---------------------------------------------------------------------------
--
-- Payments move no stock, so this marker buys nothing structural. It exists for
-- one reason: an import that cannot be identified afterwards is an import that
-- cannot be undone, and every one of these files is uploaded by somebody who
-- may be about to upload it a second time.

ALTER TABLE supplier_payments ADD COLUMN IF NOT EXISTS imported_at timestamptz;

CREATE INDEX IF NOT EXISTS supplier_payments_imported_idx
    ON supplier_payments (imported_at DESC)
    WHERE imported_at IS NOT NULL;

COMMENT ON COLUMN supplier_payments.imported_at IS
    'Set when the payment came from a spreadsheet import. Lets a mistaken batch be found and removed.';
