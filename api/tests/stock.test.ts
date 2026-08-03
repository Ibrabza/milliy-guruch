import assert from 'node:assert/strict';
import { after, beforeEach, describe, it } from 'node:test';

import {
  getAvailable,
  getStockLevel,
  recordReceipt,
  recordReturn,
  recordShipment,
  recordTransfer,
  recordWriteoff,
  releaseReservation,
  reserve,
} from '../src/services/stockService.ts';
import {
  DuplicateProductError,
  InsufficientStockError,
  InvalidQuantityError,
  UnknownProductError,
  UnknownWarehouseError,
} from '../src/services/stockErrors.ts';
import {
  closeStockPool,
  countMovements,
  createGoodsReceipt,
  createReturn,
  createSalesOrder,
  createShipment,
  createTransfer,
  createWriteOff,
  readBalance,
  readLedgerSum,
  readReservations,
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

/** Stock a warehouse via a real receipt, so tests start from a known balance. */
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

describe('recordReceipt', () => {
  it('increases the balance, and the ledger sum equals it', async () => {
    const receiptId = await createGoodsReceipt(f);

    await withTx((tx) =>
      recordReceipt(tx, {
        items: [{ productId: f.productA, quantity: '25.5' }],
        warehouseId: f.warehouseA,
        userId: f.userId,
        ref: { type: 'goods_receipt', id: receiptId },
      }),
    );

    const balance = await readBalance(f.productA, f.warehouseA);
    assert.equal(balance?.quantity, '25.5000');

    // The invariant the whole schema is built around: the cached rollup is
    // exactly the sum of the append-only ledger, never drifting from it.
    assert.equal(await readLedgerSum(f.productA, f.warehouseA), '25.5000');
    assert.deepEqual(await verifyAllBalances(), []);
  });

  it('accumulates across several receipts', async () => {
    await stock(f.productA, '10');
    await stock(f.productA, '15.25');

    const balance = await readBalance(f.productA, f.warehouseA);
    assert.equal(balance?.quantity, '25.2500');
    assert.equal(await readLedgerSum(f.productA, f.warehouseA), '25.2500');
    assert.equal(await countMovements(f.productA), 2);
  });

  it('keeps warehouses independent', async () => {
    await stock(f.productA, '10', f.warehouseA);
    await stock(f.productA, '4', f.warehouseB);

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '10.0000');
    assert.equal((await readBalance(f.productA, f.warehouseB))?.quantity, '4.0000');
  });
});

describe('input validation', () => {
  it('rejects a zero quantity', async () => {
    const receiptId = await createGoodsReceipt(f);

    await assert.rejects(
      withTx((tx) =>
        recordReceipt(tx, {
          items: [{ productId: f.productA, quantity: '0' }],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'goods_receipt', id: receiptId },
        }),
      ),
      InvalidQuantityError,
    );
  });

  it('rejects a negative quantity', async () => {
    const receiptId = await createGoodsReceipt(f);

    await assert.rejects(
      withTx((tx) =>
        recordReceipt(tx, {
          items: [{ productId: f.productA, quantity: '-5' }],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'goods_receipt', id: receiptId },
        }),
      ),
      InvalidQuantityError,
    );
  });

  it('rejects duplicate productIds instead of summing them', async () => {
    const receiptId = await createGoodsReceipt(f);

    await assert.rejects(
      withTx((tx) =>
        recordReceipt(tx, {
          items: [
            { productId: f.productA, quantity: '5' },
            { productId: f.productA, quantity: '7' },
          ],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'goods_receipt', id: receiptId },
        }),
      ),
      DuplicateProductError,
    );

    // And nothing was written -- not even the first of the two lines.
    assert.equal(await countMovements(), 0);
  });

  it('rejects an unknown product', async () => {
    const receiptId = await createGoodsReceipt(f);

    await assert.rejects(
      withTx((tx) =>
        recordReceipt(tx, {
          items: [{ productId: '999999', quantity: '5' }],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'goods_receipt', id: receiptId },
        }),
      ),
      UnknownProductError,
    );
  });

  it('rejects an unknown warehouse', async () => {
    const receiptId = await createGoodsReceipt(f);

    await assert.rejects(
      withTx((tx) =>
        recordReceipt(tx, {
          items: [{ productId: f.productA, quantity: '5' }],
          warehouseId: '999999',
          userId: f.userId,
          ref: { type: 'goods_receipt', id: receiptId },
        }),
      ),
      UnknownWarehouseError,
    );
  });

  it('rejects more precision than the column can hold', async () => {
    const receiptId = await createGoodsReceipt(f);

    // numeric(18,4) would quantize this to 0.0000, which then trips
    // CHECK (quantity <> 0) -- a confusing error about a zero the caller never
    // wrote. Rejected up front instead.
    await assert.rejects(
      withTx((tx) =>
        recordReceipt(tx, {
          items: [{ productId: f.productA, quantity: '0.00001' }],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'goods_receipt', id: receiptId },
        }),
      ),
      InvalidQuantityError,
    );
  });
});

