# Wholesale management schema

PostgreSQL schema for a multi-warehouse wholesaler: 27 tables, 3 views, applied
by `npm run db:migrate`.

- **Migrations** — `migrations/0001` … `0012`, applied in filename order, each in
  its own transaction, recorded in `schema_migrations` with a SHA-256 checksum.
  Editing an already-applied file is rejected; add a new file instead.
- **Example queries** — `docs/examples.sql`, including the shipment locking
  sequence.

## The one idea the schema is built around

`stock_movements` is the truth. Everything else about stock is derived from it.

- Every physical change to stock is an **append-only** row with a **signed**
  quantity. No UPDATE, no DELETE, no TRUNCATE — enforced by trigger and by
  `REVOKE`, not by convention.
- `stock_balances` is a **cache**, maintained by trigger inside the same
  transaction as the movement insert. It is fully reconstructible at any time
  (`rebuild_stock_balances()`), and its correctness is an executable assertion
  (`verify_stock_balances()` must return zero rows).
- A correction is never an edit. It is a new, compensating document.

## Tables

### Identity and master data

| Table | Purpose |
| --- | --- |
| `staff` | People whose spending is on the company books. Deliberately **not** `users` — that table answers "who may operate this system", and the two sets overlap without either containing the other. **Soft deleted**, because expenses reference staff `ON DELETE RESTRICT`. Added by `0018`. |
| `users` | Operators. Exactly one of two roles, plus the `is_root` permission that gates editing and deleting posted records (see below). Never deleted — deactivated via `is_active`, because every document's `created_by` points here forever. Carries `password_hash` (argon2id) and `last_login_at`. |
| `session` | Server-side login sessions (`express-session` / `connect-pg-simple`). Deleting a row revokes that login immediately — see §13. |
| `warehouses` | Physical stock locations. |
| `product_categories` | Self-referencing tree (`parent_id`). |
| `suppliers` | Who we buy from. **Soft deleted**. Carries `opening_trade_total` / `opening_paid` — what the previous books recorded, set by the Excel import (`0022`). |
| `customers` | Who we sell to. **Soft deleted** (`deleted_at`). Carries `opening_trade_total` / `opening_paid` — what the previous books recorded before this system existed, set by the Excel import (`0020`). |
| `products` | The catalogue: SKU, barcode, unit of measure, category, primary supplier, base price, reorder point. **Soft deleted**. |
| `product_suppliers` | Alternate sources for a product, with supplier SKU, last cost and lead time. |
| `product_warehouse_settings` | Optional per-warehouse override of `reorder_point`. A central depot and a city branch hold different depths of the same SKU. |

### Pricing

| Table | Purpose |
| --- | --- |
| `price_lists` | Named lists. At most one `is_default` (partial unique index) — the fallback for customers with no list assigned. |
| `price_list_items` | `(list, product, min_quantity, date range) -> unit_price`. Quantity breaks and validity windows. |

`customers.price_list_id` selects the list. Price resolution is
customer list tier → default list tier → `products.base_price`
(query 9 in `examples.sql`).

### The ledger

| Table | Purpose |
| --- | --- |
| `stock_movements` | Append-only ledger. Signed `quantity`, `movement_type`, polymorphic `(ref_type, ref_id)`, `occurred_at`, `created_by`. |
| `stock_balances` | Cached rollup on `(product_id, warehouse_id)`: `quantity`, `reserved_quantity`, and generated `available_quantity`. |
| `stock_reservations` | A promise against a sales order line. Raises `reserved_quantity`; writes nothing to the ledger. |

### Documents

Each has a header and lines, a unique human-readable `document_number`
(`GR-2026-000123`), a `status`, and `created_by`.

| Document | Movements it writes |
| --- | --- |
| `goods_receipts` | `receipt` (+) at the receiving warehouse. Rows with `imported_at` set came from a spreadsheet (`0022`) and wrote **no** movements: the goods arrived before this system existed. |
| `sales_orders` | none — an order reserves, it does not move. Rows with `imported_at` set came from a spreadsheet (`0021`), have no shipment, and moved no stock: the goods left before this system existed. |
| `shipments` | `shipment` (−) at the order's warehouse |
| `warehouse_transfers` | `transfer_out` (−) at source on dispatch, `transfer_in` (+) at destination on arrival |
| `returns` | `customer_return` (+) or `supplier_return` (−) |
| `write_offs` | `write_off` (−) |
| `inventory_adjustments` | `adjustment` (+ or −) |

### Money

