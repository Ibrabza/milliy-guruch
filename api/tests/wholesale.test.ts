import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type TestAgent from 'supertest/lib/agent.js';

import { closeDatabase, createTestUser, loginAs, resetDatabase } from './helpers.ts';
import { query } from '../src/db/pool.ts';

after(closeDatabase);

/**
 * The counter flow, end to end over HTTP.
 *
 * These exist because of a bug that every layer's unit tests would have missed:
 * a sale line priced at zero was accepted, shipped the stock, and totalled
 * nothing -- so the client's Долг stayed at zero while ten kilos left the
 * warehouse. Nothing was individually wrong; the form turned a blank box into
 * 0, the schema allowed 0, and the balance arithmetic faithfully reported a
 * debt of 0. Only walking the whole path catches that shape of failure.
 */

let client: TestAgent;
let adminId: string;

before(async () => {
  await resetDatabase();
  const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
  adminId = admin.id;
  client = await loginAs(admin);
});

interface Fixture {
  itemId: string;
  clientId: string;
}

/** A priced, stocked item and a customer to sell it to. */
async function seed(): Promise<Fixture> {
  const type = await client.post('/api/wholesale/item-types').send({ name: 'Фрукты' });
  const item = await client
    .post('/api/wholesale/items')
    .send({ name: 'Яблоки', typeId: type.body.itemType.id, unit: 'кг' });

  await client
    .post('/api/wholesale/incomes')
    .send({ itemId: item.body.item.id, qty: 100, price: 8000, date: '2026-08-04' });

  const customer = await client
    .post('/api/wholesale/clients')
    .send({ name: 'Джавлон', phone: '+998901234567' });

  return { itemId: item.body.item.id, clientId: customer.body.client.id };
}

/**
 * Clear the counter's data between cases, children first. The ledger is
 * append-only, so its guards come off exactly as they do in resetTables.
 */
async function clearCounter(): Promise<void> {
  await query('ALTER TABLE stock_movements DISABLE TRIGGER USER');
  try {
    // The ledger goes first. Documents defend themselves against being deleted
    // while movements still point at them (migration 0011), so clearing
    // goods_receipts before stock_movements fails with "has stock movements and
    // cannot be deleted" -- the schema being right, not the test being wrong.
    await query('DELETE FROM customer_payments');
    await query('DELETE FROM stock_balances');
    await query('DELETE FROM stock_movements');
    await query('DELETE FROM shipment_lines');
    await query('DELETE FROM shipments');
    await query('DELETE FROM sales_order_lines');
    await query('DELETE FROM sales_orders');
    await query('DELETE FROM goods_receipt_lines');
    await query('DELETE FROM goods_receipts');
    await query('DELETE FROM products');
    await query('DELETE FROM product_categories');
    await query('DELETE FROM customers');
  } finally {
    await query('ALTER TABLE stock_movements ENABLE TRIGGER USER');
  }
}

/** Total of a sale as the client screens compute it. */
function saleTotal(sale: { items: { qty: number; price: number }[] }): number {
  return sale.items.reduce((sum, line) => sum + line.qty * line.price, 0);
}

describe('a sale line priced at zero', () => {
  beforeEach(clearCounter);

  it('is rejected, naming the field, and moves no stock', async () => {
    const { itemId, clientId } = await seed();

    const sale = await client.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-04',
      paidAtSale: 0,
      items: [{ itemId, qty: 10, price: 0 }],
    });

    assert.equal(sale.status, 400);
    assert.ok(
      sale.body.error.details.some((d: { field: string }) => d.field === 'items.0.price'),
      'the offending line and field should be named',
    );

    const snapshot = await client.get('/api/wholesale');
    assert.equal(snapshot.body.sales.length, 0, 'no sale should exist');
    assert.equal(snapshot.body.items[0].quantity, 100, 'stock must not have moved');
  });

  it('is rejected on one bad line even when the others are priced', async () => {
    const { itemId, clientId } = await seed();

    const sale = await client.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-04',
      paidAtSale: 0,
      items: [
        { itemId, qty: 5, price: 8000 },
        { itemId, qty: 5, price: 0 },
      ],
    });

    assert.equal(sale.status, 400);
    const snapshot = await client.get('/api/wholesale');
    assert.equal(snapshot.body.items[0].quantity, 100, 'the whole sale is refused, not part of it');
  });
});