describe('recordShipment', () => {
  it('decreases the balance', async () => {
    await stock(f.productA, '10');

    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '3' }]);
    const shipmentId = await createShipment(f, orderId);

    await withTx((tx) =>
      recordShipment(tx, {
        items: [{ productId: f.productA, quantity: '3' }],
        warehouseId: f.warehouseA,
        userId: f.userId,
        ref: { type: 'shipment', id: shipmentId },
      }),
    );

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '7.0000');
    assert.equal(await readLedgerSum(f.productA, f.warehouseA), '7.0000');
    assert.deepEqual(await verifyAllBalances(), []);
  });

  it('throws InsufficientStockError and rolls the whole transaction back', async () => {
    await stock(f.productA, '5');
    await stock(f.productB, '100');

    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '1' }]);
    const shipmentId = await createShipment(f, orderId);

    const movementsBefore = await countMovements();

    await assert.rejects(
      withTx((tx) =>
        recordShipment(tx, {
          // productB is fine and comes first; productA is short. The whole
          // operation must fail, leaving no movement for either.
          items: [
            { productId: f.productB, quantity: '10' },
            { productId: f.productA, quantity: '50' },
          ],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'shipment', id: shipmentId },
        }),
      ),
      (err: unknown) => {
        assert.ok(err instanceof InsufficientStockError);
        assert.equal(err.productId, f.productA);
        assert.equal(err.requested, '50');
        assert.equal(err.available, '5.0000');
        return true;
      },
    );

    // No partial rows: not for the product that failed, and not for the one
    // that would have succeeded.
    assert.equal(await countMovements(), movementsBefore);
    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '5.0000');
    assert.equal((await readBalance(f.productB, f.warehouseA))?.quantity, '100.0000');
    assert.deepEqual(await verifyAllBalances(), []);
  });

  it('refuses to ship a product the warehouse has never held', async () => {
    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '1' }]);
    const shipmentId = await createShipment(f, orderId);

    await assert.rejects(
      withTx((tx) =>
        recordShipment(tx, {
          items: [{ productId: f.productA, quantity: '1' }],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'shipment', id: shipmentId },
        }),
      ),
      (err: unknown) => {
        assert.ok(err instanceof InsufficientStockError);
        // A missing balance row and a balance of zero mean the same thing.
        assert.equal(err.available, '0');
        return true;
      },
    );
  });
});

describe('recordTransfer', () => {
  it('leaves total stock across all warehouses unchanged', async () => {
    await stock(f.productA, '30', f.warehouseA);
    const totalBefore = await readTotalAcrossWarehouses(f.productA);

    const transferId = await createTransfer(f);

    await withTx((tx) =>
      recordTransfer(tx, {
        items: [{ productId: f.productA, quantity: '12.5' }],
        fromWarehouseId: f.warehouseA,
        toWarehouseId: f.warehouseB,
        userId: f.userId,
        ref: { type: 'transfer', id: transferId },
      }),
    );

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '17.5000');
    assert.equal((await readBalance(f.productA, f.warehouseB))?.quantity, '12.5000');

    // The property that matters: a transfer moves stock, it does not create or
    // destroy any.
    assert.equal(await readTotalAcrossWarehouses(f.productA), totalBefore);
    assert.deepEqual(await verifyAllBalances(), []);
  });

  it('writes one transfer_out and one transfer_in', async () => {
    await stock(f.productA, '10', f.warehouseA);
    const transferId = await createTransfer(f);

    const result = await withTx((tx) =>
      recordTransfer(tx, {
        items: [{ productId: f.productA, quantity: '4' }],
        fromWarehouseId: f.warehouseA,
        toWarehouseId: f.warehouseB,
        userId: f.userId,
        ref: { type: 'transfer', id: transferId },
      }),
    );

    assert.equal(result.out[0]?.movementType, 'transfer_out');
    assert.equal(result.out[0]?.quantity, '-4.0000');
    assert.equal(result.in[0]?.movementType, 'transfer_in');
    assert.equal(result.in[0]?.quantity, '4.0000');
  });

  it('refuses to transfer more than the source holds, moving nothing', async () => {
    await stock(f.productA, '5', f.warehouseA);
    const transferId = await createTransfer(f);

    await assert.rejects(
      withTx((tx) =>
        recordTransfer(tx, {
          items: [{ productId: f.productA, quantity: '9' }],
          fromWarehouseId: f.warehouseA,
          toWarehouseId: f.warehouseB,
          userId: f.userId,
          ref: { type: 'transfer', id: transferId },
        }),
      ),
      InsufficientStockError,
    );

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '5.0000');
    // Critically, the destination did not gain stock the source never sent.
    assert.equal(await readBalance(f.productA, f.warehouseB), null);
  });
});

