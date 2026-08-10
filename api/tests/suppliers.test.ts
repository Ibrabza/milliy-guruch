import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type TestAgent from 'supertest/lib/agent.js';

import { query } from '../src/db/pool.ts';
import { closeDatabase, createTestUser, loginAs, resetDatabase } from './helpers.ts';

after(closeDatabase);

/**
 * The supplier side of the counter.
 *
 * The arithmetic under test is one sentence — what we owe a supplier is the
 * total of their deliveries minus the total we have paid them — and every case
 * below is a way that sentence can go wrong: a delivery paid for on arrival
 * counted twice, a withdrawn delivery still being charged for, a payment landing
 * on the wrong balance after a correction.
 *
 * It is deliberately the mirror of the client side, and where the two differ
 * the difference is called out in the test name.
 */

let root: TestAgent;
let clerk: TestAgent;

interface Fixture {
  itemId: string;
  supplierId: string;
}

async function seed(): Promise<Fixture> {
  const type = await root.post('/api/wholesale/item-types').send({ name: 'Крупы' });
  const item = await root
    .post('/api/wholesale/items')
    .send({ name: 'Рис', typeId: type.body.itemType.id, unit: 'кг' });
  const supplier = await root
    .post('/api/wholesale/suppliers')
    .send({ name: 'Агро Импорт', phone: '+998901112233' });

  return { itemId: item.body.item.id, supplierId: supplier.body.supplier.id };
}

async function clearCounter(): Promise<void> {
  await query('ALTER TABLE stock_movements DISABLE TRIGGER USER');
  try {
    await query('DELETE FROM supplier_payments');
    await query('DELETE FROM customer_payments');
    await query('DELETE FROM stock_balances');
    await query('DELETE FROM stock_movements');
    await query('DELETE FROM shipment_lines');
    await query('DELETE FROM shipments');
    await query('DELETE FROM sales_order_lines');
    await query('DELETE FROM sales_orders');
    await query('DELETE FROM goods_receipt_lines');
    await query('DELETE FROM goods_receipts');
    await query('DELETE FROM inventory_adjustment_lines');
    await query('DELETE FROM inventory_adjustments');
    await query('DELETE FROM products');
    await query('DELETE FROM product_categories');
    await query('DELETE FROM customers');
    await query('DELETE FROM suppliers');
  } finally {
    await query('ALTER TABLE stock_movements ENABLE TRIGGER USER');
  }
}

/** The supplier page, as the client reads it. */
async function suppliers(agent: TestAgent = root) {
  const response = await agent.get('/api/wholesale/suppliers');
  assert.equal(response.status, 200, response.text);
  return response.body;
}

async function one(supplierId: string) {
  const body = await suppliers();
  const found = body.suppliers.find((s: { id: string }) => s.id === supplierId);
  assert.ok(found, `supplier ${supplierId} should be listed`);
  return found;
}

before(async () => {
  await resetDatabase();
  root = await loginAs(await createTestUser({ email: 'root@sup.test', role: 'root_admin' }));
  clerk = await loginAs(await createTestUser({ email: 'clerk@sup.test', role: 'accountant' }));
});

describe('attaching a supplier to a delivery', () => {
  beforeEach(clearCounter);

  it('books the delivery against them and reports what is owed', async () => {
    const { itemId, supplierId } = await seed();

    const income = await root
      .post('/api/wholesale/incomes')
      .send({ itemId, qty: 100, price: 8000, date: '2026-08-04', supplierId });

    assert.equal(income.status, 201, income.text);
    assert.equal(income.body.income.supplierId, supplierId);
    assert.equal(income.body.income.paidAtIncome, 0, 'nothing was handed over');

    const supplier = await one(supplierId);
    assert.equal(supplier.totalToPay, 800_000, '100 × 8000');
    assert.equal(supplier.totalPaid, 0);
    assert.equal(supplier.balance, 800_000, 'the whole delivery is outstanding');
  });

  it('records what was paid on arrival and owes the rest', async () => {
    const { itemId, supplierId } = await seed();

    const income = await root.post('/api/wholesale/incomes').send({
      itemId,
      qty: 100,
      price: 8000,
      date: '2026-08-04',
      supplierId,
      paidAtIncome: 300_000,
    });

    assert.equal(income.body.income.paidAtIncome, 300_000);

    const supplier = await one(supplierId);
    assert.equal(supplier.totalToPay, 800_000);
    assert.equal(supplier.totalPaid, 300_000);
    assert.equal(supplier.balance, 500_000);
  });

  it('does not double count money paid on arrival', async () => {
    const { itemId, supplierId } = await seed();
    await root.post('/api/wholesale/incomes').send({
      itemId, qty: 10, price: 1000, date: '2026-08-04', supplierId, paidAtIncome: 4000,
    });

    // It is the delivery's paidAtIncome...
    const snapshot = await root.get('/api/wholesale');
    assert.equal(snapshot.body.incomes[0].paidAtIncome, 4000);
    // ...and deliberately *not* also a standalone payment, or every total that
    // adds the two together would be wrong. Same rule as a sale's till payment.
    assert.equal(snapshot.body.supplierPayments.length, 0);

    assert.equal((await one(supplierId)).totalPaid, 4000, 'counted exactly once');
  });

  it('falls back to the default supplier when none is named', async () => {
    const { itemId } = await seed();

    const income = await root
      .post('/api/wholesale/incomes')
      .send({ itemId, qty: 5, price: 1000, date: '2026-08-04' });

    assert.equal(income.status, 201, 'the old request shape still works');
    assert.ok(income.body.income.supplierId, 'a supplier is still resolved');
  });

  it('refuses a delivery naming a supplier that does not exist', async () => {
    const { itemId } = await seed();

    const income = await root
      .post('/api/wholesale/incomes')
      .send({ itemId, qty: 5, price: 1000, date: '2026-08-04', supplierId: '999999' });

    assert.equal(income.status, 400, 'better than silently booking it to the default');
  });
});

