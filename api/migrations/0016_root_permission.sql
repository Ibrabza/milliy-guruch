-- 0016_root_permission.sql
-- The "root" permission, and the marker that lets a posted receipt line be
-- withdrawn from the counter's history without touching the ledger.
--
-- ---------------------------------------------------------------------------
-- Why a column and not just the role
-- ---------------------------------------------------------------------------
--
-- `users.role` answers "what job does this person do": a root_admin maintains
-- the catalogue and the user list, an accountant works the counter. It is not a
-- good answer to the separate question "may this person rewrite what has
-- already been recorded" -- editing a posted sale, deleting a delivery,
-- retiring a client that documents point at.
--
-- Those are the operations this column gates. Splitting them off means the
-- permission can be taken away from an administrator who should still be able
-- to add users and products, and it gives the client one boolean to render
-- against instead of matching on a role name it would have to keep in sync.
--
-- The CHECK keeps the two from contradicting each other: the destructive
-- permission is a *narrowing* of root_admin, never a way around it. An
-- accountant with is_root would be able to delete a sale but not create a
-- product, which is nobody's intent.

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_root boolean NOT NULL DEFAULT false;

-- Existing administrators keep the powers they already had. Written as an
-- UPDATE rather than as the column default so that *new* rows must say what
-- they mean -- see createUser in src/services/userService.ts, which derives it
-- from the role at creation and lets it be set explicitly.
UPDATE users SET is_root = true WHERE role = 'root_admin' AND is_root = false;

ALTER TABLE users
    ADD CONSTRAINT users_is_root_requires_root_admin
    CHECK (is_root = false OR role = 'root_admin');

COMMENT ON COLUMN users.is_root IS
    'The "root" permission: may edit and delete records that have already been posted (sales, deliveries, payments, clients, warehouses, catalogue). Implies role = root_admin, enforced by users_is_root_requires_root_admin.';

-- ---------------------------------------------------------------------------
-- Withdrawing a delivery from the counter's history
-- ---------------------------------------------------------------------------
--
-- The counter calls one posted goods_receipt_line an "income". Deleting one
-- cannot delete anything: the receipt has stock movements against it, so
-- migration 0011's delete guard refuses, and it is right to -- the goods really
-- did arrive and the ledger really did record it.
--
-- So the correction is the sanctioned one: an inventory_adjustment carrying the
-- reversing movement (see reverseIncomeStock in src/services/wholesaleService.ts),
-- plus this marker saying the line no longer describes anything current. The
-- document stays, the ledger stays, and the counter's list stops showing a
-- delivery that was entered by mistake.
--
-- On the line rather than on the header because an "income" *is* a line: a
-- receipt with three lines can have one of them withdrawn.

ALTER TABLE goods_receipt_lines ADD COLUMN IF NOT EXISTS voided_at timestamptz;
ALTER TABLE goods_receipt_lines
    ADD COLUMN IF NOT EXISTS voided_by bigint REFERENCES users (id) ON DELETE RESTRICT;

-- Either both are set or neither is: a void with no author is unattributable,
-- and an author with no timestamp is not a void.
ALTER TABLE goods_receipt_lines
    ADD CONSTRAINT goods_receipt_lines_voided_check
    CHECK ((voided_at IS NULL) = (voided_by IS NULL));

COMMENT ON COLUMN goods_receipt_lines.voided_at IS
    'Set when a root user withdraws this delivery line. The line and its movements stay; the counter stops listing it. The reversing movement lives on an inventory_adjustment.';
