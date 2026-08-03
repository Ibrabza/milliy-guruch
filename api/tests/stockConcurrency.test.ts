import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';
import type { PoolClient } from 'pg';

import { pool } from '../src/db/pool.ts';
import {
  recordReceipt,
  recordShipment,
  recordTransfer,
  sortedKeys,
} from '../src/services/stockService.ts';
import { InsufficientStockError } from '../src/services/stockErrors.ts';
import {
  closeStockPool,
  countMovements,
  createGoodsReceipt,
  createSalesOrder,
  createShipment,
  createTransfer,
  readBalance,
  readLedgerSum,
  readTotalAcrossWarehouses,
  resetStockTables,
  seedFixtures,
  verifyAllBalances,
  withTx,
  type Fixtures,
} from './stockHelpers.ts';

after(closeStockPool);

let f: Fixtures;

beforeEach(async () => {
  await resetStockTables();
  f = await seedFixtures();
});

/**
 * Concurrency tests.
 *
 * Every test here uses two separate connections from the pool, each running its
 * own transaction. That is not incidental: row locks are held by a *connection*,
 * so two transactions interleaved on one client would serialise trivially and
 * the test would prove nothing. These genuinely block on each other.
 */

async function stock(productId: string, quantity: string, warehouseId?: string): Promise<void> {
  const warehouse = warehouseId ?? f.warehouseA;
  const receiptId = await createGoodsReceipt(f, warehouse);

  await withTx((tx) =>
    recordReceipt(tx, {
      items: [{ productId, quantity }],
      warehouseId: warehouse,
      userId: f.userId,
      ref: { type: 'goods_receipt', id: receiptId },
    }),
  );
}

/**
 * Open a transaction and hand back the client plus explicit commit/rollback, so
 * a test can hold a transaction open across an await while another one runs.
 * `withTx` cannot do this -- it owns its own boundary by design.
 */
async function openTx(): Promise<{
  tx: PoolClient;
  commit: () => Promise<void>;
  rollback: () => Promise<void>;
}> {
  const client = await pool.connect();
  await client.query('BEGIN');

  let settled = false;
  const finish = async (verb: 'COMMIT' | 'ROLLBACK'): Promise<void> => {
    if (settled) return;
    settled = true;
    try {
      await client.query(verb);
    } finally {
      client.release();
    }
  };

  return {
    tx: client,
    commit: () => finish('COMMIT'),
    rollback: () => finish('ROLLBACK'),
  };
}

describe('concurrent shipments of the last unit', () => {
  it('lets exactly one commit and fails the other with InsufficientStockError', async () => {
    await stock(f.productA, '1');

    const orderOne = await createSalesOrder(f, [{ productId: f.productA, quantity: '1' }]);
    const orderTwo = await createSalesOrder(f, [{ productId: f.productA, quantity: '1' }]);
    const shipmentOne = await createShipment(f, orderOne.orderId);
    const shipmentTwo = await createShipment(f, orderTwo.orderId);

    const first = await openTx();
    const second = await openTx();

    const ship = (tx: PoolClient, shipmentId: string): Promise<unknown> =>
      recordShipment(tx, {
        items: [{ productId: f.productA, quantity: '1' }],
        warehouseId: f.warehouseA,
        userId: f.userId,
        ref: { type: 'shipment', id: shipmentId },
      });

    // The first transaction takes the row lock and holds it -- it has not
    // committed yet.
    await ship(first.tx, shipmentOne);

    // The second now blocks inside lockBalances on that same row. It cannot
    // read a stale availability of 1, because the lock is taken *before* the
    // check. Start it, but do not await it yet.
    const secondAttempt = ship(second.tx, shipmentTwo).then(
      () => ({ ok: true }) as const,
      (err: unknown) => ({ ok: false, err }) as const,
    );

    // Release the first. The second's lock wait now resolves and it re-reads
    // availability -- which is zero.
    await first.commit();

    const outcome = await secondAttempt;
    await second.rollback();

    assert.equal(outcome.ok, false, 'the second shipment should not have succeeded');
    assert.ok(
      !outcome.ok && outcome.err instanceof InsufficientStockError,
      `expected InsufficientStockError, got ${String(!outcome.ok && outcome.err)}`,
    );

    // Exactly one unit left the building.
    const balance = await readBalance(f.productA, f.warehouseA);
    assert.equal(balance?.quantity, '0.0000');
    assert.equal(await readLedgerSum(f.productA, f.warehouseA), '0.0000');
    // One receipt, one shipment. The loser wrote nothing.
    assert.equal(await countMovements(f.productA), 2);
    assert.deepEqual(await verifyAllBalances(), []);
  });

  it('never lets the balance go negative under a burst of shipments', async () => {
    await stock(f.productA, '5');

    // Ten transactions race for five units, all on separate connections.
    const attempts = await Promise.all(
      Array.from({ length: 10 }, async () => {
        const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '1' }]);
        const shipmentId = await createShipment(f, orderId);

        return withTx((tx) =>
          recordShipment(tx, {
            items: [{ productId: f.productA, quantity: '1' }],
            warehouseId: f.warehouseA,
            userId: f.userId,
            ref: { type: 'shipment', id: shipmentId },
          }),
        ).then(
          () => 'ok' as const,
          (err: unknown) => (err instanceof InsufficientStockError ? ('short' as const) : err),
        );
      }),
    );

    const succeeded = attempts.filter((outcome) => outcome === 'ok').length;
    const failed = attempts.filter((outcome) => outcome === 'short').length;
    const unexpected = attempts.filter((outcome) => outcome !== 'ok' && outcome !== 'short');

    assert.deepEqual(unexpected, [], 'only InsufficientStockError is an acceptable failure');
    assert.equal(succeeded, 5, 'exactly five shipments should have succeeded');
    assert.equal(failed, 5);

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '0.0000');
    assert.deepEqual(await verifyAllBalances(), []);
  });
});