Stock has an append-only ledger and a rollup; money has the ledger half only,
and deliberately so. Both balances below are **derived by summing rows**, never
stored on the party — a stored balance drifts the moment anything writes to it
outside the one path meant to, which is the exact failure the stock ledger is
shaped to avoid.

| Table | Purpose |
| --- | --- |
| `expenses` | Company expenses, each attributable to one member of `staff`. Added by `0018`. A staff member's total is derived by summing, never stored. |
| `customer_payments` | Money received from customers. `sales_order_id` set = taken at the till against that sale; NULL = against the running balance. Added by `0014`. |
| `supplier_payments` | Money paid to suppliers. `goods_receipt_id` set = paid when the goods arrived; NULL = against the running balance. Added by `0017`. The exact mirror of the row above. |

```
customer owes us  =  SUM(posted order totals)          - SUM(customer_payments.amount)
we owe supplier   =  SUM(posted, unvoided receipt lines) - SUM(supplier_payments.amount)
```

The symmetry is worth preserving: a reader who has understood one of these two
tables has understood the other, and the wholesale service computes both with
the same shape of query. Note the asymmetry that is *not* in the schema — the
customer balance is computed in the frontend, the supplier balance in SQL
(`supplierBalances`). That is a question of which screen needs which data, not
of how the two are modelled.

Neither table is append-only at the database level, unlike `stock_movements`.
A mis-keyed payment is corrected by editing or deleting the row, which the
application allows only to a user holding the root permission (§11).

### Views

| View | Purpose |
| --- | --- |
| `v_stock_availability` | On hand / reserved / available per product per warehouse, with the reorder point resolved and an `is_low_stock` flag. |
| `v_stock_in_transit` | Dispatched but not yet received. |
| `v_sales_order_totals` | Order value and quantities, derived from the lines rather than stored, so it cannot drift. |

---

## Modeling decisions worth explaining

### 1. Polymorphic reference vs "a foreign key on every relation"

Requirement 1 asks for `(ref_type, ref_id)`. Requirement 4 asks for a foreign key
on every relation. **These cannot both be satisfied literally** — PostgreSQL has
no foreign key that targets a different table per row. The spec was followed, and
the two guarantees a real FK would have given us are reconstructed in
`0011_movement_ref_integrity.sql`:

- **Insert side** — `stock_movements_validate_ref()` (BEFORE INSERT) resolves the
  referenced document and raises `foreign_key_violation` if it does not exist. It
  also checks the movement's warehouse **matches the document's** warehouse, and
  for transfers that `transfer_out` is at the source and `transfer_in` at the
  destination. That is more than an FK would have enforced.
- **Delete side** — `document_protect_posted()` on every document table refuses
  to delete a document that has movements. That is `ON DELETE RESTRICT`, applied
  polymorphically.

Two further CHECK constraints keep the pair coherent without any lookup:
`stock_movements_type_matches_ref` (a `receipt` may only point at a
`goods_receipt`) and `stock_movements_sign_matches_type` (a `receipt` must be
positive, a `shipment` negative).

**The alternative**, if you would rather have real declarative FKs: replace
`(ref_type, ref_id)` with six nullable typed columns (`goods_receipt_id`,
`shipment_id`, …) plus `CHECK (num_nonnulls(...) = 1)`. You gain real foreign
keys and lose the ability to add a document type without a schema change, and
every query that resolves "which document caused this" becomes a six-way
`COALESCE` over six left joins. Given a fixed, small set of document types, that
is a defensible trade — say the word and it is a mechanical change.

### 2. Why the rollup triggers use UPDATE-then-INSERT, not `ON CONFLICT`

This one is not stylistic, and it is the bug that testing caught:

> `INSERT ... ON CONFLICT DO UPDATE` evaluates CHECK constraints against the
> **proposed insert tuple**, before the conflict is detected.

The obvious implementation —

```sql
INSERT INTO stock_balances (product_id, warehouse_id, quantity) VALUES (..., NEW.quantity)
ON CONFLICT (product_id, warehouse_id) DO UPDATE SET quantity = b.quantity + EXCLUDED.quantity
```

— fails on **every outbound movement**. Shipping 50 against a balance of 80
proposes a row with `quantity = -50`, which trips
`stock_balances_quantity_non_negative` before Postgres ever looks at the
conflict, even though the update path would have produced a perfectly legal 30.
The same flaw rejected every reservation, since a reservation proposes
`(quantity 0, reserved N)`.