describe('recordWriteoff', () => {
  it('decreases the balance', async () => {
    await stock(f.productA, '20');
    const writeOffId = await createWriteOff(f, 'damage');

    await withTx((tx) =>
      recordWriteoff(tx, {
        items: [{ productId: f.productA, quantity: '3' }],
        warehouseId: f.warehouseA,
        userId: f.userId,
        ref: { type: 'write_off', id: writeOffId },
        reason: 'damage',
      }),
    );

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '17.0000');
    assert.deepEqual(await verifyAllBalances(), []);
  });

  it('rejects a reason that contradicts the document', async () => {
    await stock(f.productA, '20');
    const writeOffId = await createWriteOff(f, 'damage');

    await assert.rejects(
      withTx((tx) =>
        recordWriteoff(tx, {
          items: [{ productId: f.productA, quantity: '3' }],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'write_off', id: writeOffId },
          reason: 'theft',
        }),
      ),
      /document reason is "damage"/,
    );
  });

  it('cannot write off stock that is reserved', async () => {
    await stock(f.productA, '10');

    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '10' }]);
    await withTx((tx) =>
      reserve(tx, {
        items: [{ productId: f.productA, quantity: '10' }],
        warehouseId: f.warehouseA,
        orderId,
        userId: f.userId,
      }),
    );

    const writeOffId = await createWriteOff(f, 'damage');

    await assert.rejects(
      withTx((tx) =>
        recordWriteoff(tx, {
          items: [{ productId: f.productA, quantity: '1' }],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'write_off', id: writeOffId },
        }),
      ),
      InsufficientStockError,
    );
  });
});

describe('recordReturn', () => {
  it('adds stock back for a customer return', async () => {
    await stock(f.productA, '10');
    const returnId = await createReturn(f, 'customer_return');

    await withTx((tx) =>
      recordReturn(tx, {
        items: [{ productId: f.productA, quantity: '2' }],
        warehouseId: f.warehouseA,
        userId: f.userId,
        ref: { type: 'return', id: returnId },
      }),
    );

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '12.0000');
  });

  it('removes stock for a supplier return, and validates availability', async () => {
    await stock(f.productA, '10');
    const returnId = await createReturn(f, 'supplier_return');

    await withTx((tx) =>
      recordReturn(tx, {
        items: [{ productId: f.productA, quantity: '4' }],
        warehouseId: f.warehouseA,
        userId: f.userId,
        ref: { type: 'return', id: returnId },
      }),
    );

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '6.0000');

    // The direction comes from the document, so an over-return is caught by the
    // ordinary outbound availability check.
    const tooMuch = await createReturn(f, 'supplier_return');
    await assert.rejects(
      withTx((tx) =>
        recordReturn(tx, {
          items: [{ productId: f.productA, quantity: '99' }],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'return', id: tooMuch },
        }),
      ),
      InsufficientStockError,
    );
  });
});

