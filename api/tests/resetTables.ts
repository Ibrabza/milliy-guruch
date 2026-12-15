import { config } from '../src/config/env.ts';
import { migrate } from '../src/db/migrate.ts';
import { pool } from '../src/db/pool.ts';

/**
 * The single authority on clearing the test database.
 *
 * Both test suites go through this. They used to have their own resets -- the
 * auth suite deleting users and the stock suite truncating the ledger -- and
 * that divergence was itself the bug: node's test runner executes files in one
 * process each but sequentially against one database, so stock_movements rows
 * left by one file collided with `DELETE FROM users` in the next
 * (stock_movements_created_by_fkey). One reset, applied to everything, cannot
 * drift like that.
 */

if (!config.isTest) {
  throw new Error(
    `Refusing to run tests with NODE_ENV=${config.nodeEnv}. ` +
      'This module truncates every table; run via `npm test`, which sets NODE_ENV=test.',
  );
}

/**
 * Every table, children before parents.
 *
 * TRUNCATE handles ordering itself when given all the tables at once, but the
 * order is kept meaningful for the reader, and a table missing from this list
 * will make the truncate fail loudly rather than silently leaving rows behind.
 */
const TABLES = [
  // References users, so it goes before them. Append-only like the ledger, and
  // disarmed for the truncate the same way -- see APPEND_ONLY below.
  'audit_log',
  'expenses',
  'staff',
  'supplier_payments',
  'customer_payments',
  'stock_reservations',
  'stock_movements',
  'stock_balances',
  'shipment_lines',
  'shipments',
  'goods_receipt_lines',
  'goods_receipts',
  'warehouse_transfer_lines',
  'warehouse_transfers',
  'return_lines',
  'returns',
  'write_off_lines',
  'write_offs',
  'inventory_adjustment_lines',
  'inventory_adjustments',
  'sales_order_lines',
  'sales_orders',
  'price_list_items',
  'price_lists',
  'product_warehouse_settings',
  'product_suppliers',
  'products',
  'product_categories',
  'warehouses',
  'customers',
  'suppliers',
  'session',
  'users',
  // Listed because CASCADE would take it anyway: app_settings.updated_by
  // references users, so truncating users empties this table whether it is
  // named here or not. Naming it keeps this list an honest inventory of what
  // the reset touches -- and RESTORE_SINGLETONS below puts the row back.
  'app_settings',
].join(', ');

/**
 * Rows that must exist for the application to work at all, recreated after the
 * truncate.
 *
 * `app_settings` holds exactly one row, pinned to id = 1, and every reader is
 * written to assume it is there -- see src/services/settingsService.ts, which
 * treats its absence as an unmigrated database rather than a case to handle.
 * That assumption is what the CHECK in migration 0018 buys, and it stays true
 * in tests only if the reset restores what CASCADE removes.
 */
const RESTORE_SINGLETONS = `INSERT INTO app_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`;

/**
 * The tables that refuse UPDATE/DELETE/TRUNCATE by trigger (0005, 0025). Their
 * guards are disabled for the length of the reset and re-armed in a finally.
 */
const APPEND_ONLY = ['stock_movements', 'audit_log'] as const;

let schemaReady = false;

async function ensureSchema(): Promise<void> {
  if (schemaReady) return;
  await migrate();
  schemaReady = true;
}

/**
 * Truncate everything and restart identities.
 *
 * ## Why the trigger dance
 *
 * stock_movements is append-only and defends itself: migration 0005 installs
 * `stock_movements_no_mutation` on UPDATE/DELETE *and*
 * `stock_movements_no_truncate` on TRUNCATE. So the ledger cannot be cleared by
 * DELETE, cannot be cleared by TRUNCATE, and the usual
 * wrap-each-test-in-a-rollback trick is unavailable too, because the
 * concurrency tests need two real connections that genuinely commit.
 *
 * The only way through is to disable the guards for the length of the reset.
 * That requires table ownership -- true of the local test database, not true of
 * production, which is exactly the point.
 *
 * ## Why the finally is not optional
 *
 * Between DISABLE and ENABLE the ledger is unprotected *and* the rollup trigger
 * is off, so a movement written in that window would update no balance at all.
 * If a truncate failed and left the triggers disabled, every later test would
 * run against a database that silently no longer maintains its own invariants:
 * the most misleading state this suite could be in. The finally re-arms them
 * even when the truncate throws, and assertGuardsArmed() then proves it.
 */
export async function truncateAllTables(): Promise<void> {
  await ensureSchema();

  const client = await pool.connect();
  try {
    for (const table of APPEND_ONLY) {
      await client.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    }
    try {
      await client.query(`TRUNCATE ${TABLES} RESTART IDENTITY CASCADE`);
      await client.query(RESTORE_SINGLETONS);
    } finally {
      for (const table of APPEND_ONLY) {
        await client.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
      }
    }
  } finally {
    client.release();
  }

  await assertGuardsArmed();
  await assertEmpty();
}

/**
 * Confirm the reset actually emptied the database.
 *
 * A TRUNCATE that did not take effect does not announce itself -- it surfaces
 * two or three tests later as a duplicate-key violation on a fixture email,
 * pointing at an innocent test with nothing wrong in its body. One count here
 * turns that into a failure at the reset, naming the table.
 *
 * This also catches the mundane cause: two `npm test` runs overlapping on the
 * same database, where each one's reset wipes the other's fixtures mid-run.
 * The suite shares one database and is not safe to run concurrently with
 * itself.
 */
async function assertEmpty(): Promise<void> {
  const { rows } = await pool.query<{ users: string; movements: string }>(
    `SELECT (SELECT count(*) FROM users)::text           AS users,
            (SELECT count(*) FROM stock_movements)::text AS movements`,
  );

  const counts = rows[0];
  if (counts === undefined) return;

  if (counts.users !== '0' || counts.movements !== '0') {
    throw new Error(
      `Reset did not empty the database (users=${counts.users}, ` +
        `stock_movements=${counts.movements}). The usual cause is a second ` +
        'test run against the same database -- this suite cannot run concurrently with itself.',
    );
  }
}

/**
 * Confirm the append-only guards and the rollup trigger are enabled.
 *
 * Without this, a bug in the dance above would disarm the very mechanisms these
 * tests exist to verify, and the suite would go green while proving nothing.
 */
async function assertGuardsArmed(): Promise<void> {
  const { rows } = await pool.query<{ tgname: string; tgenabled: string }>(
    `SELECT tgname, tgenabled
       FROM pg_trigger
      WHERE tgrelid IN ('stock_movements'::regclass, 'audit_log'::regclass)
        AND NOT tgisinternal`,
  );

  if (rows.length === 0) {
    throw new Error('stock_movements has no triggers at all -- wrong database?');
  }

  const disabled = rows.filter((row) => row.tgenabled === 'D').map((row) => row.tgname);

  if (disabled.length > 0) {
    throw new Error(
      `Append-only triggers are still disabled after reset: ${disabled.join(', ')}. ` +
        'The ledger or the audit log is unprotected; abort the run.',
    );
  }
}
