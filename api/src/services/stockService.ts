import { Decimal } from 'decimal.js';
import type { PoolClient } from 'pg';

import {
  DuplicateProductError,
  InsufficientStockError,
  InvalidDocumentReferenceError,
  InvalidQuantityError,
  UnknownProductError,
  UnknownWarehouseError,
} from './stockErrors.ts';

/**
 * =============================================================================
 * The stock service -- the only file in this codebase that may reference
 * stock_movements, stock_balances or stock_reservations.
 * =============================================================================
 *
 * Nothing else touches those tables. Grep for their names: every hit outside
 * this file and the integration tests is a bug.
 *
 * ## What this service actually writes
 *
 * Only `stock_movements` and `stock_reservations`. It never writes
 * `stock_balances` -- and that is not an omission.
 *
 * Migration 0005 installs `stock_balances_apply_movement()`, an AFTER INSERT
 * trigger that folds each ledger row into the rollup, and 0007 installs
 * `stock_reservations_apply()` doing the same for reserved_quantity. Both are
 * SECURITY DEFINER precisely so the application role can have write access to
 * stock_balances revoked outright, making "insert a movement" the only path by
 * which a balance can change.
 *
 * So the invariant "movements and balances move together, or neither does" is
 * enforced one level below this code: the trigger runs inside the same
 * statement, so there is no window, no ordering to get right, and no way for a
 * future contributor to write one without the other. If this service also
 * updated stock_balances it would double-count every movement.
 *
 * What this service does do is *assert* the trigger fired -- see
 * assertRollupApplied(). If somebody disables it, every write in here fails
 * loudly instead of silently corrupting the rollup.
 *
 * ## Quantities
 *
 * numeric(18,4) end to end. node-postgres returns numeric as an exact decimal
 * *string* rather than a float, and every quantity in this file stays a string
 * from the driver to the database and back.
 *
 * All arithmetic happens in SQL. Decimal.js appears only to validate input and
 * to compare a request against availability -- never to compute a value that is
 * then stored. There is no parseFloat anywhere in this file, and no quantity
 * ever becomes a JS number.
 *
 * ## Transactions
 *
 * Every function takes a client the caller has already opened a transaction on.
 * This service never issues BEGIN, COMMIT or ROLLBACK: posting a document
 * usually means writing the document, its lines and its movements as one unit,
 * and a service that managed its own transaction could not participate in that.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Ids are strings because every id column in this schema is bigint, and
 * node-postgres returns bigint as text to avoid precision loss above 2^53.
 * Numbers are accepted for convenience at the boundary and normalised.
 */
export type Id = string | number;

/**
 * A quantity on the way in. Strings are preferred and are the only form that
 * cannot have already lost precision before this service sees it: by the time
 * `0.1 + 0.2` arrives as a number it is 0.30000000000000004 and no amount of
 * care in here can recover the 0.3 that was meant.
 */
export type QuantityInput = string | number | Decimal;

export interface StockItem {
  productId: Id;
  quantity: QuantityInput;
  /** Optional link to the document line this movement came from (ref_line_id). */
  lineId?: Id;
  /** Optional valuation input, carried per movement for a future costing layer. */
  unitCost?: QuantityInput;
}

export type RefType =
  | 'goods_receipt'
  | 'shipment'
  | 'transfer'
  | 'return'
  | 'write_off'
  | 'adjustment';

export interface DocumentRef {
  type: RefType;
  id: Id;
}

/** One ledger row, as reported back to the caller. */
export interface MovementRow {
  id: string;
  productId: string;
  warehouseId: string;
  movementType: MovementType;
  /** Signed, exact decimal string. Negative for outbound. */
  quantity: string;
}

type MovementType =
  | 'receipt'
  | 'shipment'
  | 'customer_return'
  | 'supplier_return'
  | 'write_off'
  | 'transfer_out'
  | 'transfer_in'
  | 'adjustment';

export interface StockLevel {
  productId: string;
  warehouseId: string;
  /** Physical stock held. */
  quantity: string;
  /** Promised to confirmed sales orders. */
  reserved: string;
  /** quantity - reserved. What a new shipment may actually spend. */
  available: string;
}

/** A normalised, validated item. Quantities are exact decimal strings. */
interface NormalItem {
  productId: string;
  quantity: string;
  lineId: string | null;
  unitCost: string | null;
}

/** A (product, warehouse) pair whose balance row this operation will touch. */
interface BalanceKey {
  productId: string;
  warehouseId: string;
}

// ---------------------------------------------------------------------------
// Normalisation and validation
// ---------------------------------------------------------------------------

/** numeric(18,4): four decimal places, eighteen significant digits. */
const QUANTITY_SCALE = 4;
const QUANTITY_PRECISION = 18;

function toId(raw: Id): string {
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    throw new TypeError(`Invalid id: ${text}`);
  }
  return text;
}

/**
 * Validate a quantity and return it as an exact decimal string.
 *
 * Rejects rather than rounds when the input has more than four decimal places.
 * Postgres would quietly quantize 0.00001 to 0.0000, and the resulting zero
 * would then trip stock_movements' CHECK (quantity <> 0) -- surfacing as a
 * constraint violation about a zero quantity for a caller who never wrote one.
 * Better to say what is actually wrong.
 */