describe('paying a supplier', () => {
  beforeEach(clearCounter);

  it('settles the balance and appears in the payment list', async () => {
    const { itemId, supplierId } = await seed();
    await root
      .post('/api/wholesale/incomes')
      .send({ itemId, qty: 100, price: 8000, date: '2026-08-04', supplierId });

    const payment = await root
      .post('/api/wholesale/supplier-payments')
      .send({ supplierId, amount: 800_000, date: '2026-08-06' });

    assert.equal(payment.status, 201, payment.text);

    const supplier = await one(supplierId);
    assert.equal(supplier.totalPaid, 800_000);
    assert.equal(supplier.balance, 0, 'the debt is cleared');

    const snapshot = await root.get('/api/wholesale');
    assert.equal(snapshot.body.supplierPayments.length, 1);
  });

  it('goes negative when the supplier is overpaid, rather than clamping', async () => {
    const { itemId, supplierId } = await seed();
    await root
      .post('/api/wholesale/incomes')
      .send({ itemId, qty: 10, price: 1000, date: '2026-08-04', supplierId });

    await root
      .post('/api/wholesale/supplier-payments')
      .send({ supplierId, amount: 15_000, date: '2026-08-06' });

    assert.equal((await one(supplierId)).balance, -5000, 'they owe us 5000');
  });

  it('refuses a payment to a supplier that does not exist', async () => {
    await seed();
    const response = await root
      .post('/api/wholesale/supplier-payments')
      .send({ supplierId: '999999', amount: 1000, date: '2026-08-06' });

    assert.equal(response.status, 404);
  });

  it('refuses a zero or negative amount', async () => {
    const { supplierId } = await seed();
    for (const amount of [0, -100]) {
      const response = await root
        .post('/api/wholesale/supplier-payments')
        .send({ supplierId, amount, date: '2026-08-06' });
      assert.equal(response.status, 400, `amount ${amount} should be rejected`);
    }
  });
});

describe('the summary across all suppliers', () => {
  beforeEach(clearCounter);

  it('totals what is owed and what has been paid', async () => {
    const { itemId, supplierId } = await seed();
    const second = await root
      .post('/api/wholesale/suppliers')
      .send({ name: 'Бета Трейд', phone: '+998907778899' });

    await root.post('/api/wholesale/incomes').send({
      itemId, qty: 100, price: 8000, date: '2026-08-04', supplierId, paidAtIncome: 300_000,
    });
    await root.post('/api/wholesale/incomes').send({
      itemId, qty: 50, price: 6000, date: '2026-08-05', supplierId: second.body.supplier.id,
    });
    await root
      .post('/api/wholesale/supplier-payments')
      .send({ supplierId: second.body.supplier.id, amount: 100_000, date: '2026-08-06' });

    const body = await suppliers();

    assert.equal(body.totals.totalToPay, 1_100_000, '800000 + 300000');
    assert.equal(body.totals.totalPaid, 400_000, '300000 + 100000');
    assert.equal(body.totals.balance, 700_000);

    // And the per-supplier rows add up to it, which is the property that
    // matters -- a summary that disagrees with the list it summarises is worse
    // than no summary.
    const sum = (key: string) =>
      body.suppliers.reduce((t: number, s: Record<string, number>) => t + (s[key] ?? 0), 0);
    assert.equal(sum('totalToPay'), body.totals.totalToPay);
    assert.equal(sum('totalPaid'), body.totals.totalPaid);
    assert.equal(sum('balance'), body.totals.balance);
  });

  it('lists a supplier with no history at zero rather than omitting them', async () => {
    const { supplierId } = await seed();

    const supplier = await one(supplierId);
    assert.deepEqual(
      { totalToPay: supplier.totalToPay, totalPaid: supplier.totalPaid, balance: supplier.balance },
      { totalToPay: 0, totalPaid: 0, balance: 0 },
    );
  });
});

