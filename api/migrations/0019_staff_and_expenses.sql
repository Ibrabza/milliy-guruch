-- 0018_staff_and_expenses.sql
-- The people who spend company money, and what they spent it on.
--
-- ---------------------------------------------------------------------------
-- Why staff is not users
-- ---------------------------------------------------------------------------
--
-- The obvious shortcut is to hang expenses off `users` and call it done. It is
-- wrong on both sides of the relation.
--
-- Not every member of staff has a login. A driver who fuels the van and a
-- loader who buys rope both incur company expenses and neither has any business
-- authenticating to an inventory system; giving them a row in `users` to make
-- the foreign key work would mean either an account that can never sign in
-- (already a documented state, and a confusing one to multiply) or an account
-- that can, which is worse.
--
-- And not every user is staff whose spending is tracked. `users` answers "who
-- may operate this system"; `staff` answers "whose spending is on the company's
-- books". Those two sets overlap without either containing the other, and a
-- single table would have to carry both meanings with a nullable flag deciding
-- which one applies to each row.
--
-- The cost is one join when somebody wants both facts about the same human.
-- That is cheaper than the alternative, and reversible: linking the two later
-- is a nullable `user_id` on this table, not a rewrite.

CREATE TABLE staff (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    full_name  text        NOT NULL,
    -- Optional throughout: the counter knows a name, and may or may not know a
    -- role or a number. A NOT NULL here would be answered with placeholder text.
    position   text,
    phone      text,

    -- "Not currently working here", which is different from "this record should
    -- no longer appear anywhere" -- the same distinction 0014 drew for
    -- suppliers, and for the same reason: a leaver's past expenses are still
    -- company expenses and must stay attributable.
    is_active  boolean     NOT NULL DEFAULT true,
    deleted_at timestamptz,

    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),

    CONSTRAINT staff_full_name_check CHECK (length(btrim(full_name)) > 0)
);

-- The listing filters deleted_at IS NULL and orders by name, so a partial index
-- keeps retired rows out of the index entirely rather than merely out of the
-- results. Mirrors suppliers_active_name_idx (0014).
CREATE INDEX staff_active_name_idx
    ON staff (lower(full_name))
    WHERE deleted_at IS NULL;

SELECT attach_touch_trigger('staff');

COMMENT ON TABLE staff IS
    'People whose spending is on the company books. Deliberately separate from users, which answers "who may operate this system" -- the two sets overlap without either containing the other.';
COMMENT ON COLUMN staff.deleted_at IS
    'Soft delete. Expenses reference staff ON DELETE RESTRICT, so anyone who has ever spent company money is retired rather than removed and their history stays attributable. Distinct from is_active, which means "no longer working here".';

-- ---------------------------------------------------------------------------
-- Expenses
-- ---------------------------------------------------------------------------
--
-- A money ledger like customer_payments (0014) and supplier_payments (0017),
-- and it follows their rules: one row per event, nothing stored that can be
-- summed instead, and no running total on the staff row that could drift from
-- the rows it claims to summarise.
--
-- `staff_id` is NOT NULL. An expense nobody is responsible for is not a record
-- of anything -- it is a number with no story, and the first question anybody
-- asks of an expense report is who spent it. Making the column nullable to
-- allow "general company expense" would mean every report needs a special case
-- for the rows that answer nobody, so a general expense gets a staff member
-- with a name like "Компания" instead. That is a row somebody creates once.

CREATE TABLE expenses (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,

    -- RESTRICT: staff are soft deleted and appear on historical expenses.
    staff_id   bigint         NOT NULL REFERENCES staff (id) ON DELETE RESTRICT,

    -- What the money went on. NOT NULL because an expense with no description
    -- cannot be reviewed, only counted.
    title      text           NOT NULL,
    amount     numeric(18, 2) NOT NULL,

    -- The day the money was spent, which is not always the day the row was
    -- written -- receipts arrive late. Every filter and report uses spent_on.
    spent_on   date           NOT NULL DEFAULT current_date,
    note       text,

    created_by bigint         NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    created_at timestamptz    NOT NULL DEFAULT now(),
    updated_at timestamptz    NOT NULL DEFAULT now(),

    -- Zero is not an expense and a negative one is a refund, which is a
    -- different event needing its own record rather than a sign flip here.
    -- Same rule as customer_payments and supplier_payments.
    CONSTRAINT expenses_amount_check CHECK (amount > 0),
    CONSTRAINT expenses_title_check  CHECK (length(btrim(title)) > 0)
);

-- "What did this person spend, most recent first" -- the staff detail page and
-- the `staff_id` filter on the list.
CREATE INDEX expenses_staff_time_idx ON expenses (staff_id, spent_on DESC, id DESC);

-- The unfiltered list, and every date-range query on it.
CREATE INDEX expenses_spent_on_idx ON expenses (spent_on DESC, id DESC);

-- Free-text search over the description, matching how products, suppliers and
-- customers are searched (0003, 0014). pg_trgm is already installed.
CREATE INDEX expenses_title_trgm_idx ON expenses USING gin (title gin_trgm_ops);

SELECT attach_touch_trigger('expenses');

COMMENT ON TABLE expenses IS
    'Company expenses, each attributable to one member of staff. A money ledger in the same shape as customer_payments and supplier_payments: totals are derived by summing, never stored.';
COMMENT ON COLUMN expenses.spent_on IS
    'The day the money was spent, not the day the row was written. All filtering and reporting keys on this.';