function toQuantity(raw: QuantityInput, productId?: string): string {
  let value: Decimal;

  try {
    value = new Decimal(raw as Decimal.Value);
  } catch {
    throw new InvalidQuantityError(String(raw), productId);
  }

  if (!value.isFinite() || value.lte(0)) {
    throw new InvalidQuantityError(value.isFinite() ? value.toFixed() : String(raw), productId);
  }

  if (value.decimalPlaces() > QUANTITY_SCALE) {
    throw new InvalidQuantityError(
      `${value.toFixed()} (more than ${QUANTITY_SCALE} decimal places)`,
      productId,
    );
  }

  if (value.precision(true) > QUANTITY_PRECISION) {
    throw new InvalidQuantityError(
      `${value.toFixed()} (exceeds ${QUANTITY_PRECISION} digits)`,
      productId,
    );
  }

  return value.toFixed();
}

function toCost(raw: QuantityInput | undefined, productId: string): string | null {
  if (raw === undefined) return null;

  const value = new Decimal(raw as Decimal.Value);
  // unit_cost may be zero (a free sample, a promotional receipt); only negative
  // is meaningless, and the column's CHECK agrees.
  if (!value.isFinite() || value.isNegative()) {
    throw new InvalidQuantityError(String(raw), productId);
  }
  return value.toFixed();
}

/**
 * Validate an items array into normalised form.
 *
 * Duplicate productIds are rejected, never summed. Two lines for the same SKU
 * is nearly always a caller bug -- a bad join, a double-submitted form -- and
 * quietly adding them converts a loud failure into a wrong number in the ledger
 * that nobody notices for a month. If a caller genuinely means "twelve of these
 * from two order lines", it can sum them itself and say so.
 */
function normaliseItems(items: readonly StockItem[]): NormalItem[] {
  if (!Array.isArray(items) || items.length === 0) {
    throw new InvalidQuantityError('(empty items array)');
  }

  const seen = new Set<string>();

  return items.map((item) => {
    const productId = toId(item.productId);

    if (seen.has(productId)) {
      throw new DuplicateProductError(productId);
    }
    seen.add(productId);

    return {
      productId,
      quantity: toQuantity(item.quantity, productId),
      lineId: item.lineId === undefined ? null : toId(item.lineId),
      unitCost: toCost(item.unitCost, productId),
    };
  });
}

// ---------------------------------------------------------------------------
// Existence checks
// ---------------------------------------------------------------------------

async function assertProductsExist(tx: PoolClient, productIds: string[]): Promise<void> {
  const { rows } = await tx.query<{ id: string; deleted_at: Date | null }>(
    'SELECT id, deleted_at FROM products WHERE id = ANY($1::bigint[])',
    [productIds],
  );

  const byId = new Map(rows.map((row) => [row.id, row]));

  for (const productId of productIds) {
    const product = byId.get(productId);
    if (product === undefined) {
      throw new UnknownProductError(productId);
    }
    // docs/schema.md §12 assigns this to the application: the database stores
    // deleted_at but does not stop a soft-deleted product appearing on a new
    // document.
    if (product.deleted_at !== null) {
      throw new UnknownProductError(productId, 'deleted');
    }
  }
}

async function assertWarehousesExist(tx: PoolClient, warehouseIds: string[]): Promise<void> {
  const { rows } = await tx.query<{ id: string }>(
    'SELECT id FROM warehouses WHERE id = ANY($1::bigint[])',
    [warehouseIds],
  );

  const found = new Set(rows.map((row) => row.id));

  for (const warehouseId of warehouseIds) {
    if (!found.has(warehouseId)) {
      throw new UnknownWarehouseError(warehouseId);
    }
  }
}

// ---------------------------------------------------------------------------
// Locking
// ---------------------------------------------------------------------------

/**
 * Take row locks on the balances this operation will touch, in a deterministic
 * order, and return what they currently hold.
 *
 * Two things matter here.
 *
 * **Order.** Rows are locked sorted by (product_id, warehouse_id). Two
 * transactions whose item sets overlap therefore queue behind each other in the
 * same sequence instead of each holding what the other wants next: the classic
 * [A,B] against [B,A] deadlock cannot form. The ORDER BY is not cosmetic and
 * must not be removed -- Postgres locks rows at the top of the plan, after the
 * sort, so this genuinely controls acquisition order.
 *
 * **Timing.** This runs *before* availability is read, so the numbers it
 * returns cannot go stale between the check and the write. Reading first and
 * locking afterwards is the bug this whole design exists to prevent: two
 * transactions both see one unit available, both decide it is theirs, and the
 * only thing standing between that and negative stock is a CHECK constraint
 * reporting a violation neither caller can explain.
 *
 * Pairs with no balance row yet cannot be locked -- there is nothing to lock.
 * That is safe: a missing row means zero stock, so any outbound operation
 * against it fails the availability check regardless, and concurrent inbound
 * creation is resolved by the unique_violation branch inside the rollup
 * trigger.
 */