describe('one supplier in detail', () => {
  beforeEach(clearCounter);

  it('returns their deliveries and their payments, and nobody else\'s', async () => {
    const { itemId, supplierId } = await seed();
    const other = await root
      .post('/api/wholesale/suppliers')
      .send({ name: 'Не тот', phone: '+998900000000' });

    await root.post('/api/wholesale/incomes').send({
      itemId, qty: 10, price: 1000, date: '2026-08-04', supplierId, paidAtIncome: 4000,
    });
    await root.post('/api/wholesale/incomes').send({
      itemId, qty: 99, price: 500, date: '2026-08-04', supplierId: other.body.supplier.id,
    });
    await root
      .post('/api/wholesale/supplier-payments')
      .send({ supplierId, amount: 2000, date: '2026-08-06' });

    const response = await root.get(`/api/wholesale/suppliers/${supplierId}`);

    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.supplier.totalToPay, 10_000);
    assert.equal(response.body.supplier.totalPaid, 6000, '4000 on arrival + 2000 since');
    assert.equal(response.body.supplier.balance, 4000);

    assert.equal(response.body.incomes.length, 1, "only this supplier's deliveries");
    assert.equal(response.body.payments.length, 2, 'both kinds of payment appear here');

    // The client renders the two differently, so it must be able to tell them
    // apart without guessing from the amount.
    const attached = response.body.payments.filter((p: { incomeId: string | null }) => p.incomeId);
    assert.equal(attached.length, 1, 'one payment names the delivery it settled');
  });

  it('is 404 for a supplier that does not exist', async () => {
    await seed();
    assert.equal((await root.get('/api/wholesale/suppliers/999999')).status, 404);
  });
});

describe('corrections on the supplier side', () => {
  beforeEach(clearCounter);

  it('stops charging for a delivery that was withdrawn', async () => {
    const { itemId, supplierId } = await seed();
    await root
      .post('/api/wholesale/incomes')
      .send({ itemId, qty: 100, price: 8000, date: '2026-08-04', supplierId });

    assert.equal((await one(supplierId)).totalToPay, 800_000);

    const income = (await root.get('/api/wholesale')).body.incomes[0];
    assert.equal((await root.delete(`/api/wholesale/incomes/${income.id}`)).status, 200);

    const supplier = await one(supplierId);
    assert.equal(supplier.totalToPay, 0, 'goods the system says never arrived are not owed for');
    assert.equal(supplier.balance, 0);
  });

  it('takes the money paid on arrival back with the withdrawn delivery', async () => {
    const { itemId, supplierId } = await seed();
    await root.post('/api/wholesale/incomes').send({
      itemId, qty: 10, price: 1000, date: '2026-08-04', supplierId, paidAtIncome: 4000,
    });

    const income = (await root.get('/api/wholesale')).body.incomes[0];
    await root.delete(`/api/wholesale/incomes/${income.id}`);

    const supplier = await one(supplierId);
    assert.equal(supplier.totalPaid, 0, 'the payment belonged to the delivery');
    assert.equal(supplier.totalToPay, 0);
  });

  it('re-points a delivery at another supplier, moving the money with it', async () => {
    const { itemId, supplierId } = await seed();
    const other = await root
      .post('/api/wholesale/suppliers')
      .send({ name: 'Правильный', phone: '+998901234567' });

    await root.post('/api/wholesale/incomes').send({
      itemId, qty: 10, price: 1000, date: '2026-08-04', supplierId, paidAtIncome: 4000,
    });

    const income = (await root.get('/api/wholesale')).body.incomes[0];
    const patched = await root
      .patch(`/api/wholesale/incomes/${income.id}`)
      .send({ supplierId: other.body.supplier.id });

    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.body.income.supplierId, other.body.supplier.id);

    const wrong = await one(supplierId);
    assert.equal(wrong.totalToPay, 0, 'the delivery left the wrong supplier');
    assert.equal(wrong.totalPaid, 0, 'and so did the cash');

    const right = await one(other.body.supplier.id);
    assert.equal(right.totalToPay, 10_000);
    assert.equal(right.totalPaid, 4000);
  });

  it('follows a corrected quantity through to what is owed', async () => {
    const { itemId, supplierId } = await seed();
    await root
      .post('/api/wholesale/incomes')
      .send({ itemId, qty: 100, price: 8000, date: '2026-08-04', supplierId });

    const income = (await root.get('/api/wholesale')).body.incomes[0];
    await root.patch(`/api/wholesale/incomes/${income.id}`).send({ qty: 60 });

    assert.equal((await one(supplierId)).totalToPay, 480_000, '60 × 8000');
  });

  it('changes what was paid on arrival through the delivery', async () => {
    const { itemId, supplierId } = await seed();
    await root.post('/api/wholesale/incomes').send({
      itemId, qty: 10, price: 1000, date: '2026-08-04', supplierId, paidAtIncome: 4000,
    });

    const income = (await root.get('/api/wholesale')).body.incomes[0];
    const patched = await root
      .patch(`/api/wholesale/incomes/${income.id}`)
      .send({ paidAtIncome: 9000 });

    assert.equal(patched.body.income.paidAtIncome, 9000);
    assert.equal((await one(supplierId)).totalPaid, 9000);
  });

  it('refuses to edit a paid-on-arrival payment from the payments endpoint', async () => {
    const { itemId, supplierId } = await seed();
    await root.post('/api/wholesale/incomes').send({
      itemId, qty: 10, price: 1000, date: '2026-08-04', supplierId, paidAtIncome: 4000,
    });

    const { rows } = await query<{ id: string }>(
      `SELECT id FROM supplier_payments WHERE goods_receipt_id IS NOT NULL`,
    );
    const attachedId = rows[0]?.id ?? '0';

    assert.equal(
      (await root.patch(`/api/wholesale/supplier-payments/${attachedId}`).send({ amount: 1 }))
        .status,
      409,
    );
    assert.equal(
      (await root.delete(`/api/wholesale/supplier-payments/${attachedId}`)).status,
      409,
    );
  });
});

