import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import type TestAgent from 'supertest/lib/agent.js';

import { closeDatabase, createTestUser, loginAs, resetDatabase } from './helpers.ts';

after(closeDatabase);

/**
 * A sale whose item (and client) were deleted afterwards must still be
 * deletable. It used to 500: deleting a sale puts its goods back on the shelf,
 * and the stock ledger refuses to move a retired product, so the whole delete
 * was rolled back with "Product N has been deleted and cannot take part in
 * stock movements". Found on production, 2026-12-16.
 */

let client: TestAgent;

before(async () => {
  await resetDatabase();
  const admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
  client = await loginAs(admin);
});

async function saleOfDeletedItem(): Promise<{ saleId: string; itemId: string }> {
  const type = await client.post('/api/wholesale/item-types').send({ name: 'Зерно' });
  const item = await client
    .post('/api/wholesale/items')
    .send({ name: 'Рис', typeId: type.body.itemType.id, unit: 'кг' });
  const itemId: string = item.body.item.id;
  await client
    .post('/api/wholesale/incomes')
    .send({ itemId, qty: 1000, price: 12000, date: '2026-12-16' });
  const customer = await client
    .post('/api/wholesale/clients')
    .send({ name: 'Клиент', phone: '+998901234567' });
  const sale = await client.post('/api/wholesale/sales').send({
    clientId: customer.body.client.id,
    date: '2026-12-16',
    paidAtSale: 0,
    items: [{ itemId, qty: 500, price: 13000 }],
  });
  assert.equal(sale.status, 201);

  assert.equal((await client.delete(`/api/wholesale/items/${itemId}`)).status, 204);
  assert.equal(
    (await client.delete(`/api/wholesale/clients/${customer.body.client.id}`)).status,
    204,
  );
  return { saleId: sale.body.sale.id, itemId };
}

it('deletes a sale whose item and client were deleted afterwards', async () => {
  const { saleId } = await saleOfDeletedItem();

  const response = await client.delete(`/api/wholesale/sales/${saleId}`);
  assert.equal(response.status, 200, JSON.stringify(response.body));

  const snapshot = await client.get('/api/wholesale');
  assert.equal(
    snapshot.body.sales.some((sale: { id: string }) => sale.id === saleId),
    false,
  );
});
