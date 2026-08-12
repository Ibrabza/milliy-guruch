import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type TestAgent from 'supertest/lib/agent.js';

import { query } from '../src/db/pool.ts';
import { createUser } from '../src/services/userService.ts';
import { closeDatabase, countSessions, createTestUser, loginAs, resetDatabase } from './helpers.ts';

after(closeDatabase);

/**
 * The root permission, end to end.
 *
 * Two things are being proved here and they are worth keeping apart.
 *
 * The first is the gate: who may edit or delete a record that already exists.
 * That is the easy half -- a middleware and a column -- and the tests for it
 * are mostly status codes.
 *
 * The second is what happens when the gate opens, and it is the half worth
 * writing tests for. `stock_movements` is append-only and defends itself, and
 * documents that have produced movements refuse to be deleted. So "delete this
 * sale" cannot mean what it looks like it means: what it actually does is post
 * a compensating inventory_adjustment and stop listing the order. The tests
 * below assert both halves of that -- the counter's view changes, *and* the
 * ledger still has every row it ever had.
 */

let root: TestAgent;
let admin: TestAgent;
let accountant: TestAgent;
let rootUserId: string;

interface Fixture {
  typeId: string;
  itemId: string;
  clientId: string;
}

async function seed(): Promise<Fixture> {
  const type = await root.post('/api/wholesale/item-types').send({ name: 'Фрукты' });
  const item = await root
    .post('/api/wholesale/items')
    .send({ name: 'Яблоки', typeId: type.body.itemType.id, unit: 'кг' });

  await root
    .post('/api/wholesale/incomes')
    .send({ itemId: item.body.item.id, qty: 100, price: 8000, date: '2026-08-04' });

  const client = await root
    .post('/api/wholesale/clients')
    .send({ name: 'Джавлон', phone: '+998901234567' });

  return {
    typeId: type.body.itemType.id,
    itemId: item.body.item.id,
    clientId: client.body.client.id,
  };
}

/** The counter's data, cleared between cases exactly as the wholesale suite does. */
async function clearCounter(): Promise<void> {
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
    await query('DELETE FROM inventory_adjustment_lines');
    await query('DELETE FROM inventory_adjustments');
    await query('DELETE FROM products');
    await query('DELETE FROM product_categories');
    await query('DELETE FROM customers');
  } finally {
    await query('ALTER TABLE stock_movements ENABLE TRIGGER USER');
  }
}