async function lockBalances(tx: PoolClient, keys: BalanceKey[]): Promise<Map<string, StockLevel>> {
  const productIds = keys.map((key) => key.productId);
  const warehouseIds = keys.map((key) => key.warehouseId);

  const { rows } = await tx.query<{
    product_id: string;
    warehouse_id: string;
    quantity: string;
    reserved_quantity: string;
    available_quantity: string;
  }>(
    `SELECT b.product_id, b.warehouse_id, b.quantity, b.reserved_quantity, b.available_quantity
       FROM stock_balances b
       JOIN unnest($1::bigint[], $2::bigint[]) AS k(product_id, warehouse_id)
         ON b.product_id = k.product_id AND b.warehouse_id = k.warehouse_id
      ORDER BY b.product_id, b.warehouse_id
        FOR UPDATE OF b`,
    [productIds, warehouseIds],
  );

  return new Map(
    rows.map((row) => [
      balanceKey(row.product_id, row.warehouse_id),
      {
        productId: row.product_id,
        warehouseId: row.warehouse_id,
        quantity: row.quantity,
        reserved: row.reserved_quantity,
        available: row.available_quantity,
      },
    ]),
  );
}

function balanceKey(productId: string, warehouseId: string): string {
  return `${productId}:${warehouseId}`;
}

/**
 * Sorted, de-duplicated lock set.
 *
 * Comparison is numeric via BigInt, not lexicographic. Ids arrive as bigint
 * *text*, and the default string sort puts "10" before "9" -- which would give
 * two transactions holding items {9, 10} different acquisition orders depending
 * on the order the caller happened to list them in. That is precisely the
 * deadlock this function exists to prevent, reintroduced by a subtle sort bug.
 *
 * Exported for tests: this is the ordering guarantee stated in the module
 * header, and it is worth asserting directly rather than only inferring it from
 * the absence of deadlocks under a workload whose interleaving no test can
 * actually control.
 */
export function sortedKeys(keys: BalanceKey[]): BalanceKey[] {
  const unique = new Map(keys.map((key) => [balanceKey(key.productId, key.warehouseId), key]));

  return [...unique.values()].sort((a, b) => {
    if (a.productId !== b.productId) {
      return BigInt(a.productId) < BigInt(b.productId) ? -1 : 1;
    }
    if (a.warehouseId === b.warehouseId) return 0;
    return BigInt(a.warehouseId) < BigInt(b.warehouseId) ? -1 : 1;
  });
}

// ---------------------------------------------------------------------------
// Writing the ledger
// ---------------------------------------------------------------------------

interface MovementDraft {
  productId: string;
  warehouseId: string;
  movementType: MovementType;
  /** Signed. Negative for outbound. */
  quantity: string;
  refType: RefType;
  refId: string;
  refLineId: string | null;
  unitCost: string | null;
  userId: string;
}

/**
 * Insert ledger rows. This is the only INSERT into stock_movements in the
 * codebase, and the rollup trigger updates stock_balances as part of it.
 */
async function insertMovements(tx: PoolClient, drafts: MovementDraft[]): Promise<MovementRow[]> {
  const { rows } = await tx.query<{
    id: string;
    product_id: string;
    warehouse_id: string;
    movement_type: MovementType;
    quantity: string;
  }>(
    `INSERT INTO stock_movements
       (product_id, warehouse_id, movement_type, quantity, unit_cost,
        ref_type, ref_id, ref_line_id, created_by)
     SELECT * FROM unnest(
       $1::bigint[], $2::bigint[], $3::movement_type[], $4::numeric[], $5::numeric[],
       $6::movement_ref_type[], $7::bigint[], $8::bigint[], $9::bigint[]
     )
     RETURNING id, product_id, warehouse_id, movement_type, quantity`,
    [
      drafts.map((d) => d.productId),
      drafts.map((d) => d.warehouseId),
      drafts.map((d) => d.movementType),
      drafts.map((d) => d.quantity),
      drafts.map((d) => d.unitCost),
      drafts.map((d) => d.refType),
      drafts.map((d) => d.refId),
      drafts.map((d) => d.refLineId),
      drafts.map((d) => d.userId),
    ],
  );

  return rows.map((row) => ({
    id: row.id,
    productId: row.product_id,
    warehouseId: row.warehouse_id,
    movementType: row.movement_type,
    quantity: row.quantity,
  }));
}

/**
 * Confirm the rollup trigger actually ran for every pair we just wrote to.
 *
 * This is the guard behind invariant 1. The trigger makes "movements and
 * balances move together" true; this makes it *checked*. If somebody disables
 * the trigger, restores a database without it, or the test suite forgets to
 * re-enable it after a truncate, every write in this service starts failing
 * immediately and loudly -- instead of quietly writing ledger rows that the
 * balances no longer reflect, which is the one failure mode this schema is
 * built to prevent and the hardest to notice after the fact.
 */
