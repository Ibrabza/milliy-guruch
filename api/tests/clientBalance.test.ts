import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type TestAgent from 'supertest/lib/agent.js';

import { query } from '../src/db/pool.ts';
import { clientBalanceOf } from '../src/domain/clientBalance.ts';
import { closeDatabase, createTestUser, loginAs, resetDatabase } from './helpers.ts';

after(closeDatabase);

/**
 * Предоплата — a client who has paid in advance.
 *
 * The arithmetic produces one signed figure and the interesting question is how
 * to report it. A negative debt reads as a bug; flooring it at zero loses the
 * client's money from every screen. Two fields, exactly one of them non-zero,
 * is what a person would write down — and the invariant these tests exist to
 * hold.
 */

let client: TestAgent;

before(async () => {
  await resetDatabase();
  client = await loginAs(await createTestUser({ email: 'root@bal.test', role: 'root_admin' }));
});

beforeEach(async () => {
  await query('ALTER TABLE stock_movements DISABLE TRIGGER USER');
  try {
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
});

async function balances() {
  const response = await client.get('/api/wholesale/clients/balances');
  assert.equal(response.status, 200, response.text);
  return response.body;
}

/** A stocked item and a client, so a sale can be rung up. */
async function seed(): Promise<{ itemId: string; clientId: string }> {
  const type = await client.post('/api/wholesale/item-types').send({ name: 'Крупы' });
  const item = await client
    .post('/api/wholesale/items')
    .send({ name: 'Рис', typeId: type.body.itemType.id, unit: 'кг' });
  await client
    .post('/api/wholesale/incomes')
    .send({ itemId: item.body.item.id, qty: 1000, price: 1000, date: '2026-07-01' });
  const buyer = await client
    .post('/api/wholesale/clients')
    .send({ name: 'Джавлон', phone: '+998901234567' });

  return { itemId: item.body.item.id, clientId: buyer.body.client.id };
}

describe('splitting a balance into debt and предоплата', () => {
  const base = { openingTradeTotal: 0, openingPaid: 0, sold: 0, paid: 0 };

  it('reports a debt when more was billed than paid', () => {
    const b = clientBalanceOf({ ...base, sold: 1_000_000, paid: 400_000 });
    assert.equal(b.debt, 600_000);
    assert.equal(b.prepayment, 0);
  });

  it('reports предоплата when more was paid than billed', () => {
    const b = clientBalanceOf({ ...base, sold: 1_000_000, paid: 1_500_000 });
    assert.equal(b.debt, 0, 'never a negative debt');
    assert.equal(b.prepayment, 500_000);
  });

  it('reports neither when the client is square', () => {
    const b = clientBalanceOf({ ...base, sold: 1_000_000, paid: 1_000_000 });
    assert.equal(b.debt, 0);
    assert.equal(b.prepayment, 0);
  });

  it('never has both non-zero, whatever the inputs', () => {
    const values = [0, 1, 999, 1_000_000];
    for (const sold of values) {
      for (const paid of values) {
        for (const openingTradeTotal of values) {
          for (const openingPaid of values) {
            const b = clientBalanceOf({ sold, paid, openingTradeTotal, openingPaid });
            assert.ok(b.debt >= 0 && b.prepayment >= 0, 'neither is ever negative');
            assert.ok(
              b.debt === 0 || b.prepayment === 0,
              `both non-zero for ${JSON.stringify({ sold, paid, openingTradeTotal, openingPaid })}`,
            );
          }
        }
      }
    }
  });

  it('counts the imported opening figures', () => {
    const b = clientBalanceOf({
      openingTradeTotal: 200_000,
      openingPaid: 900_000,
      sold: 0,
      paid: 0,
    });
    assert.equal(b.prepayment, 700_000, 'a client who arrived already in credit');
  });

  it('does not announce a prepayment of nothing from rounding', () => {
    // numeric(18,2) arithmetic can land a hair below zero for a client who is
    // exactly square. Reading the sign off the rounded figure keeps that from
    // becoming "предоплата: 0".
    const b = clientBalanceOf({ ...base, sold: 1000, paid: 1000.004 });
    assert.equal(b.prepayment, 0);
    assert.equal(b.debt, 0);
  });
});

describe('the client balances endpoint', () => {
  it('reports a client who has paid ahead as предоплата, not a negative debt', async () => {
    const { itemId, clientId } = await seed();

    await client.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-01',
      paidAtSale: 0,
      items: [{ itemId, qty: 10, price: 10_000 }],
    });
    await client
      .post('/api/wholesale/payments')
      .send({ clientId, amount: 250_000, date: '2026-08-05' });

    const body = await balances();
    const row = body.clients[0];

    assert.equal(row.totalTrade, 100_000);
    assert.equal(row.totalPaid, 250_000);
    assert.equal(row.debt, 0);
    assert.equal(row.prepayment, 150_000);
  });

  it('reports an ordinary debtor as a debt', async () => {
    const { itemId, clientId } = await seed();

    await client.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-01',
      paidAtSale: 40_000,
      items: [{ itemId, qty: 10, price: 10_000 }],
    });

    const row = (await balances()).clients[0];
    assert.equal(row.debt, 60_000);
    assert.equal(row.prepayment, 0);
  });

  it('includes the opening figures an import wrote', async () => {
    const { clientId } = await seed();
    await query(
      `UPDATE customers SET opening_trade_total = 500000, opening_paid = 900000 WHERE id = $1`,
      [clientId],
    );

    const row = (await balances()).clients[0];
    assert.equal(row.totalTrade, 500_000);
    assert.equal(row.totalPaid, 900_000);
    assert.equal(row.prepayment, 400_000, 'imported credit shows up as предоплата');
  });

  it('sums debt and предоплата separately across clients', async () => {
    const { itemId, clientId } = await seed();
    const other = await client
      .post('/api/wholesale/clients')
      .send({ name: 'Азиз', phone: '+998900000000' });

    // One owes 100 000; the other is 300 000 in credit.
    await client.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-01',
      paidAtSale: 0,
      items: [{ itemId, qty: 10, price: 10_000 }],
    });
    await client
      .post('/api/wholesale/payments')
      .send({ clientId: other.body.client.id, amount: 300_000, date: '2026-08-05' });

    const body = await balances();

    assert.equal(body.totals.debt, 100_000);
    assert.equal(body.totals.prepayment, 300_000);
    assert.notEqual(
      body.totals.debt,
      0,
      "one client's credit must not cancel another's debt in the totals",
    );
  });

  it('lists a client with no history at zero rather than omitting them', async () => {
    await seed();
    const row = (await balances()).clients[0];
    assert.deepEqual(
      { debt: row.debt, prepayment: row.prepayment, totalTrade: row.totalTrade },
      { debt: 0, prepayment: 0, totalTrade: 0 },
    );
  });

  it('excludes retired clients', async () => {
    const { clientId } = await seed();
    assert.equal((await client.delete(`/api/wholesale/clients/${clientId}`)).status, 204);
    assert.equal((await balances()).clients.length, 0);
  });

  it('is open to anyone signed in', async () => {
    const clerk = await loginAs(
      await createTestUser({ email: 'clerk@bal.test', role: 'accountant' }),
    );
    assert.equal((await clerk.get('/api/wholesale/clients/balances')).status, 200);
  });
});