Both triggers therefore `UPDATE` first and only `INSERT` when no row was found,
with an `EXCEPTION WHEN unique_violation` retry to close the race on the
first-ever movement for a `(product, warehouse)` pair.

### 3. Reserved vs available

`available_quantity` is a **stored generated column** (`quantity -
reserved_quantity`), so it can be indexed for low-stock scans.

A reservation is deliberately **not** a stock movement: nothing has physically
moved, and putting promises in the ledger would make `SUM(quantity)` stop meaning
"what is on the shelf". Two CHECKs carry the invariant:

- `reserved_quantity >= 0`
- `reserved_quantity <= quantity` — you cannot promise more than you hold

The second one also makes concurrent reservation safe for free: two sales
managers reserving the last pallet at the same instant cannot both win, because
the second transaction's trigger update fails the constraint. It also means
**backorders are not representable** — reserving stock you do not yet hold is
rejected. If you want backorders, that CHECK is the line to change.

**Ordering trap when shipping.** Reservations must be consumed *before* the
movements are written. Shipping 100 units that are 100 reserved would otherwise
momentarily leave `quantity = 0` with `reserved_quantity = 100` and abort on
`reserved_quantity <= quantity`. `examples.sql` section 3 does this in the right
order and says why. A partial shipment shrinks its reservation and leaves it
active, so the unshipped remainder of the order stays held.

### 4. ON DELETE behaviour, and why each one

The rule: **`CASCADE` only from a document header to its own lines. `RESTRICT`
everywhere else.**

| Relation | Action | Reason |
| --- | --- | --- |
| any document → its lines | `CASCADE` | Lines have no meaning without the header. Discarding a *draft* receipt should take its lines with it. Once movements exist, the header cannot be deleted at all, so this never destroys posted history. |
| `stock_movements` → `products`, `warehouses`, `users` | `RESTRICT` | The ledger is the audit trail. Nothing that has ever moved stock may be deleted out from under it. |
| `stock_balances` → `products`, `warehouses` | `RESTRICT` | Same. |
| any document → `users` (`created_by`, `posted_by`, `approved_by`) | `RESTRICT` | Accountability is permanent. Users are deactivated, never deleted. |
| any document → `customers`, `suppliers`, `warehouses`, `products` | `RESTRICT` | Master data referenced by history must stay resolvable. For soft-deleted tables this is the second line of defence: a hard `DELETE` fails loudly instead of silently orphaning documents. |
| `shipments` → `sales_orders` | `RESTRICT` | An order with deliveries against it is not disposable. |
| `stock_reservations` → `sales_order_lines` | `CASCADE` | A reservation is a sub-record of the line, not an accounting record. Deleting a draft order line correctly releases its hold. |
| `price_list_items` → `price_lists` | `CASCADE` | Reference data; the lines are the list. |
| `price_list_items` → `products` | `RESTRICT` | Products are soft deleted; a hard delete is always a mistake. |
| `customers` → `price_lists` | `RESTRICT` | Deleting a list customers point at would silently reprice them at `base_price`. Reassign first. |
| `product_categories` → itself | `RESTRICT` | Deleting a parent must not cascade away a whole product tree. Re-parent first. |

Note what is **absent**: no `SET NULL` anywhere. A `SET NULL` would quietly
convert "this belonged to supplier X" into "this belonged to nobody", which is
exactly the kind of silent history loss this schema exists to prevent.

### 5. Composite foreign keys instead of validation triggers

A shipment stores `warehouse_id` denormalised from its order so that movement
inserts need no join. Keeping that honest is a declarative constraint, not a
trigger:

```sql
-- on sales_orders:  UNIQUE (id, warehouse_id)
-- on shipments:     FOREIGN KEY (sales_order_id, warehouse_id)
--                       REFERENCES sales_orders (id, warehouse_id)
```

A shipment naming a different warehouse than its order is now unrepresentable.
The same trick guarantees a `shipment_line` is for the product its order line
names, and that a `stock_reservation` agrees with its order on line, product and
warehouse — three composite FKs, zero triggers.

### 6. Soft delete, and unique constraints across deleted rows

`products` and `customers` carry `deleted_at`. Their unique constraints
(`sku`, `barcode`, `customers.code`) apply **across soft-deleted rows too** — a
retired SKU is never recycled, because reissuing it would make every historical
document ambiguous.

If you would rather reuse codes after deletion, replace the constraints with
partial unique indexes `WHERE deleted_at IS NULL`. `barcode` is nullable and a
UNIQUE constraint permits many NULLs, so unbarcoded products are fine.