async function count(table: string): Promise<number> {
  const { rows } = await query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`);
  return Number(rows[0]?.n ?? '0');
}

async function snapshot(agent: TestAgent) {
  const response = await agent.get('/api/wholesale');
  assert.equal(response.status, 200);
  return response.body;
}

before(async () => {
  await resetDatabase();

  const rootUser = await createTestUser({ email: 'root@example.com', role: 'root_admin' });
  rootUserId = rootUser.id;
  root = await loginAs(rootUser);

  // A root_admin *without* the permission. This is the account that proves the
  // column is doing work rather than shadowing the role.
  admin = await loginAs(
    await createTestUser({ email: 'admin@example.com', role: 'root_admin', isRoot: false }),
  );

  accountant = await loginAs(
    await createTestUser({ email: 'clerk@example.com', role: 'accountant' }),
  );
});

describe('the permission on the users table', () => {
  it('is reported to the client on /auth/me', async () => {
    const asRoot = await root.get('/api/auth/me');
    assert.equal(asRoot.body.user.is_root, true);
    assert.equal(asRoot.body.user.role, 'root_admin');

    const asAdmin = await admin.get('/api/auth/me');
    assert.equal(asAdmin.body.user.is_root, false, 'an admin without it must say so');

    const asClerk = await accountant.get('/api/auth/me');
    assert.equal(asClerk.body.user.is_root, false);
  });

  it('never leaks the password hash alongside it', async () => {
    const response = await root.get('/api/auth/me');
    assert.equal(response.body.user.password_hash, undefined);
  });

  /**
   * Creation is a CLI operation now (scripts/create-user.ts), so these go
   * through the service the CLI calls rather than an endpoint. The rules are
   * unchanged; only the door is.
   */
  it('defaults from the role when a user is created', async () => {
    const admin = await createUser({
      email: 'defaults@example.com',
      full_name: 'Defaults',
      password: 'correct-horse-battery-staple',
      role: 'root_admin',
    });
    assert.equal(admin.is_root, true);

    const clerk = await createUser({
      email: 'clerk-defaults@example.com',
      full_name: 'Clerk',
      password: 'correct-horse-battery-staple',
      role: 'accountant',
    });
    assert.equal(clerk.is_root, false);
  });

  it('can be withheld from a new administrator', async () => {
    const created = await createUser({
      email: 'limited@example.com',
      full_name: 'Limited',
      password: 'correct-horse-battery-staple',
      role: 'root_admin',
      is_root: false,
    });

    assert.equal(created.is_root, false);
  });

  it('cannot be granted to an accountant', async () => {
    await assert.rejects(
      createUser({
        email: 'impossible@example.com',
        full_name: 'Impossible',
        password: 'correct-horse-battery-staple',
        role: 'accountant',
        is_root: true,
      }),
      /root_admin/,
    );
  });

  it('cannot be created over the API at all', async () => {
    const response = await root.post('/api/users').send({
      email: 'via-http@example.com',
      full_name: 'Nope',
      password: 'correct-horse-battery-staple',
      role: 'root_admin',
    });

    assert.equal(response.status, 403, 'accounts are minted on the server, not over HTTP');
  });

  it('is granted and revoked by PATCH, and revocation ends their sessions', async () => {
    const target = await createTestUser({ email: 'target@example.com', role: 'root_admin' });
    const targetAgent = await loginAs(target);

    assert.equal((await targetAgent.get('/api/auth/me')).body.user.is_root, true);
    assert.equal(await countSessions(target.id), 1);

    const revoked = await root.patch(`/api/users/${target.id}`).send({ is_root: false });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.body.user.is_root, false);

    // Revocation is a privilege change, so the sessions go with it -- the same
    // treatment a role change gets.
    assert.equal(await countSessions(target.id), 0);

    const regranted = await root.patch(`/api/users/${target.id}`).send({ is_root: true });
    assert.equal(regranted.body.user.is_root, true);
  });

  it('goes away when the administrator is demoted, without a constraint error', async () => {
    const target = await createTestUser({ email: 'demoted@example.com', role: 'root_admin' });

    const response = await root.patch(`/api/users/${target.id}`).send({ role: 'accountant' });

    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.user.role, 'accountant');
    assert.equal(response.body.user.is_root, false, 'demotion takes the permission with it');
  });

  it('refuses a demotion that also asks to keep the permission', async () => {
    const target = await createTestUser({ email: 'contradiction@example.com', role: 'root_admin' });

    const response = await root
      .patch(`/api/users/${target.id}`)
      .send({ role: 'accountant', is_root: true });

    assert.equal(response.status, 400);
  });

  it('cannot be revoked from yourself', async () => {
    const response = await root.patch(`/api/users/${rootUserId}`).send({ is_root: false });

    assert.equal(response.status, 403);
    assert.equal((await root.get('/api/auth/me')).body.user.is_root, true);
  });
});

describe('the gate on editing and deleting', () => {
  beforeEach(clearCounter);

  it('turns an accountant away from every edit and delete', async () => {
    const { typeId, itemId, clientId } = await seed();
    const sale = await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 1, price: 9000 }],
    });
    const payment = await root
      .post('/api/wholesale/payments')
      .send({ clientId, amount: 1000, date: '2026-08-05' });
    const income = (await snapshot(root)).incomes[0];

    // Run in sequence, not Promise.all: supertest stands up an ephemeral server
    // per request, and a dozen at once against one agent resets connections --
    // a flake in the harness that says nothing about the routes.
    const attempts: [string, string, object?][] = [
      ['patch', `/api/wholesale/item-types/${typeId}`, { name: 'Овощи' }],
      ['delete', `/api/wholesale/item-types/${typeId}`],
      ['patch', `/api/wholesale/items/${itemId}`, { minQty: 5 }],
      ['delete', `/api/wholesale/items/${itemId}`],
      ['patch', `/api/wholesale/clients/${clientId}`, { name: 'Другой' }],
      ['delete', `/api/wholesale/clients/${clientId}`],
      ['patch', `/api/wholesale/incomes/${income.id}`, { qty: 5 }],
      ['delete', `/api/wholesale/incomes/${income.id}`],
      ['patch', `/api/wholesale/sales/${sale.body.sale.id}`, { paidAtSale: 1 }],
      ['delete', `/api/wholesale/sales/${sale.body.sale.id}`],
      ['patch', `/api/wholesale/payments/${payment.body.payment.id}`, { amount: 5 }],
      ['delete', `/api/wholesale/payments/${payment.body.payment.id}`],
    ];

    for (const [method, path, body] of attempts) {
      const response = await (method === 'patch'
        ? accountant.patch(path).send(body)
        : accountant.delete(path));

      assert.equal(response.status, 403, `${method.toUpperCase()} ${path}`);
    }
  });

  /**
   * The one carve-out, and the tests that keep it narrow.
   *
   * A threshold is a note to self about when to reorder, not a record of
   * anything that happened, so an accountant may set it. The risk in any such
   * exception is that it becomes a route to the fields it was not meant to
   * cover, which is what the second and third cases here are about.
   */
  it('lets an accountant set a low-stock threshold on its own route', async () => {
    const { itemId } = await seed();

    const response = await accountant
      .patch(`/api/wholesale/items/${itemId}/min-qty`)
      .send({ minQty: 20 });

    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.item.minQty, 20);
    assert.equal((await snapshot(root)).items[0].minQty, 20);
  });

  it('does not let that route carry anything but the threshold', async () => {
    const { itemId } = await seed();
    const before = (await snapshot(root)).items[0];

    // Unknown keys are stripped at the boundary rather than rejected, so this
    // is a 200 -- the point is that none of the smuggled fields landed.
    const response = await accountant
      .patch(`/api/wholesale/items/${itemId}/min-qty`)
      .send({ minQty: 7, price: 1, name: 'Взломано', typeId: '999999' });

    assert.equal(response.status, 200, response.text);

    const after = (await snapshot(root)).items[0];
    assert.equal(after.minQty, 7, 'the threshold is the one thing that changed');
    assert.equal(after.name, before.name);
    assert.equal(after.price, before.price);
    assert.equal(after.typeId, before.typeId);
  });

  it('still refuses the accountant the full item edit', async () => {
    const { itemId } = await seed();

    const response = await accountant
      .patch(`/api/wholesale/items/${itemId}`)
      .send({ minQty: 20 });

    assert.equal(response.status, 403, 'the wide route stays shut even for the narrow field');
  });

  it('rejects a negative threshold from anyone', async () => {
    const { itemId } = await seed();

    assert.equal(
      (await accountant.patch(`/api/wholesale/items/${itemId}/min-qty`).send({ minQty: -1 }))
        .status,
      400,
    );
    assert.equal(
      (await root.patch(`/api/wholesale/items/${itemId}/min-qty`).send({})).status,
      400,
    );
  });

  it('turns away an administrator who does not have the permission', async () => {
    const { itemId, clientId } = await seed();
    const sale = await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 1, price: 9000 }],
    });

    const response = await admin.delete(`/api/wholesale/sales/${sale.body.sale.id}`);

    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'forbidden');
    // ...and the sale is untouched, not merely un-reported.
    assert.equal((await snapshot(root)).sales.length, 1);
  });

  it('still lets that administrator do the day job and create things', async () => {
    const created = await admin.post('/api/wholesale/item-types').send({ name: 'Крупы' });
    assert.equal(created.status, 201);

    const warehouse = await admin
      .post('/api/warehouses')
      .send({ code: 'ADM', name: 'Admin warehouse' });
    assert.equal(warehouse.status, 201, 'creating reference data is still root_admin, not root');
  });

  it('covers the reference-data endpoints too', async () => {
    const warehouse = await root.post('/api/warehouses').send({ code: 'GATE', name: 'Gate' });

    const patched = await admin
      .patch(`/api/warehouses/${warehouse.body.warehouse.id}`)
      .send({ name: 'Renamed' });
    assert.equal(patched.status, 403);

    const deleted = await admin.delete(`/api/warehouses/${warehouse.body.warehouse.id}`);
    assert.equal(deleted.status, 403);

    assert.equal((await root.delete(`/api/warehouses/${warehouse.body.warehouse.id}`)).status, 204);
  });
});

describe('deleting a sale', () => {
  beforeEach(clearCounter);

  it('puts the stock back, drops the till payment, and stops listing it', async () => {
    const { itemId, clientId } = await seed();

    const sale = await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 50000,
      items: [{ itemId, qty: 10, price: 9000 }],
    });
    assert.equal(sale.status, 201);
    assert.equal((await snapshot(root)).items[0].quantity, 90);

    const movementsBefore = await count('stock_movements');

    const removed = await root.delete(`/api/wholesale/sales/${sale.body.sale.id}`);

    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.body.items[0].quantity, 100, 'the response reports the restored stock');

    const after = await snapshot(root);
    assert.equal(after.sales.length, 0, 'the sale is gone from the counter');
    assert.equal(after.items[0].quantity, 100, 'the goods are back on the shelf');
    assert.equal(after.payments.length, 0, 'money taken at the till went with the sale');

    // The correction is a new movement, not the removal of an old one.
    assert.equal(
      await count('stock_movements'),
      movementsBefore + 1,
      'the ledger grew by the reversal; nothing was deleted from it',
    );
    assert.equal(await count('inventory_adjustments'), 1, 'the reversal has a document');
    assert.equal(await count('shipments'), 1, 'the posted shipment survives');
  });

  it('leaves a standalone payment alone', async () => {
    const { itemId, clientId } = await seed();

    const sale = await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 1, price: 9000 }],
    });
    await root.post('/api/wholesale/payments').send({ clientId, amount: 4000, date: '2026-08-06' });

    await root.delete(`/api/wholesale/sales/${sale.body.sale.id}`);

    const after = await snapshot(root);
    assert.equal(after.payments.length, 1, 'a payment against the balance is a separate event');
    assert.equal(after.payments[0].amount, 4000);
  });

  it('is 404 the second time', async () => {
    const { itemId, clientId } = await seed();
    const sale = await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 1, price: 9000 }],
    });

    assert.equal((await root.delete(`/api/wholesale/sales/${sale.body.sale.id}`)).status, 200);
    assert.equal((await root.delete(`/api/wholesale/sales/${sale.body.sale.id}`)).status, 404);
  });
});

describe('editing a sale', () => {
  beforeEach(clearCounter);

  it('corrects the stock in whichever direction the change goes', async () => {
    const { itemId, clientId } = await seed();

    const sale = await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 10, price: 9000 }],
    });

    const reduced = await root
      .patch(`/api/wholesale/sales/${sale.body.sale.id}`)
      .send({ items: [{ itemId, qty: 4, price: 9000 }] });

    assert.equal(reduced.status, 200, reduced.text);
    assert.equal(reduced.body.sale.items[0].qty, 4);
    assert.equal((await snapshot(root)).items[0].quantity, 96, 'six kilos came back');

    const increased = await root
      .patch(`/api/wholesale/sales/${sale.body.sale.id}`)
      .send({ items: [{ itemId, qty: 12, price: 9000 }] });

    assert.equal(increased.status, 200, increased.text);
    assert.equal((await snapshot(root)).items[0].quantity, 88, 'eight more left the shelf');
  });

  it('refuses to grow past what is on the shelf, and changes nothing when it does', async () => {
    const { itemId, clientId } = await seed();

    const sale = await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 10, price: 9000 }],
    });

    const response = await root
      .patch(`/api/wholesale/sales/${sale.body.sale.id}`)
      .send({ items: [{ itemId, qty: 500, price: 9000 }] });

    assert.equal(response.status, 409);

    const after = await snapshot(root);
    assert.equal(after.items[0].quantity, 90, 'the failed edit rolled back whole');
    assert.equal(after.sales[0].items[0].qty, 10);
  });

  it('moves the money and the date with the sale', async () => {
    const { itemId, clientId } = await seed();

    const sale = await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 30000,
      items: [{ itemId, qty: 10, price: 9000 }],
    });

    const response = await root
      .patch(`/api/wholesale/sales/${sale.body.sale.id}`)
      .send({ paidAtSale: 90000, date: '2026-08-07' });

    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.sale.paidAtSale, 90000);
    assert.equal(response.body.sale.date, '2026-08-07');

    const listed = (await snapshot(root)).sales[0];
    assert.equal(listed.paidAtSale, 90000);
    assert.equal(listed.date, '2026-08-07');
    assert.equal(listed.items[0].qty, 10, 'an edit that named no items left them alone');
  });

  it('re-points the sale at another client, taking the till payment along', async () => {
    const { itemId, clientId } = await seed();
    const other = await root
      .post('/api/wholesale/clients')
      .send({ name: 'Азиз', phone: '+998900000000' });

    const sale = await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 20000,
      items: [{ itemId, qty: 2, price: 9000 }],
    });

    const response = await root
      .patch(`/api/wholesale/sales/${sale.body.sale.id}`)
      .send({ clientId: other.body.client.id });

    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.sale.clientId, other.body.client.id);

    const { rows } = await query<{ customer_id: string }>(
      `SELECT customer_id FROM customer_payments WHERE sales_order_id = $1`,
      [sale.body.sale.id],
    );
    assert.equal(rows[0]?.customer_id, other.body.client.id, 'the cash followed the sale');
  });

  it('rejects an empty patch body', async () => {
    const { itemId, clientId } = await seed();
    const sale = await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 1, price: 9000 }],
    });

    assert.equal((await root.patch(`/api/wholesale/sales/${sale.body.sale.id}`).send({})).status, 400);
  });
});

describe('deleting and editing a delivery', () => {
  beforeEach(clearCounter);

  it('takes the goods back off the shelf and de-lists the delivery', async () => {
    const { itemId } = await seed();
    const income = (await snapshot(root)).incomes[0];

    const removed = await root.delete(`/api/wholesale/incomes/${income.id}`);

    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.body.item.quantity, 0);

    const after = await snapshot(root);
    assert.equal(after.incomes.length, 0);
    assert.equal(after.items[0].quantity, 0);
    assert.equal(after.items[0].price, 0, 'with no delivery left, nothing is known about the price');

    assert.equal(await count('goods_receipts'), 1, 'the posted receipt survives');
    assert.equal(await count('inventory_adjustments'), 1, 'the reversal has a document');

    assert.equal(itemId, after.items[0].id);
  });

  it('refuses when the goods have already been sold', async () => {
    const { itemId, clientId } = await seed();
    await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 95, price: 9000 }],
    });

    const income = (await snapshot(root)).incomes[0];
    const response = await root.delete(`/api/wholesale/incomes/${income.id}`);

    assert.equal(response.status, 409);

    const after = await snapshot(root);
    assert.equal(after.incomes.length, 1, 'the delivery is still there');
    assert.equal(after.items[0].quantity, 5);
  });

  it('adjusts stock and re-prices the item when the delivery is corrected', async () => {
    const { itemId } = await seed();
    const income = (await snapshot(root)).incomes[0];

    const response = await root
      .patch(`/api/wholesale/incomes/${income.id}`)
      .send({ qty: 60, price: 8500, date: '2026-08-06' });

    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.income.qty, 60);
    assert.equal(response.body.income.price, 8500);
    assert.equal(response.body.item.quantity, 60);

    const after = await snapshot(root);
    assert.equal(after.items[0].quantity, 60, 'forty kilos that never arrived came off');
    assert.equal(after.items[0].price, 8500, 'the item is priced by its latest delivery');
    assert.equal(after.incomes[0].date, '2026-08-06');
    assert.equal(itemId, after.items[0].id);
  });

  it('falls back to the previous delivery price when the latest is withdrawn', async () => {
    const { itemId } = await seed();
    await root
      .post('/api/wholesale/incomes')
      .send({ itemId, qty: 20, price: 12000, date: '2026-08-06' });

    assert.equal((await snapshot(root)).items[0].price, 12000);

    const latest = (await snapshot(root)).incomes[0];
    assert.equal(latest.price, 12000, 'incomes are newest first');

    await root.delete(`/api/wholesale/incomes/${latest.id}`);

    const after = await snapshot(root);
    assert.equal(after.items[0].price, 8000, 'the price fell back to the delivery that stands');
    assert.equal(after.items[0].quantity, 100);
  });
});

describe('editing and deleting clients, items and types', () => {
  beforeEach(clearCounter);

  it('renames a client and a type', async () => {
    const { typeId, clientId } = await seed();

    const client = await root
      .patch(`/api/wholesale/clients/${clientId}`)
      .send({ name: 'Джавлон Ака', phone: '+998911111111' });
    assert.equal(client.status, 200, client.text);
    assert.equal(client.body.client.name, 'Джавлон Ака');
    assert.equal(client.body.client.phone, '+998911111111');

    const type = await root.patch(`/api/wholesale/item-types/${typeId}`).send({ name: 'Овощи' });
    assert.equal(type.status, 200, type.text);
    assert.equal(type.body.itemType.name, 'Овощи');

    const after = await snapshot(root);
    assert.equal(after.clients[0].name, 'Джавлон Ака');
    assert.equal(after.itemTypes[0].name, 'Овощи');
  });

  it('retires a client that has history rather than destroying it', async () => {
    const { itemId, clientId } = await seed();
    await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 1, price: 9000 }],
    });

    assert.equal((await root.delete(`/api/wholesale/clients/${clientId}`)).status, 204);

    const after = await snapshot(root);
    assert.equal(after.clients.length, 0, 'the counter stops listing them');
    assert.equal(await count('customers'), 1, 'the row survives so their orders still resolve');
    assert.equal(after.sales.length, 1, 'and the sale is still readable');
  });

  it('removes a client nobody has traded with outright', async () => {
    await seed();
    const fresh = await root
      .post('/api/wholesale/clients')
      .send({ name: 'Новый', phone: '+998900000001' });

    assert.equal((await root.delete(`/api/wholesale/clients/${fresh.body.client.id}`)).status, 204);
    assert.equal(await count('customers'), 1, 'only the seeded client is left');
  });

  it('refuses to delete a type that products are filed under', async () => {
    const { typeId } = await seed();

    const response = await root.delete(`/api/wholesale/item-types/${typeId}`);

    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'referenced');
  });

  it('edits an item and moves it to another type', async () => {
    const { itemId } = await seed();
    const other = await root.post('/api/wholesale/item-types').send({ name: 'Овощи' });

    const response = await root
      .patch(`/api/wholesale/items/${itemId}`)
      .send({ name: 'Груши', typeId: other.body.itemType.id, minQty: 15, price: 9500 });

    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.item.name, 'Груши');
    assert.equal(response.body.item.typeId, other.body.itemType.id);
    assert.equal(response.body.item.minQty, 15);
    assert.equal(response.body.item.price, 9500);
    assert.equal(response.body.item.quantity, 100, 'an edit moves no stock');
  });

  it('rejects an item edit that names a type which does not exist', async () => {
    const { itemId } = await seed();

    const response = await root.patch(`/api/wholesale/items/${itemId}`).send({ typeId: '999999' });

    assert.equal(response.status, 400);
  });

  it('retires an item that has moved, and de-lists it', async () => {
    const { itemId } = await seed();

    assert.equal((await root.delete(`/api/wholesale/items/${itemId}`)).status, 204);

    const after = await snapshot(root);
    assert.equal(after.items.length, 0);
    assert.equal(await count('products'), 1, 'the ledger still needs the row');
  });
});

describe('editing and deleting payments', () => {
  beforeEach(clearCounter);

  it('changes the amount, the date and the client', async () => {
    const { clientId } = await seed();
    const other = await root
      .post('/api/wholesale/clients')
      .send({ name: 'Азиз', phone: '+998900000000' });

    const payment = await root
      .post('/api/wholesale/payments')
      .send({ clientId, amount: 5000, date: '2026-08-05' });

    const response = await root
      .patch(`/api/wholesale/payments/${payment.body.payment.id}`)
      .send({ amount: 7500, date: '2026-08-06', clientId: other.body.client.id });

    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.payment.amount, 7500);
    assert.equal(response.body.payment.date, '2026-08-06');
    assert.equal(response.body.payment.clientId, other.body.client.id);
  });

  it('deletes one outright, because nothing hangs off it', async () => {
    const { clientId } = await seed();
    const payment = await root
      .post('/api/wholesale/payments')
      .send({ clientId, amount: 5000, date: '2026-08-05' });

    assert.equal((await root.delete(`/api/wholesale/payments/${payment.body.payment.id}`)).status, 204);
    assert.equal((await snapshot(root)).payments.length, 0);
    assert.equal(await count('customer_payments'), 0);
  });

  it('refuses to touch money taken at the till, pointing at the sale instead', async () => {
    const { itemId, clientId } = await seed();
    await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 25000,
      items: [{ itemId, qty: 3, price: 9000 }],
    });

    const { rows } = await query<{ id: string }>(
      `SELECT id FROM customer_payments WHERE sales_order_id IS NOT NULL`,
    );
    const tillPaymentId = rows[0]?.id ?? '0';

    const patched = await root
      .patch(`/api/wholesale/payments/${tillPaymentId}`)
      .send({ amount: 1 });
    assert.equal(patched.status, 409);

    const deleted = await root.delete(`/api/wholesale/payments/${tillPaymentId}`);
    assert.equal(deleted.status, 409);
  });
});

describe('the ledger after a round of corrections', () => {
  beforeEach(clearCounter);

  it('still balances, and still has every movement it ever wrote', async () => {
    const { itemId, clientId } = await seed();

    const sale = await root.post('/api/wholesale/sales').send({
      clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 30, price: 9000 }],
    });

    await root
      .patch(`/api/wholesale/sales/${sale.body.sale.id}`)
      .send({ items: [{ itemId, qty: 20, price: 9000 }] });
    await root.delete(`/api/wholesale/sales/${sale.body.sale.id}`);

    const after = await snapshot(root);
    assert.equal(after.items[0].quantity, 100, 'everything the sale took is back');

    // 1 receipt + 1 shipment + 1 edit correction + 1 delete correction.
    assert.equal(await count('stock_movements'), 4);

    // The rollup is the sum of the ledger, and the database can prove it.
    const { rows } = await query<{ ok: string }>(
      `SELECT CASE WHEN count(*) = 0 THEN 'ok' ELSE 'drift' END AS ok
         FROM (SELECT product_id, warehouse_id, SUM(quantity) AS total
                 FROM stock_movements GROUP BY product_id, warehouse_id) m
         JOIN stock_balances b
           ON b.product_id = m.product_id AND b.warehouse_id = m.warehouse_id
        WHERE b.quantity <> m.total`,
    );
    assert.equal(rows[0]?.ok, 'ok', 'stock_balances drifted from the ledger');
  });
});