describe('reservations', () => {
  it('reduces available but not balance', async () => {
    await stock(f.productA, '10');

    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '4' }]);

    await withTx((tx) =>
      reserve(tx, {
        items: [{ productId: f.productA, quantity: '4' }],
        warehouseId: f.warehouseA,
        orderId,
        userId: f.userId,
      }),
    );

    const balance = await readBalance(f.productA, f.warehouseA);
    // Nothing physically moved, so the ledger is untouched...
    assert.equal(balance?.quantity, '10.0000');
    assert.equal(await countMovements(f.productA), 1);
    // ...but four of those ten are spoken for.
    assert.equal(balance?.reserved, '4.0000');
    assert.equal(balance?.available, '6.0000');

    const available = await withTx((tx) =>
      getAvailable(tx, { productId: f.productA, warehouseId: f.warehouseA }),
    );
    assert.equal(available, '6.0000');
  });

  it('stops another order shipping the reserved stock', async () => {
    await stock(f.productA, '10');

    const first = await createSalesOrder(f, [{ productId: f.productA, quantity: '8' }]);
    await withTx((tx) =>
      reserve(tx, {
        items: [{ productId: f.productA, quantity: '8' }],
        warehouseId: f.warehouseA,
        orderId: first.orderId,
        userId: f.userId,
      }),
    );

    const second = await createSalesOrder(f, [{ productId: f.productA, quantity: '5' }]);
    const shipmentId = await createShipment(f, second.orderId);

    // Physically there are 10 on the shelf, but 8 belong to the first order.
    await assert.rejects(
      withTx((tx) =>
        recordShipment(tx, {
          items: [{ productId: f.productA, quantity: '5' }],
          warehouseId: f.warehouseA,
          userId: f.userId,
          ref: { type: 'shipment', id: shipmentId },
          orderId: second.orderId,
        }),
      ),
      (err: unknown) => {
        assert.ok(err instanceof InsufficientStockError);
        assert.equal(err.available, '2.0000');
        return true;
      },
    );
  });

  it('lets the reserving order ship against its own reservation, consuming it', async () => {
    await stock(f.productA, '10');

    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '10' }]);
    await withTx((tx) =>
      reserve(tx, {
        items: [{ productId: f.productA, quantity: '10' }],
        warehouseId: f.warehouseA,
        orderId,
        userId: f.userId,
      }),
    );

    // Everything is reserved, so availability is zero for everyone else...
    assert.equal((await readBalance(f.productA, f.warehouseA))?.available, '0.0000');

    const shipmentId = await createShipment(f, orderId);

    // ...but this order is spending its own reservation, so it must succeed.
    await withTx((tx) =>
      recordShipment(tx, {
        items: [{ productId: f.productA, quantity: '10' }],
        warehouseId: f.warehouseA,
        userId: f.userId,
        ref: { type: 'shipment', id: shipmentId },
        orderId,
      }),
    );

    const balance = await readBalance(f.productA, f.warehouseA);
    assert.equal(balance?.quantity, '0.0000');
    assert.equal(balance?.reserved, '0.0000');

    const reservations = await readReservations(orderId);
    assert.equal(reservations[0]?.status, 'consumed');
    assert.deepEqual(await verifyAllBalances(), []);
  });

  it('reduces rather than discards the reservation on a partial shipment', async () => {
    await stock(f.productA, '10');

    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '10' }]);
    await withTx((tx) =>
      reserve(tx, {
        items: [{ productId: f.productA, quantity: '10' }],
        warehouseId: f.warehouseA,
        orderId,
        userId: f.userId,
      }),
    );

    const shipmentId = await createShipment(f, orderId);
    await withTx((tx) =>
      recordShipment(tx, {
        items: [{ productId: f.productA, quantity: '4' }],
        warehouseId: f.warehouseA,
        userId: f.userId,
        ref: { type: 'shipment', id: shipmentId },
        orderId,
      }),
    );

    const balance = await readBalance(f.productA, f.warehouseA);
    assert.equal(balance?.quantity, '6.0000');
    // The order still holds the 6 it has not shipped yet. Releasing them would
    // let another order sell the remainder of this one out from under it.
    assert.equal(balance?.reserved, '6.0000');
    assert.equal(balance?.available, '0.0000');

    const reservations = await readReservations(orderId);
    assert.equal(reservations[0]?.status, 'active');
    assert.equal(reservations[0]?.quantity, '6.0000');
  });

  it('cannot reserve more than is available', async () => {
    await stock(f.productA, '5');
    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '9' }]);

    await assert.rejects(
      withTx((tx) =>
        reserve(tx, {
          items: [{ productId: f.productA, quantity: '9' }],
          warehouseId: f.warehouseA,
          orderId,
          userId: f.userId,
        }),
      ),
      InsufficientStockError,
    );
  });
});

