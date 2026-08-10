-- 0018_app_settings.sql
-- Settings that belong to the business rather than to any one record or user.
--
-- ---------------------------------------------------------------------------
-- Why a one-row table and not a key/value store
-- ---------------------------------------------------------------------------
--
-- The obvious shape for "settings" is (key text, value text), and it is the
-- wrong one here. Every value comes back as text, so the type of each setting
-- lives in whichever service happens to read it, the database can say nothing
-- about what is valid, and `client_loan_cutline = 'вчера'` is a row Postgres is
-- happy to store. This schema puts its rules in the schema everywhere else --
-- the check constraints on stock, the CHECK on users.is_root -- and there is no
-- reason for settings to be the exception.
--
-- So: one row, one column per setting, each typed and constrained. Adding a
-- setting is a migration that says exactly what it is, which is the same cost
-- as a key/value insert and considerably more honest.
--
-- The row is pinned to id = 1 by a CHECK. That is what makes "the settings" a
-- single thing that always exists: readers never handle "no rows yet", writers
-- never race to create it, and there is no way to end up with two competing
-- rows and a query that picks whichever sorts first. The application is
-- single-tenant -- one company, one counter -- and this is that fact written
-- down where it can be enforced.

CREATE TABLE IF NOT EXISTS app_settings (
    id                  smallint    PRIMARY KEY DEFAULT 1 CHECK (id = 1),

    -- The debt at which a client starts being shown as a problem on the
    -- clients screen: highlighted, and sorted to the top of the list.
    --
    -- numeric(18, 4) like every other money column, though the counter deals in
    -- whole сум -- a figure that is compared against customer balances has to
    -- be the same type as those balances, or the comparison acquires a rounding
    -- rule nobody chose.
    --
    -- Zero means off, which is why the column is NOT NULL with a zero default
    -- rather than nullable. "No cutline" and "a cutline of nothing" would
    -- otherwise be two states that look different in the database and identical
    -- on the screen, and every reader would have to collapse them again.
    client_loan_cutline numeric(18, 4) NOT NULL DEFAULT 0
        CHECK (client_loan_cutline >= 0),

    updated_at          timestamptz NOT NULL DEFAULT now(),
    -- Who set it. ON DELETE RESTRICT matches the rest of the schema: a user who
    -- has touched anything cannot be hard deleted, they are deactivated.
    updated_by          bigint      REFERENCES users (id) ON DELETE RESTRICT
);

COMMENT ON TABLE app_settings IS
    'Business-wide settings. Exactly one row, pinned to id = 1 by a CHECK; readers can assume it exists.';

COMMENT ON COLUMN app_settings.client_loan_cutline IS
    'Debt above which a client is highlighted and sorted to the top of the clients list. 0 = feature off. Compared strictly (loan > cutline).';

-- The row itself. Created here so that every environment has it from the moment
-- the migration lands, and nothing downstream needs an "insert if missing".
INSERT INTO app_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
