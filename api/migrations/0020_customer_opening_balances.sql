-- 0020_customer_opening_balances.sql
-- What a client had already traded and paid before this system existed.
--
-- ---------------------------------------------------------------------------
-- The problem these two columns solve
-- ---------------------------------------------------------------------------
--
-- Every balance in this schema is *derived*. What a client owes is
--
--     SUM(their posted order totals) - SUM(their payments)
--
-- and nothing stores it, deliberately -- 0014 argues the case at length: a
-- stored balance drifts the moment anything writes to it outside the one path
-- meant to.
--
-- That works perfectly for trade this system recorded, and not at all for trade
-- it did not. A wholesaler moving off a spreadsheet arrives with fifty clients
-- who have each traded for years, and the only surviving record is three
-- numbers per client: what they bought in total, what they have paid, and what
-- they still owe. There are no documents to import, because there never were
-- any -- just a row in somebody's Excel file.
--
-- ---------------------------------------------------------------------------
-- Why not synthesise documents instead
-- ---------------------------------------------------------------------------
--
-- The tempting alternative is to invent one big sales_order per client for the
-- historical total, so the existing derivation keeps working untouched. It was
-- rejected:
--
--   * `sales_order_lines.product_id` is NOT NULL, so every invented order needs
--     an invented product. That product then appears in the catalogue, in
--     stock reports and in every item dropdown at the counter, forever.
--   * Those orders would show up in the sales list as real sales with a real
--     date, and nobody would be able to tell them from the day's work.
--   * It states something false. We do not know that the client bought one item
--     for 5 000 000 on the day of the import; we know their old book said they
--     owed us money.
--
-- Two columns say exactly what is true and nothing more: this is what the
-- previous books recorded. Everything after the import is documents, as before.
--
-- ---------------------------------------------------------------------------
-- What the application must do with them
-- ---------------------------------------------------------------------------
--
--     client paid  = opening_paid        + SUM(customer_payments.amount)
--     client owes  = opening_debt        + SUM(order totals) - SUM(payments)
--     opening_debt = opening_trade_total - opening_paid
--
-- The debt is derived from the pair rather than stored as a third column, for
-- the same reason the rest of the balance is: three numbers where two will do
-- is one number that can disagree with the others.

ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS opening_trade_total numeric(18, 2) NOT NULL DEFAULT 0;
ALTER TABLE customers
    ADD COLUMN IF NOT EXISTS opening_paid numeric(18, 2) NOT NULL DEFAULT 0;

-- Neither can be negative. A negative "already traded" is meaningless, and a
-- negative "already paid" would be a refund -- a different event that would
-- need its own record rather than a sign flip in an opening balance.
ALTER TABLE customers
    ADD CONSTRAINT customers_opening_trade_total_check CHECK (opening_trade_total >= 0);
ALTER TABLE customers
    ADD CONSTRAINT customers_opening_paid_check CHECK (opening_paid >= 0);

-- Note what is deliberately *not* constrained: opening_paid may exceed
-- opening_trade_total. That is a client in credit -- they paid ahead, or the
-- old books were wrong in their favour -- and it is a real state a migration
-- has to be able to represent. Refusing it would force whoever is importing to
-- edit their spreadsheet until the database accepted it, which is how a
-- migration quietly loses the very discrepancies it should be surfacing.

COMMENT ON COLUMN customers.opening_trade_total IS
    'What this client had traded in total before this system, from the imported books. Not derived from any document here.';
COMMENT ON COLUMN customers.opening_paid IS
    'What this client had already paid before this system. Their opening debt is opening_trade_total - opening_paid.';