Filtering `WHERE deleted_at IS NULL` is the application's job on read paths;
the partial indexes on `products` and `customers` are built for exactly that
predicate. Nothing prevents adding a *soft-deleted* product to a new document —
enforcing that needs a trigger, and it was left out deliberately as policy rather
than integrity.

### 7. Money and quantity types

| Kind | Type | Why |
| --- | --- | --- |
| Quantities | `numeric(18, 4)` | Rice is sold by the kilo, cable by the metre. Never integer. Four decimals covers grams and centimetres. |
| Unit prices / costs | `numeric(18, 4)` | Per-unit rates need more scale than totals, or per-gram pricing rounds away. |
| Money totals | `numeric(18, 2)` | 18 digits is deliberate headroom for UZS, where a routine invoice runs to nine figures. |
| Percentages | `numeric(5, 2)` | `0.00`–`100.00`, CHECK-constrained. |

No `float`, no `double precision`, no `money` anywhere. Line totals are
**generated stored columns** (`round(quantity * unit_price * (1 - discount/100), 2)`)
so a line's value cannot disagree with its own inputs.

Single currency is assumed. `price_lists.currency` exists but nothing converts;
multi-currency would need a rate column on every document and a decision about
when rates are snapshotted.

### 8. Two-phase transfers, and transfer shortfalls

Dispatch writes `transfer_out` at the source and sets `in_transit`; arrival
writes `transfer_in` at the destination. Between the two the goods are on a
truck: they belong to **no** warehouse and appear in `v_stock_in_transit`, not in
`stock_balances`. That is honest — a balance row claims the goods are on that
shelf.

If 20 are dispatched and 18 arrive, `transfer_in` posts **18**. The 2 lost units
are simply gone from the ledger, attributable to the transfer document
(`quantity` vs `received_quantity`). **Do not also raise a write-off** for the
difference — the shortfall left the source warehouse and never reached the
destination, so writing it off again would subtract it twice.

The alternative is a virtual "in transit" warehouse, which gives the loss a
formal write-off document with a reason code at the cost of a pseudo-location in
every stock report. `write_off_reason` includes `transit_loss` if you later
prefer that model.

### 9. Document lifecycle and immutability

Lines always store **positive** quantities. The sign lives in the ledger and
nowhere else.

`draft → posted` is always allowed, because at that instant no movements exist
yet — so a posting transaction may update the header and insert the movements in
either order. Once movements exist, `document_protect_posted()` freezes the
document: it cannot be deleted, its warehouse cannot be re-pointed, and it cannot
leave a terminal status (`posted` / `received`). Un-posting is not a thing;
reverse with a compensating document.

Transfers are the exception that proves the rule — their status must keep moving
(`in_transit → received`) *after* their first movements exist, so only the two
warehouse endpoints are frozen.

### 10. Document numbers

`next_document_number('SO', 'sales_order_number_seq')` produces `SO-2026-000123`
as a column DEFAULT. The counter does **not** reset in January: a gap-free
per-year counter would have to serialise every insert. If accounting requires
strict per-year numbering, generate the number at posting time from a dedicated
counter table and accept the contention.

### 11. Roles

Exactly two, as a `user_role` enum column on `users`. **There is deliberately no
permissions or ACL table** — no `roles`, no `permissions`, no `role_permissions`
join. Adding a third role means altering the enum, which is the intended friction.

| Role | Scope |
| --- | --- |
| `root_admin` | Full access, including user management and deletions. |
| `accountant` | Day-to-day operations: receipts, shipments, orders, reports. |

`role` defaults to `accountant`, so `root_admin` is only ever granted
deliberately.

**One permission sits beside the role: `users.is_root`** (migration `0016`). It
gates every edit and delete of a record that already exists — a posted sale, a
delivery, a warehouse, a client — and is separate from the role because the two
answer different questions. `role` is "what job does this person do"; `is_root`
is "may they change what has already been recorded". Splitting them lets an
administrator maintain users and the catalogue without being able to rewrite the
books, and gives the client one boolean to render against.

It is a *narrowing* of `root_admin`, never a route around it:
`CHECK (is_root = false OR role = 'root_admin')`. A new `root_admin` gets it by
default; demoting one clears it. This is still not an ACL table — it is one
boolean column, and adding a second permission should be resisted on the same
grounds as adding a third role.