async function assertRollupApplied(
  tx: PoolClient,
  movements: MovementRow[],
): Promise<void> {
  const movementIds = movements.map((movement) => movement.id);

  const { rows } = await tx.query<{ product_id: string; warehouse_id: string }>(
    `SELECT b.product_id, b.warehouse_id
       FROM stock_balances b
      WHERE b.last_movement_id = ANY($1::bigint[])`,
    [movementIds],
  );

  const applied = new Set(rows.map((row) => balanceKey(row.product_id, row.warehouse_id)));
  const expected = new Set(
    movements.map((movement) => balanceKey(movement.productId, movement.warehouseId)),
  );

  for (const key of expected) {
    if (!applied.has(key)) {
      throw new Error(
        `stock_balances was not updated for ${key} despite inserting a movement. ` +
          'The stock_movements_apply_to_balance trigger (migration 0005) is missing or disabled; ' +
          'the ledger and the rollup have diverged and this transaction must be rolled back.',
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Document reference validation
// ---------------------------------------------------------------------------

/**
 * Confirm the referenced document exists and agrees with this operation.
 *
 * stock_movements_validate_ref (migration 0011) enforces this too, and would
 * abort the transaction on its own. It is repeated here so callers get a typed
 * error naming the document rather than a PL/pgSQL exception, and because for
 * transfers and returns this service needs to *read* the document anyway --
 * a transfer's endpoints and a return's direction decide which movements to
 * write.
 */
async function loadDocumentWarehouse(
  tx: PoolClient,
  ref: DocumentRef,
): Promise<{ warehouseId: string }> {
  const table = {
    goods_receipt: 'goods_receipts',
    shipment: 'shipments',
    return: 'returns',
    write_off: 'write_offs',
    adjustment: 'inventory_adjustments',
    transfer: 'warehouse_transfers',
  }[ref.type];

  if (table === undefined) {
    throw new InvalidDocumentReferenceError(ref.type, String(ref.id), 'unknown reference type');
  }

  const refId = toId(ref.id);

  // Table name is from the closed map above, never from caller input.
  const { rows } = await tx.query<{ warehouse_id: string }>(
    `SELECT warehouse_id FROM ${table} WHERE id = $1`,
    [refId],
  );

  const row = rows[0];
  if (row === undefined) {
    throw new InvalidDocumentReferenceError(ref.type, refId, 'document does not exist');
  }

  return { warehouseId: row.warehouse_id };
}

async function assertRefMatchesWarehouse(
  tx: PoolClient,
  ref: DocumentRef,
  warehouseId: string,
): Promise<void> {
  const document = await loadDocumentWarehouse(tx, ref);

  if (document.warehouseId !== warehouseId) {
    throw new InvalidDocumentReferenceError(
      ref.type,
      toId(ref.id),
      `belongs to warehouse ${document.warehouseId}, not ${warehouseId}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Shared inbound / outbound paths
// ---------------------------------------------------------------------------

interface InboundOptions {
  items: readonly StockItem[];
  warehouseId: Id;
  userId: Id;
  ref: DocumentRef;
  movementType: Extract<MovementType, 'receipt' | 'customer_return' | 'transfer_in' | 'adjustment'>;
  /** Skip the ref-vs-warehouse check when the caller has already done it. */
  refAlreadyChecked?: boolean;
}

/**
 * Inbound stock. No availability check is possible or needed -- goods arriving
 * cannot be short.
 *
 * Balances are still locked first. Not for validation, but for ordering: an
 * inbound leg takes the same row lock the rollup trigger would take anyway, and
 * taking it here, sorted, is what keeps a transfer into warehouse B from
 * deadlocking against a concurrent transfer out of it.
 */
async function recordInbound(tx: PoolClient, options: InboundOptions): Promise<MovementRow[]> {
  const items = normaliseItems(options.items);
  const warehouseId = toId(options.warehouseId);
  const userId = toId(options.userId);

  await assertProductsExist(tx, items.map((item) => item.productId));
  await assertWarehousesExist(tx, [warehouseId]);

  if (options.refAlreadyChecked !== true) {
    await assertRefMatchesWarehouse(tx, options.ref, warehouseId);
  }

  await lockBalances(tx, sortedKeys(items.map((item) => ({ productId: item.productId, warehouseId }))));

  const movements = await insertMovements(
    tx,
    items.map((item) => ({
      productId: item.productId,
      warehouseId,
      movementType: options.movementType,
      quantity: item.quantity, // positive
      refType: options.ref.type,
      refId: toId(options.ref.id),
      refLineId: item.lineId,
      unitCost: item.unitCost,
      userId,
    })),
  );

  await assertRollupApplied(tx, movements);
  return movements;
}

interface OutboundOptions {
  items: readonly StockItem[];
  warehouseId: Id;
  userId: Id;
  ref: DocumentRef;
  movementType: Extract<
    MovementType,
    'shipment' | 'supplier_return' | 'write_off' | 'transfer_out' | 'adjustment'
  >;
  /**
   * When shipping against a confirmed sales order, the reservation this
   * shipment is entitled to spend is consumed before availability is measured.
   */
  consumeReservationsForOrderId?: string;
  refAlreadyChecked?: boolean;
  /** Extra pairs to lock alongside -- a transfer's destination warehouse. */
  additionalLockKeys?: BalanceKey[];
}

/**
 * Outbound stock, the path that actually has to be careful.
 *
 * Sequence, and every step is load-bearing:
 *
 *   1. validate input, products and warehouse;
 *   2. lock the affected balance rows in (product_id, warehouse_id) order;
 *   3. consume any reservation this shipment is entitled to, which lowers
 *      reserved_quantity and so *raises* availability;
 *   4. re-read availability under the lock;
 *   5. reject anything that does not fit, before writing anything at all;
 *   6. insert the movements.
 *
 * Step 3 before step 4 is what makes an order that reserved its own stock able
 * to ship it. Doing it the other way round -- measure availability, then
 * consume -- means an order that reserved the last unit finds availability of
 * zero and refuses to ship the very stock it is holding.
 *
 * The check in step 5 is against *available*, not raw quantity: physical stock
 * that is promised to a confirmed order is not free for a different one. The
 * database's CHECK (quantity >= 0) would catch a genuine oversell, but only
 * after the fact and only as a constraint violation; it does not know about
 * reservations at all.
 */
async function recordOutbound(tx: PoolClient, options: OutboundOptions): Promise<MovementRow[]> {
  const items = normaliseItems(options.items);
  const warehouseId = toId(options.warehouseId);
  const userId = toId(options.userId);

  await assertProductsExist(tx, items.map((item) => item.productId));
  await assertWarehousesExist(tx, [warehouseId]);

  if (options.refAlreadyChecked !== true) {
    await assertRefMatchesWarehouse(tx, options.ref, warehouseId);
  }

  const ownKeys = items.map((item) => ({ productId: item.productId, warehouseId }));
  await lockBalances(tx, sortedKeys([...ownKeys, ...(options.additionalLockKeys ?? [])]));

  if (options.consumeReservationsForOrderId !== undefined) {
    await consumeReservations(tx, options.consumeReservationsForOrderId, items, warehouseId);
  }

  // Re-read after consuming: the reservation trigger has just moved
  // reserved_quantity, and the availability that matters is the one that exists
  // now. Still under the same locks taken above.
  const levels = await lockBalances(tx, sortedKeys(ownKeys));

  for (const item of items) {
    const level = levels.get(balanceKey(item.productId, warehouseId));
    // No balance row means this product has never been in this warehouse.
    const available = level?.available ?? '0';

    if (new Decimal(available).lessThan(item.quantity)) {
      throw new InsufficientStockError({
        productId: item.productId,
        warehouseId,
        requested: item.quantity,
        available,
      });
    }
  }

  const movements = await insertMovements(
    tx,
    items.map((item) => ({
      productId: item.productId,
      warehouseId,
      movementType: options.movementType,
      // Negated in SQL text rather than in JS: '-' + '1.5' is string work, not
      // float arithmetic, and Postgres parses the result as numeric.
      quantity: `-${item.quantity}`,
      refType: options.ref.type,
      refId: toId(options.ref.id),
      refLineId: item.lineId,
      unitCost: item.unitCost,
      userId,
    })),
  );

  await assertRollupApplied(tx, movements);
  return movements;
}

/**
 * Spend the reservations a shipment is entitled to.
 *
 * Partial shipments reduce the reservation rather than discarding it: an order
 * that reserved 10 and shipped 4 must keep holding 6, or the remainder becomes
 * available to other orders and the customer's own backorder can be sold out
 * from under them.
 *
 * All arithmetic is done by Postgres. The CASE is needed because
 * stock_reservations has CHECK (quantity > 0), so a fully consumed reservation
 * keeps its original quantity and changes status instead of counting down to
 * zero.
 */
async function consumeReservations(
  tx: PoolClient,
  orderId: string,
  items: NormalItem[],
  warehouseId: string,
): Promise<void> {
  for (const item of items) {
    await tx.query(
      `UPDATE stock_reservations
          SET quantity    = CASE WHEN quantity > $3::numeric THEN quantity - $3::numeric
                                 ELSE quantity END,
              status      = CASE WHEN quantity > $3::numeric THEN 'active'::reservation_status
                                 ELSE 'consumed'::reservation_status END,
              released_at = CASE WHEN quantity > $3::numeric THEN NULL ELSE now() END
        WHERE sales_order_id = $1
          AND product_id     = $2
          AND warehouse_id   = $4
          AND status         = 'active'`,
      [orderId, item.productId, item.quantity, warehouseId],
    );
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface InboundArgs {
  items: readonly StockItem[];
  warehouseId: Id;
  userId: Id;
  ref: DocumentRef;
}

/**
 * Goods arriving from a supplier. `ref` must name an existing goods_receipt
 * whose warehouse matches.
 */
export function recordReceipt(tx: PoolClient, args: InboundArgs): Promise<MovementRow[]> {
  return recordInbound(tx, { ...args, movementType: 'receipt' });
}

export interface ShipmentArgs extends InboundArgs {
  /**
   * The confirmed sales order this shipment fulfils. When given, the order's
   * reservations are consumed as part of the same transaction, so the order can
   * ship stock it is itself holding. Omit for a shipment against free stock.
   */
  orderId?: Id;
}

/**
 * Goods leaving for a customer. Validated against *available* stock, so it
 * cannot spend another order's reservation.
 */
export function recordShipment(tx: PoolClient, args: ShipmentArgs): Promise<MovementRow[]> {
  return recordOutbound(tx, {
    items: args.items,
    warehouseId: args.warehouseId,
    userId: args.userId,
    ref: args.ref,
    movementType: 'shipment',
    ...(args.orderId !== undefined && { consumeReservationsForOrderId: toId(args.orderId) }),
  });
}

export interface TransferArgs {
  items: readonly StockItem[];
  fromWarehouseId: Id;
  toWarehouseId: Id;
  userId: Id;
  ref: DocumentRef;
}

/**
 * Move stock between warehouses: one transfer_out at the source and one
 * transfer_in at the destination, in a single transaction, so total stock
 * across all warehouses is unchanged at every commit boundary.
 *
 * Note what this deliberately does not model. The schema treats a transfer as
 * two-phase (draft -> in_transit -> received), where goods that have left the
 * source but not arrived belong to neither warehouse for what may be days.
 * Writing both legs at once collapses that to an instantaneous move. It matches
 * the signature asked for and is correct for same-site moves; a real in-transit
 * workflow needs the two legs split into separate calls at dispatch and
 * receipt, which is an additive change to this function, not a rewrite.
 *
 * Both warehouses' balance rows are locked together, in (product, warehouse)
 * order, before anything is written. Locking only the source would leave a
 * transfer A->B able to deadlock against a concurrent B->A, because the inbound
 * leg's rollup trigger takes the destination lock regardless.
 */
export async function recordTransfer(
  tx: PoolClient,
  args: TransferArgs,
): Promise<{ out: MovementRow[]; in: MovementRow[] }> {
  const fromWarehouseId = toId(args.fromWarehouseId);
  const toWarehouseId = toId(args.toWarehouseId);

  if (fromWarehouseId === toWarehouseId) {
    throw new InvalidDocumentReferenceError(
      args.ref.type,
      toId(args.ref.id),
      'source and destination warehouse are the same',
    );
  }

  await assertWarehousesExist(tx, [fromWarehouseId, toWarehouseId]);

  // A transfer's two legs point at the same document but different warehouses,
  // so the generic ref check does not fit: 0011 resolves the transfer's
  // warehouse by direction. Verified explicitly here instead.
  const { rows } = await tx.query<{ source_warehouse_id: string; destination_warehouse_id: string }>(
    'SELECT source_warehouse_id, destination_warehouse_id FROM warehouse_transfers WHERE id = $1',
    [toId(args.ref.id)],
  );

  const transfer = rows[0];
  if (args.ref.type !== 'transfer' || transfer === undefined) {
    throw new InvalidDocumentReferenceError(
      args.ref.type,
      toId(args.ref.id),
      'transfer document does not exist',
    );
  }
  if (
    transfer.source_warehouse_id !== fromWarehouseId ||
    transfer.destination_warehouse_id !== toWarehouseId
  ) {
    throw new InvalidDocumentReferenceError(
      args.ref.type,
      toId(args.ref.id),
      `moves ${transfer.source_warehouse_id} -> ${transfer.destination_warehouse_id}, ` +
        `not ${fromWarehouseId} -> ${toWarehouseId}`,
    );
  }

  const normalised = normaliseItems(args.items);
  const destinationKeys = normalised.map((item) => ({
    productId: item.productId,
    warehouseId: toWarehouseId,
  }));

  const outbound = await recordOutbound(tx, {
    items: args.items,
    warehouseId: fromWarehouseId,
    userId: args.userId,
    ref: args.ref,
    movementType: 'transfer_out',
    refAlreadyChecked: true,
    // Take the destination locks now, in the same sorted pass as the source
    // ones, rather than letting the inbound leg acquire them later out of order.
    additionalLockKeys: destinationKeys,
  });

  const inbound = await recordInbound(tx, {
    items: args.items,
    warehouseId: toWarehouseId,
    userId: args.userId,
    ref: args.ref,
    movementType: 'transfer_in',
    refAlreadyChecked: true,
  });

  return { out: outbound, in: inbound };
}

export interface WriteoffArgs extends InboundArgs {
  /**
   * Optional cross-check. The authoritative value lives on write_offs.reason,
   * which already exists by the time this is called; passing it here asserts
   * the caller and the document agree.
   */
  reason?: string;
}

/**
 * Stock destroyed, lost or written down. Validated against available stock like
 * any other outbound movement -- you cannot write off goods promised to an
 * order without releasing them first.
 */
export async function recordWriteoff(
  tx: PoolClient,
  args: WriteoffArgs,
): Promise<MovementRow[]> {
  const refId = toId(args.ref.id);

  if (args.reason !== undefined) {
    const { rows } = await tx.query<{ reason: string }>(
      'SELECT reason FROM write_offs WHERE id = $1',
      [refId],
    );
    const document = rows[0];

    if (document === undefined) {
      throw new InvalidDocumentReferenceError('write_off', refId, 'document does not exist');
    }
    if (document.reason !== args.reason) {
      throw new InvalidDocumentReferenceError(
        'write_off',
        refId,
        `document reason is "${document.reason}", not "${args.reason}"`,
      );
    }
  }

  return recordOutbound(tx, {
    items: args.items,
    warehouseId: args.warehouseId,
    userId: args.userId,
    ref: args.ref,
    movementType: 'write_off',
  });
}

export interface AdjustmentArgs extends InboundArgs {
  /**
   * Which way the correction goes. Not derived from the sign of the quantities:
   * every quantity in this service is a positive magnitude and the direction
   * lives in the movement type, so a caller that could pass a negative here
   * would have two ways to say the same thing and one of them would eventually
   * disagree with the document.
   */
  direction: 'increase' | 'decrease';
}

/**
 * A stock count correction: the only movement that may go either way, and the
 * sanctioned way to fix a bad posting in a ledger that cannot be edited.
 *
 * This is what every "delete this sale" and "change the quantity on that
 * delivery" in the wholesale service is built on. The original document and its
 * movements stay exactly as they were -- what changes is that a second,
 * opposing movement now exists, pointing at an inventory_adjustment that says
 * who made the correction and why.
 *
 * A decrease is validated against available stock like any other outbound
 * movement, so withdrawing a delivery whose goods have already been sold fails
 * rather than driving the balance negative.
 */
export function recordAdjustment(tx: PoolClient, args: AdjustmentArgs): Promise<MovementRow[]> {
  const shared = {
    items: args.items,
    warehouseId: args.warehouseId,
    userId: args.userId,
    ref: args.ref,
    movementType: 'adjustment' as const,
  };

  return args.direction === 'increase'
    ? recordInbound(tx, shared)
    : recordOutbound(tx, shared);
}

/**
 * A return, in whichever direction the document says.
 *
 * The direction is read from returns.direction rather than taken as an
 * argument. It decides the sign -- a customer return adds stock back, a
 * supplier return removes it -- and the document is the authority on which one
 * this is. Accepting it as a parameter would allow a caller to contradict the
 * document, and 0011's ref check would not catch it because both directions
 * point at the same table.
 */
export async function recordReturn(tx: PoolClient, args: InboundArgs): Promise<MovementRow[]> {
  const refId = toId(args.ref.id);

  const { rows } = await tx.query<{ direction: 'customer_return' | 'supplier_return' }>(
    'SELECT direction FROM returns WHERE id = $1',
    [refId],
  );

  const document = rows[0];
  if (args.ref.type !== 'return' || document === undefined) {
    throw new InvalidDocumentReferenceError('return', refId, 'document does not exist');
  }

  if (document.direction === 'customer_return') {
    return recordInbound(tx, { ...args, movementType: 'customer_return' });
  }

  // Goods going back to a supplier leave the warehouse, so this is an outbound
  // movement and must pass the availability check like any other.
  return recordOutbound(tx, {
    items: args.items,
    warehouseId: args.warehouseId,
    userId: args.userId,
    ref: args.ref,
    movementType: 'supplier_return',
  });
}

export interface ReserveArgs {
  items: readonly StockItem[];
  warehouseId: Id;
  orderId: Id;
  userId: Id;
}

export interface ReservationRow {
  id: string;
  productId: string;
  quantity: string;
  salesOrderLineId: string;
}

/**
 * Promise stock to a confirmed sales order.
 *
 * A reservation is not a stock movement -- nothing has physically moved, so
 * nothing belongs in the ledger. It raises reserved_quantity, which lowers
 * available_quantity for everybody else while leaving the physical balance
 * untouched.
 *
 * The sales_order_line_id is resolved from the order rather than passed in:
 * stock_reservations carries composite foreign keys forcing the line to belong
 * to the named order *and* to be a line for that product, so the caller could
 * not supply a wrong one anyway -- it would just fail further down with a
 * constraint name instead of a sentence.
 */
export async function reserve(tx: PoolClient, args: ReserveArgs): Promise<ReservationRow[]> {
  const items = normaliseItems(args.items);
  const warehouseId = toId(args.warehouseId);
  const orderId = toId(args.orderId);
  const userId = toId(args.userId);

  await assertProductsExist(tx, items.map((item) => item.productId));
  await assertWarehousesExist(tx, [warehouseId]);

  const { rows: orderRows } = await tx.query<{ warehouse_id: string }>(
    'SELECT warehouse_id FROM sales_orders WHERE id = $1',
    [orderId],
  );

  const order = orderRows[0];
  if (order === undefined) {
    throw new InvalidDocumentReferenceError('sales_order', orderId, 'order does not exist');
  }
  if (order.warehouse_id !== warehouseId) {
    throw new InvalidDocumentReferenceError(
      'sales_order',
      orderId,
      `order ships from warehouse ${order.warehouse_id}, not ${warehouseId}`,
    );
  }

  const { rows: lineRows } = await tx.query<{ id: string; product_id: string }>(
    'SELECT id, product_id FROM sales_order_lines WHERE sales_order_id = $1 AND product_id = ANY($2::bigint[])',
    [orderId, items.map((item) => item.productId)],
  );

  const lineByProduct = new Map(lineRows.map((row) => [row.product_id, row.id]));

  // Reservations consume availability, so they take the same ordered locks an
  // outbound movement would. Without this, a reservation racing a shipment for
  // the last unit could both succeed and leave reserved_quantity above
  // quantity, which the CHECK would then reject with no explanation of who lost.
  const levels = await lockBalances(
    tx,
    sortedKeys(items.map((item) => ({ productId: item.productId, warehouseId }))),
  );

  const created: ReservationRow[] = [];

  for (const item of items) {
    const lineId = lineByProduct.get(item.productId);
    if (lineId === undefined) {
      throw new InvalidDocumentReferenceError(
        'sales_order',
        orderId,
        `has no line for product ${item.productId}`,
      );
    }

    const available = levels.get(balanceKey(item.productId, warehouseId))?.available ?? '0';

    if (new Decimal(available).lessThan(item.quantity)) {
      throw new InsufficientStockError({
        productId: item.productId,
        warehouseId,
        requested: item.quantity,
        available,
      });
    }

    const { rows } = await tx.query<{ id: string; product_id: string; quantity: string }>(
      `INSERT INTO stock_reservations
         (sales_order_id, sales_order_line_id, product_id, warehouse_id, quantity, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, product_id, quantity`,
      [orderId, lineId, item.productId, warehouseId, item.quantity, userId],
    );

    const row = rows[0];
    if (row === undefined) {
      throw new Error('INSERT ... RETURNING produced no reservation row');
    }

    created.push({
      id: row.id,
      productId: row.product_id,
      quantity: row.quantity,
      salesOrderLineId: lineId,
    });
  }

  return created;
}

/**
 * Give back everything an order is still holding.
 *
 * Only active reservations are touched, so this is idempotent: calling it twice
 * releases nothing the second time, and it will not resurrect a reservation a
 * shipment already consumed. The rollup trigger lowers reserved_quantity, which
 * raises availability for everyone else in the same transaction.
 *
 * @returns how many reservations were released.
 */
export async function releaseReservation(
  tx: PoolClient,
  args: { orderId: Id },
): Promise<number> {
  const { rowCount } = await tx.query(
    `UPDATE stock_reservations
        SET status      = 'released',
            released_at = now()
      WHERE sales_order_id = $1
        AND status = 'active'`,
    [toId(args.orderId)],
  );

  return rowCount ?? 0;
}

/**
 * How much of a product a new order could actually spend in a warehouse.
 *
 * Availability, not physical stock: quantity minus what is already promised.
 * Returns "0" when the product has never been held here -- a missing balance
 * row and a balance of zero mean the same thing to a caller.
 *
 * This is a plain read with no lock. Anything that acts on the answer must
 * re-check under a lock, which recordShipment and reserve both do; a value read
 * here is already stale by the time the caller sees it.
 */
export async function getAvailable(
  tx: PoolClient,
  args: { productId: Id; warehouseId: Id },
): Promise<string> {
  const productId = toId(args.productId);
  const warehouseId = toId(args.warehouseId);

  await assertProductsExist(tx, [productId]);
  await assertWarehousesExist(tx, [warehouseId]);

  const { rows } = await tx.query<{ available_quantity: string }>(
    'SELECT available_quantity FROM stock_balances WHERE product_id = $1 AND warehouse_id = $2',
    [productId, warehouseId],
  );

  return rows[0]?.available_quantity ?? '0';
}

/**
 * Full stock level for one (product, warehouse). Same caveats as getAvailable.
 */
export async function getStockLevel(
  tx: PoolClient,
  args: { productId: Id; warehouseId: Id },
): Promise<StockLevel> {
  const productId = toId(args.productId);
  const warehouseId = toId(args.warehouseId);

  await assertProductsExist(tx, [productId]);
  await assertWarehousesExist(tx, [warehouseId]);

  const { rows } = await tx.query<{
    quantity: string;
    reserved_quantity: string;
    available_quantity: string;
  }>(
    `SELECT quantity, reserved_quantity, available_quantity
       FROM stock_balances WHERE product_id = $1 AND warehouse_id = $2`,
    [productId, warehouseId],
  );

  const row = rows[0];

  return {
    productId,
    warehouseId,
    quantity: row?.quantity ?? '0',
    reserved: row?.reserved_quantity ?? '0',
    available: row?.available_quantity ?? '0',
  };
}

/**
 * A balance row with the warehouse identified, for display rather than for
 * arithmetic.
 */
export interface ProductWarehouseBalance extends StockLevel {
  warehouseCode: string;
  warehouseName: string;
}

/**
 * Anything that can run a query: a Pool or a PoolClient.
 *
 * The write paths above all demand a PoolClient because they must join the
 * caller's transaction. This read has no such requirement -- it is a snapshot
 * for a listing -- so insisting on a client would force every caller to check
 * one out of the pool and remember to release it, for no benefit.
 */
export type Queryable = Pick<PoolClient, 'query'>;

/**
 * Every warehouse balance for a set of products, in one query.
 *
 * ## Why this exists
 *
 * `GET /api/products?include=balances` needs stock for a whole page of
 * products. The honest way to get that with getStockLevel() would be a call per
 * (product, warehouse) pair -- fifty products across four warehouses is two
 * hundred round trips to render one page. This is the same read expressed once.
 *
 * ## Why it lives here
 *
 * stock_balances is this file's table, and the rule at the top of this module
 * is absolute: nothing else in the codebase may name it. The products service
 * calls this and groups the result; it does not know that stock_balances
 * exists, which is what keeps that rule true as the API grows.
 *
 * Products with no balance row anywhere simply do not appear in the result. The
 * caller is expected to treat a missing product as "no stock held", which is
 * what a missing row already means everywhere else in this service.
 *
 * Ordered by warehouse code so a product's balances come back in a stable,
 * human-sensible order rather than in whatever order the index scan produced.
 */
export async function getBalancesForProducts(
  db: Queryable,
  productIds: readonly Id[],
): Promise<ProductWarehouseBalance[]> {
  if (productIds.length === 0) {
    return [];
  }

  const ids = productIds.map(toId);

  // = ANY($1::bigint[]) rather than a generated IN (...) list: one bind
  // parameter regardless of page size, so the statement text is identical for
  // every page and Postgres can reuse the plan.
  const { rows } = await db.query<{
    product_id: string;
    warehouse_id: string;
    warehouse_code: string;
    warehouse_name: string;
    quantity: string;
    reserved_quantity: string;
    available_quantity: string;
  }>(
    `SELECT b.product_id,
            b.warehouse_id,
            w.code AS warehouse_code,
            w.name AS warehouse_name,
            b.quantity,
            b.reserved_quantity,
            b.available_quantity
       FROM stock_balances b
       JOIN warehouses w ON w.id = b.warehouse_id
      WHERE b.product_id = ANY($1::bigint[])
      ORDER BY b.product_id, w.code`,
    [ids],
  );

  return rows.map((row) => ({
    productId: row.product_id,
    warehouseId: row.warehouse_id,
    warehouseCode: row.warehouse_code,
    warehouseName: row.warehouse_name,
    quantity: row.quantity,
    reserved: row.reserved_quantity,
    available: row.available_quantity,
  }));
}
