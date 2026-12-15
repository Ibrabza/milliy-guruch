import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type TestAgent from 'supertest/lib/agent.js';

import { closeDatabase, createTestUser, loginAs, resetDatabase } from './helpers.ts';

/**
 * Purchase prices reach admins (root permission) only. Everyone else gets 0
 * in their place, in every response, while selling prices stay as they are.
 */

after(closeDatabase);

let root: TestAgent;
let accountant: TestAgent;
let adminWithoutRoot: TestAgent;
const ids = { item: '', supplier: '', client: '' };

before(async () => {
  await resetDatabase();
  root = await loginAs(await createTestUser({ email: 'root@cost.test', role: 'root_admin' }));
  accountant = await loginAs(await createTestUser({ email: 'acc@cost.test', role: 'accountant' }));
  adminWithoutRoot = await loginAs(
    await createTestUser({ email: 'noroot@cost.test', role: 'root_admin', isRoot: false }),
  );

  const type = await root.post('/api/wholesale/item-types').send({ name: 'Рис' });
  const item = await root
    .post('/api/wholesale/items')
    .send({ name: 'Девзира', typeId: type.body.itemType.id, unit: 'кг' });
  ids.item = item.body.item.id;
  const supplier = await root.post('/api/wholesale/suppliers').send({ name: 'Хорезм', phone: '1' });
  ids.supplier = supplier.body.supplier.id;
  const income = await root.post('/api/wholesale/incomes').send({
    itemId: ids.item,
    qty: 100,
    price: 12000,
    date: '2026-03-01',
    supplierId: ids.supplier,
    paidAtIncome: 500000,
  });
  assert.equal(income.status, 201, income.text);
  const client = await root.post('/api/wholesale/clients').send({ name: 'Самарканд', phone: '2' });
  ids.client = client.body.client.id;
});

describe('purchase prices', () => {
  it('reach an admin with the root permission', async () => {
    const snapshot = await root.get('/api/wholesale');
    assert.equal(snapshot.body.items[0].price, 12000);
    assert.equal(snapshot.body.incomes[0].price, 12000);
    assert.equal(snapshot.body.incomes[0].paidAtIncome, 500000);
    const balances = await root.get('/api/wholesale/suppliers');
    assert.equal(balances.body.totals.totalToPay, 1200000);
    assert.equal(balances.body.totals.balance, 700000);
  });

  it('leave client balances alone for an accountant', async () => {
    const balances = await accountant.get('/api/wholesale/clients/balances');
    assert.equal(balances.status, 200, balances.text);
    assert.ok('debt' in balances.body.totals);
  });

  for (const [who, agent] of [
    ['an accountant', () => accountant],
    ['an administrator without the root permission', () => adminWithoutRoot],
  ] as const) {
    it(`are 0 in the snapshot for ${who}`, async () => {
      const snapshot = await agent().get('/api/wholesale');
      assert.equal(snapshot.status, 200);
      assert.equal(snapshot.body.items[0].price, 0);
      assert.equal(snapshot.body.incomes[0].price, 0);
      assert.equal(snapshot.body.incomes[0].paidAtIncome, 0);
      // Everything else about the delivery is still there.
      assert.equal(snapshot.body.incomes[0].qty, 100);
    });

    it(`are 0 in a supplier's deliveries and totals for ${who}`, async () => {
      const detail = await agent().get(`/api/wholesale/suppliers/${ids.supplier}`);
      assert.equal(detail.status, 200, detail.text);
      assert.equal(detail.body.incomes[0].price, 0);
      assert.equal(detail.body.supplier.totalToPay, 0);
      assert.equal(detail.body.supplier.totalPaid, 0);
      assert.equal(detail.body.supplier.balance, 0);
    });

    it(`are 0 in the supplier balances and their totals for ${who}`, async () => {
      const balances = await agent().get('/api/wholesale/suppliers');
      assert.equal(balances.status, 200, balances.text);
      for (const row of [...balances.body.suppliers, balances.body.totals]) {
        assert.deepEqual([row.totalToPay, row.totalPaid, row.balance], [0, 0, 0]);
      }
    });
  }

  it('are 0 in the items a sale returns, while the selling price is kept', async () => {
    const sale = await accountant.post('/api/wholesale/sales').send({
      clientId: ids.client,
      date: '2026-03-02',
      paidAtSale: 0,
      items: [{ itemId: ids.item, qty: 10, price: 15000 }],
    });
    assert.equal(sale.status, 201, sale.text);
    assert.equal(sale.body.sale.items[0].price, 15000);
    assert.equal(sale.body.items[0].price, 0);
  });

  it('are 0 in the product catalogue for an accountant', async () => {
    const products = await accountant.get('/api/products');
    assert.equal(products.status, 200, products.text);
    for (const product of products.body.data) {
      assert.equal(Number(product.base_price), 0);
      assert.equal(Number(product.default_cost), 0);
    }
  });
});