**"Including deletions" is a permission, not an override of integrity.** A
`root_admin` still cannot hard-delete a product or customer that appears in
history, cannot delete a posted document, and cannot touch `stock_movements` —
those are `ON DELETE RESTRICT`, the delete guards in `0011`, and the append-only
triggers in `0005`. They apply to every role equally, because they protect the
correctness of the ledger rather than anybody's authority over it. What
`root_admin` gets is the right to *soft* delete (set `deleted_at`), to delete
draft documents, and to manage users.

The same is true of the counter's "delete this sale" and "delete this delivery",
which `is_root` unlocks: neither removes anything. Both post a compensating
`inventory_adjustment` — the document `0010` exists for exactly this — and then
mark the original so the counter stops listing it (`sales_orders.status =
'cancelled'`, `goods_receipt_lines.voided_at`). The ledger only ever grows.

There is no index on `role`: with two values on a small table the planner would
never choose one.

### 12. What the application still owns

The database enforces integrity; it does not enforce policy. Deliberately left to
the application: which role may perform which action (`users.role` is stored, not
enforced — the database does not know that an `accountant` may not create users),
credit-limit blocking (`customers.credit_limit` is stored, not checked), and
preventing soft-deleted products from being added to new documents.

One consequence worth guarding in the application: nothing in the schema
guarantees that at least one active `root_admin` exists. Demoting or deactivating
the last one would lock the system out of user management. A `CHECK` cannot
express this (it spans rows); if you want it enforced in the database it needs a
statement-level trigger on `users`.

This is now guarded in `src/services/userService.ts`, though by a narrower rule
than "count the admins": a `root_admin` may not change **their own** role,
revoke **their own** `is_root`, or deactivate **themselves**. Since nobody else can remove the last one either
(only a `root_admin` may edit users, and there is only one left), at least one
active administrator always survives — without a count, and therefore without
the race a count would have between checking and updating.

---

### 13. Authentication tables

Added by `0013_auth.sql`. See the README for the design and its rationale; only
the storage is described here.

| Column / table | Purpose |
| --- | --- |
| `users.password_hash` | argon2id hash. **Nullable**, and `NULL` means "no password, can never log in" — not "any password works". Rows predating auth have it. |
| `users.last_login_at` | Last successful login; `NULL` if never used. |
| `session` | `express-session` records via `connect-pg-simple`: `sid`, `sess json`, `expire`. |

Sessions live in Postgres rather than in a signed token specifically so they can
be **deleted**. Deactivating a user, changing their role, or an administrator
resetting their password all drop that user's rows immediately, which a JWT
cannot express — a token stays valid until it expires whatever the database
says.

Two indexes on `session`, both load-bearing:

- `idx_session_expire` — used by the store's own reaper to prune expired rows.
- `idx_session_user_id` on `(sess ->> 'userId')` — used by "log this user out
  everywhere". Without it that `DELETE` is a sequential scan over every live
  session. The expression must match the query in `src/session.ts` exactly or
  the planner ignores it.

The `session` table is declared in the migration rather than left to
`connect-pg-simple`'s `createTableIfMissing`, so it is tracked by
`schema_migrations` like every other table instead of appearing out of band on
first boot.

Note that `users.email` has a **case-sensitive** `UNIQUE` constraint. Every
write path lowercases before storing, and login looks up with `lower(email)`, so
the two agree; but the database would still accept `Ali@x.com` alongside
`ali@x.com` if a row were inserted directly. A `UNIQUE` index on `lower(email)`
would close that, and is worth adding if the data is known to be clean.

---

## Concurrency: how a shipment must lock

Full worked transaction in `docs/examples.sql`, section 3. The short version:

```sql
BEGIN;

-- Lock every balance row this shipment touches, in ONE statement,
-- ORDER BY product_id, before reading availability.
SELECT b.product_id, b.quantity, b.available_quantity
  FROM stock_balances b
 WHERE b.warehouse_id = (SELECT warehouse_id FROM shipments WHERE id = $1)
   AND b.product_id IN (SELECT product_id FROM shipment_lines WHERE shipment_id = $1)
 ORDER BY b.product_id
   FOR UPDATE OF b;
```

**Why a single ordered statement.** Two multi-line shipments with overlapping
products would deadlock if each locked in its own order. Ascending `product_id`
for everyone means one simply waits.

**Why lock at all, given the CHECK constraint.** The database is *already* safe
without it: the rollup trigger updates the same balance row from both
transactions, so the second blocks on the row lock, then re-evaluates
`stock_balances_quantity_non_negative` against the committed value and aborts.
Locking explicitly buys three things — the failure arrives as a domain error
("insufficient stock for RICE-25: 30 available, 50 requested") instead of an
opaque constraint violation, it arrives *before* the transaction did any other
work, and the availability decision and the write happen under one lock so no
read can be stale.

