import type { PoolClient } from 'pg';

import { config } from '../src/config/env.ts';
import { pool } from '../src/db/pool.ts';
import { truncateAllTables } from './resetTables.ts';

/**
 * Test fixtures for the stock service.
 *
 * These helpers query stock_movements / stock_balances / stock_reservations
 * directly, which application code may never do. That is deliberate: the tests'
 * job is to verify that the ledger and the rollup agree, and checking that
 * through the same module that wrote them would only prove the module is
 * self-consistent. An independent reader is the whole point.
 */

if (!config.isTest) {
  throw new Error(
    `Refusing to run tests with NODE_ENV=${config.nodeEnv}. ` +
      'The suite truncates every table; run it via `npm test`, which sets NODE_ENV=test.',
  );
}

/**
 * Clear every table before each case.
 *
 * The trigger dance this needs -- stock_movements is append-only and refuses
 * both TRUNCATE and DELETE -- lives in ./resetTables.ts, shared with the auth
 * suite so the two cannot drift apart.
 */
export const resetStockTables = truncateAllTables;

export async function closeStockPool(): Promise<void> {
  await pool.end();
}

/**
 * Run `fn` in a transaction on its own dedicated connection.
 *
 * The concurrency tests need two of these alive at once, genuinely holding row
 * locks against each other -- which is impossible on a single shared client.
 */
export async function withTx<T>(fn: (tx: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

export interface Fixtures {
  userId: string;
  categoryId: string;
  supplierId: string;
  customerId: string;
  warehouseA: string;
  warehouseB: string;
  productA: string;
  productB: string;
}

async function insertOne(sql: string, params: unknown[] = []): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(sql, params);
  const row = rows[0];
  if (row === undefined) {
    throw new Error(`Fixture insert returned no row: ${sql}`);
  }
  return row.id;
}

/** The baseline world every stock test starts from. */
export async function seedFixtures(): Promise<Fixtures> {
  const userId = await insertOne(
    `INSERT INTO users (email, full_name, role) VALUES ('stock@example.com', 'Stock Tester', 'accountant') RETURNING id`,
  );
  const categoryId = await insertOne(
    `INSERT INTO product_categories (name) VALUES ('Test Category') RETURNING id`,
  );
  const supplierId = await insertOne(
    `INSERT INTO suppliers (code, name) VALUES ('SUP1', 'Test Supplier') RETURNING id`,
  );
  const customerId = await insertOne(
    `INSERT INTO customers (code, name) VALUES ('CUS1', 'Test Customer') RETURNING id`,
  );
  const warehouseA = await insertOne(
    `INSERT INTO warehouses (code, name) VALUES ('WH-A', 'Warehouse A') RETURNING id`,
  );
  const warehouseB = await insertOne(
    `INSERT INTO warehouses (code, name) VALUES ('WH-B', 'Warehouse B') RETURNING id`,
  );
  const productA = await insertOne(
    `INSERT INTO products (sku, name, category_id, unit_of_measure) VALUES ('SKU-A', 'Product A', $1, 'kg') RETURNING id`,
    [categoryId],
  );
  const productB = await insertOne(
    `INSERT INTO products (sku, name, category_id, unit_of_measure) VALUES ('SKU-B', 'Product B', $1, 'kg') RETURNING id`,
    [categoryId],
  );

  return {
    userId,
    categoryId,
    supplierId,
    customerId,
    warehouseA,
    warehouseB,
    productA,
    productB,
  };
}

// --- documents the movements must reference -------------------------------

export function createGoodsReceipt(f: Fixtures, warehouseId = f.warehouseA): Promise<string> {
  return insertOne(
    `INSERT INTO goods_receipts (supplier_id, warehouse_id, created_by) VALUES ($1, $2, $3) RETURNING id`,
    [f.supplierId, warehouseId, f.userId],
  );
}

export async function createSalesOrder(
  f: Fixtures,
  lines: { productId: string; quantity: string }[],
  warehouseId = f.warehouseA,
): Promise<{ orderId: string; lineIds: string[] }> {
  const orderId = await insertOne(
    `INSERT INTO sales_orders (customer_id, warehouse_id, created_by) VALUES ($1, $2, $3) RETURNING id`,
    [f.customerId, warehouseId, f.userId],
  );

  const lineIds: string[] = [];
  let lineNumber = 1;

  for (const line of lines) {
    lineIds.push(
      await insertOne(
        `INSERT INTO sales_order_lines (sales_order_id, line_number, product_id, quantity, unit_price)
         VALUES ($1, $2, $3, $4, 10) RETURNING id`,
        [orderId, lineNumber, line.productId, line.quantity],
      ),
    );
    lineNumber += 1;
  }

  return { orderId, lineIds };
}

export function createShipment(
  f: Fixtures,
  orderId: string,
  warehouseId = f.warehouseA,
): Promise<string> {
  return insertOne(
    `INSERT INTO shipments (sales_order_id, warehouse_id, created_by) VALUES ($1, $2, $3) RETURNING id`,
    [orderId, warehouseId, f.userId],
  );
}

export function createTransfer(
  f: Fixtures,
  from = f.warehouseA,
  to = f.warehouseB,
): Promise<string> {
  return insertOne(
    `INSERT INTO warehouse_transfers (source_warehouse_id, destination_warehouse_id, created_by)
     VALUES ($1, $2, $3) RETURNING id`,
    [from, to, f.userId],
  );
}

export function createWriteOff(
  f: Fixtures,
  reason = 'damage',
  warehouseId = f.warehouseA,
): Promise<string> {
  return insertOne(
    `INSERT INTO write_offs (warehouse_id, reason, created_by) VALUES ($1, $2::write_off_reason, $3) RETURNING id`,
    [warehouseId, reason, f.userId],
  );
}

export function createReturn(
  f: Fixtures,
  direction: 'customer_return' | 'supplier_return',
  warehouseId = f.warehouseA,
): Promise<string> {
  return insertOne(
    `INSERT INTO returns (direction, warehouse_id, customer_id, supplier_id, created_by)
     VALUES ($1::return_direction, $2, $3, $4, $5) RETURNING id`,
    [
      direction,
      warehouseId,
      direction === 'customer_return' ? f.customerId : null,
      direction === 'supplier_return' ? f.supplierId : null,
      f.userId,
    ],
  );
}

// --- independent readers ---------------------------------------------------
//
// These bypass the stock service on purpose. Asserting the ledger through the
// module that wrote it proves only internal consistency.

export async function readBalance(
  productId: string,
  warehouseId: string,
): Promise<{ quantity: string; reserved: string; available: string } | null> {
  const { rows } = await pool.query<{
    quantity: string;
    reserved_quantity: string;
    available_quantity: string;
  }>(
    'SELECT quantity, reserved_quantity, available_quantity FROM stock_balances WHERE product_id = $1 AND warehouse_id = $2',
    [productId, warehouseId],
  );

  const row = rows[0];
  return row === undefined
    ? null
    : {
        quantity: row.quantity,
        reserved: row.reserved_quantity,
        available: row.available_quantity,
      };
}

/** SUM(stock_movements.quantity) for a key -- the value the rollup must equal. */
export async function readLedgerSum(
  productId: string,
  warehouseId: string,
): Promise<string> {
  const { rows } = await pool.query<{ total: string }>(
    `SELECT COALESCE(SUM(quantity), 0)::numeric(18,4)::text AS total
       FROM stock_movements WHERE product_id = $1 AND warehouse_id = $2`,
    [productId, warehouseId],
  );
  return rows[0]?.total ?? '0';
}

/** Total physical stock of a product across every warehouse. */
export async function readTotalAcrossWarehouses(productId: string): Promise<string> {
  const { rows } = await pool.query<{ total: string }>(
    `SELECT COALESCE(SUM(quantity), 0)::numeric(18,4)::text AS total
       FROM stock_balances WHERE product_id = $1`,
    [productId],
  );
  return rows[0]?.total ?? '0';
}

export async function countMovements(productId?: string): Promise<number> {
  const { rows } =
    productId === undefined
      ? await pool.query<{ count: string }>('SELECT count(*)::text AS count FROM stock_movements')
      : await pool.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM stock_movements WHERE product_id = $1',
          [productId],
        );

  return Number(rows[0]?.count ?? '0');
}