describe('managing suppliers', () => {
  beforeEach(clearCounter);

  it('creates one with a generated code, since the counter asks for none', async () => {
    const created = await root
      .post('/api/wholesale/suppliers')
      .send({ name: 'Новый', phone: '+998901111111' });

    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.supplier.name, 'Новый');

    const { rows } = await query<{ code: string }>(
      `SELECT code FROM suppliers WHERE id = $1`,
      [created.body.supplier.id],
    );
    assert.match(rows[0]?.code ?? '', /^SUP-\d+$/, 'a printable identifier was generated');
  });

  it('renames one', async () => {
    const { supplierId } = await seed();

    const response = await root
      .patch(`/api/wholesale/suppliers/${supplierId}`)
      .send({ name: 'Агро Импорт ООО', phone: '+998909999999' });

    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.supplier.name, 'Агро Импорт ООО');
    assert.equal((await one(supplierId)).name, 'Агро Импорт ООО');
  });

  it('retires one that has deliveries rather than destroying it', async () => {
    const { itemId, supplierId } = await seed();
    await root
      .post('/api/wholesale/incomes')
      .send({ itemId, qty: 10, price: 1000, date: '2026-08-04', supplierId });

    assert.equal((await root.delete(`/api/wholesale/suppliers/${supplierId}`)).status, 204);

    const body = await suppliers();
    assert.equal(
      body.suppliers.find((s: { id: string }) => s.id === supplierId),
      undefined,
      'they leave the list',
    );

    const { rows } = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM suppliers WHERE id = $1`,
      [supplierId],
    );
    assert.equal(rows[0]?.n, '1', 'the row survives so their receipts still resolve');
  });

  it('lets an accountant record deliveries and payments but not edit them', async () => {
    const { itemId, supplierId } = await seed();

    assert.equal(
      (
        await clerk
          .post('/api/wholesale/incomes')
          .send({ itemId, qty: 5, price: 1000, date: '2026-08-04', supplierId, paidAtIncome: 500 })
      ).status,
      201,
      'recording a delivery is the day job',
    );
    assert.equal(
      (
        await clerk
          .post('/api/wholesale/supplier-payments')
          .send({ supplierId, amount: 1000, date: '2026-08-06' })
      ).status,
      201,
      'so is paying a supplier',
    );
    assert.equal((await clerk.get('/api/wholesale/suppliers')).status, 200, 'and reading totals');

    assert.equal(
      (await clerk.patch(`/api/wholesale/suppliers/${supplierId}`).send({ name: 'X' })).status,
      403,
    );
    assert.equal((await clerk.delete(`/api/wholesale/suppliers/${supplierId}`)).status, 403);
  });
});