describe('an unpaid sale', () => {
  beforeEach(clearCounter);

  it('bills the client in full and leaves the whole amount owing', async () => {
    const { itemId, clientId } = await seed();

    const sale = await client.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-04',
      paidAtSale: 0,
      items: [{ itemId, qty: 10, price: 8000 }],
    });
    assert.equal(sale.status, 201);

    const snapshot = await client.get('/api/wholesale');
    const recorded = snapshot.body.sales[0];

    // The three figures the client table is built from.
    const totalSold = saleTotal(recorded);
    const paid = recorded.paidAtSale + snapshot.body.payments.reduce(
      (sum: number, p: { clientId: string; amount: number }) =>
        p.clientId === clientId ? sum + p.amount : sum,
      0,
    );

    assert.equal(totalSold, 80000);
    assert.equal(paid, 0);
    assert.equal(Math.max(totalSold - paid, 0), 80000, 'the client owes the lot');
    assert.equal(snapshot.body.items[0].quantity, 90, 'ten kilos left the warehouse');
  });

  it('is settled by a standalone payment, which clears the debt', async () => {
    const { itemId, clientId } = await seed();

    await client.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-04',
      paidAtSale: 0,
      items: [{ itemId, qty: 10, price: 8000 }],
    });

    const payment = await client
      .post('/api/wholesale/payments')
      .send({ clientId, amount: 80000, date: '2026-08-05' });
    assert.equal(payment.status, 201);

    const snapshot = await client.get('/api/wholesale');
    const totalSold = saleTotal(snapshot.body.sales[0]);
    const paid =
      snapshot.body.sales[0].paidAtSale +
      snapshot.body.payments.reduce((sum: number, p: { amount: number }) => sum + p.amount, 0);

    assert.equal(totalSold, 80000);
    assert.equal(paid, 80000);
    assert.equal(Math.max(totalSold - paid, 0), 0, 'debt cleared');
  });
});

describe('a part-paid sale', () => {
  beforeEach(clearCounter);

  it('records what was handed over and owes the rest', async () => {
    const { itemId, clientId } = await seed();

    await client.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-04',
      paidAtSale: 30000,
      items: [{ itemId, qty: 10, price: 8000 }],
    });

    const snapshot = await client.get('/api/wholesale');
    const recorded = snapshot.body.sales[0];

    assert.equal(saleTotal(recorded), 80000);
    assert.equal(recorded.paidAtSale, 30000);
    assert.equal(saleTotal(recorded) - recorded.paidAtSale, 50000);

    // The till payment is reported on the sale, not in the payments list, so
    // that a client total adding both cannot count it twice.
    assert.equal(snapshot.body.payments.length, 0);
  });
});

describe('a sale of stock that is not there', () => {
  beforeEach(clearCounter);

  it('is refused rather than driving the balance negative', async () => {
    const { itemId, clientId } = await seed();

    const sale = await client.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-04',
      paidAtSale: 0,
      items: [{ itemId, qty: 500, price: 8000 }],
    });

    assert.ok(sale.status >= 400, `expected a refusal, got ${sale.status}`);

    const snapshot = await client.get('/api/wholesale');
    assert.equal(snapshot.body.items[0].quantity, 100);
    assert.equal(snapshot.body.sales.length, 0);
  });
});

describe('the counter defaults', () => {
  beforeEach(clearCounter);

  it('creates one warehouse and one supplier, and reuses them', async () => {
    // The screens capture neither, but every document needs both. They are
    // resolved once on first use -- so a second sale must not mint a second set.
    const { itemId, clientId } = await seed();
    await client.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-04',
      paidAtSale: 0,
      items: [{ itemId, qty: 1, price: 8000 }],
    });
    await client.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 1, price: 8000 }],
    });

    const warehouses = await query<{ count: string }>(
      'SELECT count(*)::text AS count FROM warehouses',
    );
    const suppliers = await query<{ count: string }>(
      'SELECT count(*)::text AS count FROM suppliers',
    );

    assert.equal(warehouses.rows[0]?.count, '1');
    assert.equal(suppliers.rows[0]?.count, '1');
    assert.ok(adminId.length > 0);
  });
});