Verified against two live sessions:

```
 Session A                            Session B
 -----------------------------------  -----------------------------------
 BEGIN;
 SELECT ... FOR UPDATE;   -- reads 80
                                      BEGIN;
                                      SELECT ... FOR UPDATE;  -- BLOCKS
 INSERT movement -50;
 COMMIT;                              -- unblocks, reads 30 (not 80)
                                      -- pre-flight check: 50 > 30 -> abort
                                      ROLLBACK;

 final balance: 30       (not -20)
```

Forcing the insert past the pre-flight check still fails, on
`stock_balances_quantity_non_negative`. Overselling is impossible at two
independent layers.

The same discipline applies to **transfer dispatch** (stock leaves a warehouse)
and **reservation** (`examples.sql` sections 8 and 2). Receipts need no locking —
adding to a balance cannot make it negative.

---

## Operating the rollup

**Verify** — both must return zero rows. Wire into the test suite and a nightly
job:

```sql
SELECT * FROM verify_stock_balances();      -- cache vs SUM(movements)
SELECT * FROM verify_stock_reservations();  -- cache vs active reservations
```

**Repair** — the ledger always wins:

```sql
SELECT rebuild_stock_balances();  -- takes an EXCLUSIVE lock
```

**Locking down the rollup.** Both rollup triggers are `SECURITY DEFINER`, so the
application role can be denied write access to `stock_balances` entirely — after
which the *only* way to change a balance is to insert a movement:

```sql
REVOKE INSERT, UPDATE, DELETE ON stock_balances FROM app_role;
REVOKE UPDATE, DELETE, TRUNCATE ON stock_movements FROM app_role;
```

Run the application as a **non-owner** role, or the triggers and REVOKEs are
bypassed — a table's owner is not subject to its own privilege checks.

---

## Indexes, and the query each one serves

| Index | Query it exists for |
| --- | --- |
| `stock_balances_warehouse_idx` (INCLUDE quantity, reserved, available) | Current stock for one warehouse — index-only scan. |
| `stock_balances_warehouse_available_idx` | Low-stock and out-of-stock scans, cheapest first. |
| `stock_balances_product_available_idx` | "Where is this SKU held, and how much is free?" |
| `stock_movements_product_time_idx` | Movement history for one product. |
| `stock_movements_product_warehouse_time_idx` | Same scoped to a warehouse; also the balance recompute. |
| `stock_movements_warehouse_time_idx` | Warehouse day book. |
| `stock_movements_ref_idx` | Document → its movements; drives the delete guards. |
| `sales_orders_customer_date_idx` | Orders by customer and date range. |
| `sales_orders_open_idx` (partial) | The picking queue — small, hot, read constantly. |
| `stock_reservations_stock_idx` (partial) | Active reservations for a product/warehouse. |
| `products_name_trgm_idx`, `customers_name_trgm_idx` | Type-ahead search from the sales desk (`pg_trgm`). |
| `price_list_items_lookup_idx` | Price resolution: list → product → highest tier. |
| `warehouse_transfers_in_transit_idx` (partial) | "What is on the road right now". |

Partial indexes are used wherever the hot query has a fixed predicate (open
orders, active reservations, non-deleted products) — they stay small and cached.

The low-stock query compares `stock_balances.available_quantity` against a
reorder point that lives in another table, which no single index can cover. The
covering index above makes the balance side an index-only scan and the join to
`products` a cheap lookup; `v_stock_availability` wraps the whole thing.

---

## Deliberately not in this schema

Confirmed as out of scope, listed so nobody assumes they were forgotten:

- **Lot / batch / expiry tracking.** Balances are keyed on `(product, warehouse)`
  only. Adding lots means re-keying `stock_balances` and giving every outbound
  movement a lot-selection strategy (FEFO/FIFO) — a large change, best made
  before go-live if it is coming at all.
- **Purchase orders.** A goods receipt is the first inbound document.
- **Cost of goods sold / valuation.** `unit_cost` is carried on movements and
  receipt lines so a FIFO or moving-average layer has its raw input, but nothing
  computes COGS.
- **Invoicing, payments, accounts receivable.** `credit_limit` and
  `payment_terms_days` are stored on customers and used by nothing.
- **Multi-currency**, **multi-tenant**, **multi-role users**, and **unit-of-measure
  conversion** (buy in cases, sell in pieces).