export async function readReservations(
  orderId: string,
): Promise<{ id: string; productId: string; quantity: string; status: string }[]> {
  const { rows } = await pool.query<{
    id: string;
    product_id: string;
    quantity: string;
    status: string;
  }>(
    'SELECT id, product_id, quantity, status FROM stock_reservations WHERE sales_order_id = $1 ORDER BY id',
    [orderId],
  );

  return rows.map((row) => ({
    id: row.id,
    productId: row.product_id,
    quantity: row.quantity,
    status: row.status,
  }));
}

/**
 * The schema ships its own consistency checker (migration 0012). Running it
 * after a test is a much stronger assertion than comparing one balance by hand:
 * it re-derives every rollup row from the ledger and reports any that disagree.
 */
export async function verifyAllBalances(): Promise<
  { productId: string; warehouseId: string; cached: string; ledger: string; difference: string }[]
> {
  // Returns one row per disagreement, so an empty result is the pass condition.
  const { rows } = await pool.query<{
    product_id: string;
    warehouse_id: string;
    cached_quantity: string;
    ledger_quantity: string;
    difference: string;
  }>('SELECT * FROM verify_stock_balances()');

  return rows.map((row) => ({
    productId: row.product_id,
    warehouseId: row.warehouse_id,
    cached: row.cached_quantity,
    ledger: row.ledger_quantity,
    difference: row.difference,
  }));
}