describe('deadlock avoidance', () => {
  /**
   * A control, and the most important test in this file.
   *
   * The tests below assert that concurrent overlapping operations do *not*
   * deadlock. An assertion like that is worthless unless a deadlock would
   * actually be observed if one happened -- an always-green test proves nothing
   * about the code it is pointed at.
   *
   * So this one deliberately induces the cycle, using raw SQL that locks the
   * same two rows in opposite orders, and asserts Postgres kills one of the two
   * with SQLSTATE 40P01. If this test ever stops failing-by-design, the ones
   * after it have stopped meaning anything and the whole block needs revisiting.
   */
  it('control: unordered locking really does deadlock', async () => {
    await stock(f.productA, '10');
    await stock(f.productB, '10');

    const lock = (tx: PoolClient, productId: string): Promise<unknown> =>
      tx.query(
        'SELECT id FROM stock_balances WHERE product_id = $1 AND warehouse_id = $2 FOR UPDATE',
        [productId, f.warehouseA],
      );

    const first = await openTx();
    const second = await openTx();

    try {
      // Each grabs one row, in opposite order.
      await lock(first.tx, f.productA);
      await lock(second.tx, f.productB);

      // Now each reaches for what the other holds. One of these two must lose.
      const firstWaits = lock(first.tx, f.productB).then(
        () => null,
        (err: unknown) => err,
      );
      const secondWaits = lock(second.tx, f.productA).then(
        () => null,
        (err: unknown) => err,
      );

      const outcomes = await Promise.all([firstWaits, secondWaits]);
      const codes = outcomes.map((err) => (err as { code?: string } | null)?.code);

      assert.ok(
        codes.includes('40P01'),
        `expected Postgres to detect a deadlock (40P01); got ${JSON.stringify(codes)}`,
      );
    } finally {
      await first.rollback();
      await second.rollback();
    }
  });

  /**
   * The ordering guarantee itself, asserted directly.
   *
   * The two workload tests below are regression guards, but they cannot
   * *isolate* the ordering: the service takes every lock in a single statement,
   * so there is no way for a test to force two transactions to be inside that
   * statement simultaneously. Both stay green even with the ordering removed.
   * That makes them worth keeping and worth not mistaking for a proof.
   *
   * This is the falsifiable version. It fails immediately if the comparison
   * ever becomes lexicographic, which is the realistic way this breaks: ids are
   * bigint *text*, and a default JS sort puts "10" before "9".
   */
  it('orders lock keys numerically, not lexicographically', () => {
    const shuffled = [
      { productId: '10', warehouseId: '2' },
      { productId: '9', warehouseId: '1' },
      { productId: '10', warehouseId: '1' },
      { productId: '100', warehouseId: '1' },
      // A duplicate: two order lines for one product must not take the lock
      // twice, which on some paths would be a self-deadlock.
      { productId: '9', warehouseId: '1' },
    ];

    const ordered = sortedKeys(shuffled).map((key) => `${key.productId}:${key.warehouseId}`);

    assert.deepEqual(ordered, ['9:1', '10:1', '10:2', '100:1']);
  });

  it('produces the same lock order regardless of caller item order', () => {
    const forwards = [
      { productId: '3', warehouseId: '1' },
      { productId: '17', warehouseId: '1' },
      { productId: '8', warehouseId: '2' },
    ];
    const backwards = [...forwards].reverse();

    // This is the whole mechanism in one line: two transactions naming the same
    // items in opposite orders must still queue in the same sequence.
    assert.deepEqual(sortedKeys(forwards), sortedKeys(backwards));
  });

  it('does not deadlock when [A,B] and [B,A] overlap', async () => {
    await stock(f.productA, '100');
    await stock(f.productB, '100');

    const orderOne = await createSalesOrder(f, [
      { productId: f.productA, quantity: '1' },
      { productId: f.productB, quantity: '1' },
    ]);
    const orderTwo = await createSalesOrder(f, [
      { productId: f.productA, quantity: '1' },
      { productId: f.productB, quantity: '1' },
    ]);
    const shipmentOne = await createShipment(f, orderOne.orderId);
    const shipmentTwo = await createShipment(f, orderTwo.orderId);

    /**
     * The two transactions name their items in opposite orders. Without the
     * ORDER BY in lockBalances they would each grab one row and then wait for
     * the other's, and Postgres would break the cycle by killing one with
     * SQLSTATE 40P01. Sorting by (product_id, warehouse_id) before locking
     * means both queue on product A first, so no cycle can form.
     */
    const results = await Promise.allSettled([
      withTx((tx) =>
        recordShipment(tx, {
          items: [
            { productId: f.productA, quantity: '1' },
            { productId: f.productB, quantity: '1' },
          ],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'shipment', id: shipmentOne },
        }),
      ),
      withTx((tx) =>
        recordShipment(tx, {
          items: [
            // Reversed on purpose.
            { productId: f.productB, quantity: '1' },
            { productId: f.productA, quantity: '1' },
          ],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'shipment', id: shipmentTwo },
        }),
      ),
    ]);

    for (const result of results) {
      if (result.status === 'rejected') {
        const code = (result.reason as { code?: string }).code;
        assert.notEqual(code, '40P01', `deadlock detected: ${String(result.reason)}`);
        assert.fail(`unexpected failure: ${String(result.reason)}`);
      }
    }

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '98.0000');
    assert.equal((await readBalance(f.productB, f.warehouseA))?.quantity, '98.0000');
    assert.deepEqual(await verifyAllBalances(), []);
  });

  it('does not deadlock when transfers cross in opposite directions', async () => {
    await stock(f.productA, '50', f.warehouseA);
    await stock(f.productA, '50', f.warehouseB);

    const totalBefore = await readTotalAcrossWarehouses(f.productA);

    const aToB = await createTransfer(f, f.warehouseA, f.warehouseB);
    const bToA = await createTransfer(f, f.warehouseB, f.warehouseA);

    // A->B and B->A at the same time for the same product. The inbound leg's
    // rollup trigger takes the destination lock, so locking only the source
    // would let these two form a cycle across the pair of warehouses.
    const results = await Promise.allSettled([
      withTx((tx) =>
        recordTransfer(tx, {
          items: [{ productId: f.productA, quantity: '5' }],
          fromWarehouseId: f.warehouseA,
          toWarehouseId: f.warehouseB,
          userId: f.userId,
          ref: { type: 'transfer', id: aToB },
        }),
      ),
      withTx((tx) =>
        recordTransfer(tx, {
          items: [{ productId: f.productA, quantity: '7' }],
          fromWarehouseId: f.warehouseB,
          toWarehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'transfer', id: bToA },
        }),
      ),
    ]);

    for (const result of results) {
      if (result.status === 'rejected') {
        const code = (result.reason as { code?: string }).code;
        assert.notEqual(code, '40P01', `deadlock detected: ${String(result.reason)}`);
        assert.fail(`unexpected failure: ${String(result.reason)}`);
      }
    }

    // Net effect: A sent 5 and received 7, B the reverse.
    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '52.0000');
    assert.equal((await readBalance(f.productA, f.warehouseB))?.quantity, '48.0000');
    assert.equal(await readTotalAcrossWarehouses(f.productA), totalBefore);
    assert.deepEqual(await verifyAllBalances(), []);
  });
});

describe('concurrent receipts', () => {
  it('both apply when the balance row does not exist yet', async () => {
    // Two first-ever receipts for the same (product, warehouse) race to create
    // the balance row. The rollup trigger's unique_violation branch folds the
    // loser into the winner's row instead of failing.
    const receiptOne = await createGoodsReceipt(f);
    const receiptTwo = await createGoodsReceipt(f);

    const results = await Promise.allSettled([
      withTx((tx) =>
        recordReceipt(tx, {
          items: [{ productId: f.productA, quantity: '3' }],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'goods_receipt', id: receiptOne },
        }),
      ),
      withTx((tx) =>
        recordReceipt(tx, {
          items: [{ productId: f.productA, quantity: '4' }],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'goods_receipt', id: receiptTwo },
        }),
      ),
    ]);

    for (const result of results) {
      assert.equal(result.status, 'fulfilled', `receipt failed: ${String((result as PromiseRejectedResult).reason)}`);
    }

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '7.0000');
    assert.equal(await readLedgerSum(f.productA, f.warehouseA), '7.0000');
    assert.deepEqual(await verifyAllBalances(), []);
  });
});
