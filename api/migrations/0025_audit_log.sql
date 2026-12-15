-- 0025_audit_log.sql
-- Who changed what, and when: one row per data change made through the API.
--
-- ---------------------------------------------------------------------------
-- What gets a row
-- ---------------------------------------------------------------------------
--
-- Every successful write to business data: postings (a sale, a delivery, a
-- payment), corrections (editing or deleting any of them), reference data
-- (clients, suppliers, items, staff, warehouses, settings), and the Excel
-- imports. Not sign-ins, not sessions, not user management -- those are
-- access events, not data, and the owner asked for the latter.
--
-- One row per *business action*, not per table row touched. Deleting a sale
-- cancels the order, drops its till payment and posts a compensating
-- inventory_adjustment; that is one row here ("Продажа #12 удалена"), because
-- that is the act a person performed. The ledger rows it produced are already
-- recorded, append-only, in stock_movements.
--
-- ---------------------------------------------------------------------------
-- Written in the same transaction as the change
-- ---------------------------------------------------------------------------
--
-- See src/services/audit.ts. A change that rolls back leaves no row, and a row
-- cannot be lost from a change that committed. That is why this is a table in
-- the same database and not a log file or a queue.

CREATE TABLE audit_log (
    id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    -- NOT NULL: every write route sits behind the session gate, so every change
    -- has a person behind it. RESTRICT rather than CASCADE or SET NULL because
    -- a log that loses its author when an account is removed is not a log;
    -- users are deactivated, not deleted.
    user_id     bigint      NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    action      text        NOT NULL,
    -- The record's kind, by *table* rather than by route: /api/products and
    -- /api/wholesale/items write the same rows, and filtering by
    -- (entity, entity_id) must return the whole history of one record whichever
    -- screen it was edited from.
    entity      text        NOT NULL,
    -- Text, not bigint: settings has no id worth the name, and an import
    -- touches many records at once and so has none (NULL).
    entity_id   text,
    -- One line in Russian, for the list screen. Written at the time of the
    -- change, so it keeps the names as they were then.
    summary     text        NOT NULL,
    -- The record as the API returned it before and after the change: `after`
    -- only for a create, `before` only for a delete, both for an update.
    before      jsonb,
    after       jsonb,
    -- Anything else worth keeping. For imports: row and outcome counts, never
    -- the file's contents.
    meta        jsonb,

    CONSTRAINT audit_log_action_check
        CHECK (action IN ('create', 'update', 'delete', 'import')),
    CONSTRAINT audit_log_entity_check
        CHECK (entity IN ('item_type', 'item', 'income', 'client', 'sale', 'client_payment',
                          'supplier', 'supplier_payment', 'expense', 'staff', 'settings',
                          'warehouse'))
);

COMMENT ON TABLE audit_log IS
    'Append-only log of every data change made through the API, written in the same transaction as the change. Readable with the root permission only (GET /api/audit-logs).';

-- The list screen: newest first, all of it.
CREATE INDEX audit_log_occurred_at_idx ON audit_log (occurred_at DESC, id DESC);

-- "What did this person do" and "what happened to sales".
CREATE INDEX audit_log_user_idx   ON audit_log (user_id, occurred_at DESC);
CREATE INDEX audit_log_entity_idx ON audit_log (entity, occurred_at DESC);

-- "The history of this one record."
CREATE INDEX audit_log_record_idx ON audit_log (entity, entity_id, occurred_at DESC);

-- ---------------------------------------------------------------------------
-- Append-only enforcement
-- ---------------------------------------------------------------------------
--
-- The same guard stock_movements has (0005): a log that can be edited by
-- whoever it records is not evidence of anything. The test suite's reset
-- disables these for the length of a TRUNCATE (tests/resetTables.ts), which
-- needs table ownership -- true of the local test database, not of production.

CREATE OR REPLACE FUNCTION audit_log_forbid_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION
        'audit_log is append-only: % is not permitted on this table', TG_OP
        USING
            ERRCODE = 'restrict_violation',
            HINT    = 'The audit log records history; it is never edited or removed.';
    RETURN NULL;
END;
$$;

CREATE TRIGGER audit_log_no_mutation
    BEFORE UPDATE OR DELETE ON audit_log
    FOR EACH ROW EXECUTE FUNCTION audit_log_forbid_mutation();

CREATE TRIGGER audit_log_no_truncate
    BEFORE TRUNCATE ON audit_log
    FOR EACH STATEMENT EXECUTE FUNCTION audit_log_forbid_mutation();