describe('releaseReservation', () => {
  it('restores availability', async () => {
    await stock(f.productA, '10');

    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '7' }]);
    await withTx((tx) =>
      reserve(tx, {
        items: [{ productId: f.productA, quantity: '7' }],
        warehouseId: f.warehouseA,
        orderId,
        userId: f.userId,
      }),
    );

    assert.equal((await readBalance(f.productA, f.warehouseA))?.available, '3.0000');

    const released = await withTx((tx) => releaseReservation(tx, { orderId }));
    assert.equal(released, 1);

    const balance = await readBalance(f.productA, f.warehouseA);
    assert.equal(balance?.reserved, '0.0000');
    assert.equal(balance?.available, '10.0000');
    // The physical balance was never involved.
    assert.equal(balance?.quantity, '10.0000');

    assert.equal((await readReservations(orderId))[0]?.status, 'released');
  });

  it('is idempotent', async () => {
    await stock(f.productA, '10');
    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '7' }]);

    await withTx((tx) =>
      reserve(tx, {
        items: [{ productId: f.productA, quantity: '7' }],
        warehouseId: f.warehouseA,
        orderId,
        userId: f.userId,
      }),
    );

    assert.equal(await withTx((tx) => releaseReservation(tx, { orderId })), 1);
    // Nothing left to release, and nothing resurrected.
    assert.equal(await withTx((tx) => releaseReservation(tx, { orderId })), 0);
    assert.equal((await readBalance(f.productA, f.warehouseA))?.available, '10.0000');
  });

  it('does not resurrect a reservation a shipment already consumed', async () => {
    await stock(f.productA, '10');
    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '10' }]);

    await withTx((tx) =>
      reserve(tx, {
        items: [{ productId: f.productA, quantity: '10' }],
        warehouseId: f.warehouseA,
        orderId,
        userId: f.userId,
      }),
    );

    const shipmentId = await createShipment(f, orderId);
    await withTx((tx) =>
      recordShipment(tx, {
        items: [{ productId: f.productA, quantity: '10' }],
        warehouseId: f.warehouseA,
        userId: f.userId,
        ref: { type: 'shipment', id: shipmentId },
        orderId,
      }),
    );

    assert.equal(await withTx((tx) => releaseReservation(tx, { orderId })), 0);
    assert.equal((await readReservations(orderId))[0]?.status, 'consumed');
  });
});

describe('decimal precision', () => {
  it('survives a 0.001 round trip with no loss', async () => {
    const receiptId = await createGoodsReceipt(f);

    await withTx((tx) =>
      recordReceipt(tx, {
        items: [{ productId: f.productA, quantity: '0.001' }],
        warehouseId: f.warehouseA,
        userId: f.userId,
        ref: { type: 'goods_receipt', id: receiptId },
      }),
    );

    const balance = await readBalance(f.productA, f.warehouseA);
    assert.equal(balance?.quantity, '0.0010');
    assert.equal(await readLedgerSum(f.productA, f.warehouseA), '0.0010');

    const available = await withTx((tx) =>
      getAvailable(tx, { productId: f.productA, warehouseId: f.warehouseA }),
    );
    // A string throughout. Had this gone through a JS number anywhere, it would
    // read 0.001 or worse, not the exact scaled decimal the column holds.
    assert.equal(available, '0.0010');
    assert.equal(typeof available, 'string');
  });

  it('accumulates thirds without drifting', async () => {
    // 0.1 + 0.2 is 0.30000000000000004 in binary floating point. Postgres
    // numeric gets it exactly right, and nothing here converts to a float.
    for (const quantity of ['0.1', '0.2']) {
      await stock(f.productA, quantity);
    }

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '0.3000');
  });

  it('ships a fractional quantity down to exactly zero', async () => {
    await stock(f.productA, '0.003');

    const { orderId } = await createSalesOrder(f, [{ productId: f.productA, quantity: '0.003' }]);
    const shipmentId = await createShipment(f, orderId);

    await withTx((tx) =>
      recordShipment(tx, {
        items: [{ productId: f.productA, quantity: '0.003' }],
        warehouseId: f.warehouseA,
        userId: f.userId,
        ref: { type: 'shipment', id: shipmentId },
      }),
    );

    assert.equal((await readBalance(f.productA, f.warehouseA))?.quantity, '0.0000');
    assert.deepEqual(await verifyAllBalances(), []);
  });
});

describe('getStockLevel / getAvailable', () => {
  it('reports zero for a product never held in the warehouse', async () => {
    const level = await withTx((tx) =>
      getStockLevel(tx, { productId: f.productA, warehouseId: f.warehouseB }),
    );

    assert.deepEqual(level, {
      productId: f.productA,
      warehouseId: f.warehouseB,
      quantity: '0',
      reserved: '0',
      available: '0',
    });
  });

  it('validates its inputs like every other entry point', async () => {
    await assert.rejects(
      withTx((tx) => getAvailable(tx, { productId: '999999', warehouseId: f.warehouseA })),
      UnknownProductError,
    );

    await assert.rejects(
      withTx((tx) => getAvailable(tx, { productId: f.productA, warehouseId: '999999' })),
      UnknownWarehouseError,
    );
  });
});
