import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import writeXlsxFile, { type Row } from 'write-excel-file/node';

import { pool, query } from '../src/db/pool.ts';
import { changedFields, formatMoney } from '../src/domain/audit.ts';
import { toIsoDate } from '../src/domain/wholesale.ts';
import {
  closeDatabase,
  createTestUser,
  loginAs,
  resetDatabase,
  sharedServer,
  type TestUser,
} from './helpers.ts';

after(closeDatabase);

/**
 * The audit log.
 *
 * The first block walks every write route the API has, in an order that builds
 * a plausible day at the counter, and after each one asserts that *exactly one*
 * log row appeared, naming the right person, action and record. That single
 * walk is the coverage test: a route added later without a recordAudit call
 * fails here the moment somebody adds it to the list -- and a route that logs
 * twice (one row per ledger statement instead of per business action) fails
 * just as loudly.
 *
 * The blocks after it read the rows that walk produced.
 */

let rootUser: TestUser;
let accUser: TestUser;
let root: TestAgent;
let acc: TestAgent;

interface AuditRow {
  id: string;
  user_id: string;
  action: string;
  entity: string;
  entity_id: string | null;
  summary: string;
  before: any;
  after: any;
  meta: any;
}

async function auditCount(): Promise<number> {
  const { rows } = await query<{ n: string }>(`SELECT count(*)::text AS n FROM audit_log`);
  return Number(rows[0]?.n ?? '0');
}

async function latestAudit(): Promise<AuditRow> {
  const { rows } = await query<AuditRow>(`SELECT * FROM audit_log ORDER BY id DESC LIMIT 1`);
  const row = rows[0];
  assert.ok(row, 'expected an audit row');
  return row;
}

async function xlsx(rows: (string | number)[][]): Promise<Buffer> {
  const data: Row[] = rows.map((row) =>
    row.map((cell) =>
      typeof cell === 'number' ? { value: cell, type: Number } : { value: cell, type: String },
    ),
  );
  return writeXlsxFile(data, { sheet: 'Лист' }).toBuffer();
}

type Method = 'post' | 'patch' | 'delete';

/**
 * Make one write and assert it produced exactly one log row of the expected
 * kind. Returns the response body and the row, for the tests that look closer.
 */
async function logged(
  agent: TestAgent,
  method: Method,
  path: string,
  body: object | Buffer | undefined,
  expected: { action: string; entity: string; entityId?: string | null; userId?: string },
): Promise<{ body: any; row: AuditRow }> {
  const countBefore = await auditCount();

  let req = agent[method](path);
  if (Buffer.isBuffer(body)) {
    req = req.set('Content-Type', 'application/octet-stream').send(body);
  } else if (body !== undefined) {
    req = req.send(body);
  }
  const response = await req;
  assert.ok(response.status >= 200 && response.status < 300, `${method} ${path}: ${response.status} ${response.text}`);

  assert.equal(await auditCount(), countBefore + 1, `${method} ${path} must write exactly one row`);
  const row = await latestAudit();
  assert.equal(row.action, expected.action, `${method} ${path}: action`);
  assert.equal(row.entity, expected.entity, `${method} ${path}: entity`);
  assert.equal(row.user_id, expected.userId ?? rootUser.id, `${method} ${path}: user`);
  if (expected.entityId !== undefined) {
    assert.equal(row.entity_id, expected.entityId, `${method} ${path}: entity_id`);
  }
  assert.ok(row.summary.length > 0, 'a summary line');
  return { body: response.body, row };
}

const ids = { type: '', item: '', supplier: '', income: '', client: '', sale: '', payment: '' };
const DAY = '2026-08-01';

before(async () => {
  await resetDatabase();
  rootUser = await createTestUser({ email: 'root@audit.test', role: 'root_admin', fullName: 'Шерзод Root' });
  accUser = await createTestUser({ email: 'acc@audit.test', role: 'accountant', fullName: 'Дилноза' });
  root = await loginAs(rootUser);
  acc = await loginAs(accUser);
});

describe('every write route logs exactly one row', () => {
  it('item types', async () => {
    const created = await logged(root, 'post', '/api/wholesale/item-types', { name: 'Крупы' }, {
      action: 'create', entity: 'item_type',
    });
    ids.type = created.body.itemType.id;
    assert.equal(created.row.entity_id, ids.type);
    assert.equal(created.row.before, null);
    assert.deepEqual(created.row.after, { id: ids.type, name: 'Крупы' });

    const updated = await logged(root, 'patch', `/api/wholesale/item-types/${ids.type}`, { name: 'Крупы и бобовые' }, {
      action: 'update', entity: 'item_type', entityId: ids.type,
    });
    assert.deepEqual(updated.row.before, { id: ids.type, name: 'Крупы' });
    assert.deepEqual(updated.row.after, { id: ids.type, name: 'Крупы и бобовые' });

    const temp = (await root.post('/api/wholesale/item-types').send({ name: 'Временный' })).body.itemType.id;
    const deleted = await logged(root, 'delete', `/api/wholesale/item-types/${temp}`, undefined, {
      action: 'delete', entity: 'item_type', entityId: temp,
    });
    assert.deepEqual(deleted.row.before, { id: temp, name: 'Временный' });
    assert.equal(deleted.row.after, null);
  });

  it('items, including the accountant-open min-qty edit', async () => {
    const created = await logged(root, 'post', '/api/wholesale/items', { name: 'Рис', typeId: ids.type, unit: 'кг' }, {
      action: 'create', entity: 'item',
    });
    ids.item = created.body.item.id;

    await logged(root, 'patch', `/api/wholesale/items/${ids.item}`, { name: 'Рис девзира' }, {
      action: 'update', entity: 'item', entityId: ids.item,
    });

    const minQty = await logged(acc, 'patch', `/api/wholesale/items/${ids.item}/min-qty`, { minQty: 5 }, {
      action: 'update', entity: 'item', entityId: ids.item, userId: accUser.id,
    });
    assert.equal(minQty.row.before.minQty, 0);
    assert.equal(minQty.row.after.minQty, 5);
    assert.equal(minQty.row.summary, 'Порог остатка товара «Рис девзира»: 0 → 5');
  });

  it('suppliers and deliveries', async () => {
    ids.supplier = (await logged(root, 'post', '/api/wholesale/suppliers', { name: 'Рисовый двор', phone: '1' }, {
      action: 'create', entity: 'supplier',
    })).body.supplier.id;
    await logged(root, 'patch', `/api/wholesale/suppliers/${ids.supplier}`, { phone: '2' }, {
      action: 'update', entity: 'supplier', entityId: ids.supplier,
    });

    const income = await logged(root, 'post', '/api/wholesale/incomes', {
      itemId: ids.item, qty: 100, price: 10_000, date: DAY, supplierId: ids.supplier, paidAtIncome: 100_000,
    }, { action: 'create', entity: 'income' });
    ids.income = income.body.income.id;
    assert.equal(income.row.entity_id, ids.income);
    assert.equal(income.row.summary, `Поступление #${ids.income}: «Рис девзира» 100 × 10 000 = 1 000 000 от «Рисовый двор»`);

    const edited = await logged(root, 'patch', `/api/wholesale/incomes/${ids.income}`, { price: 11_000 }, {
      action: 'update', entity: 'income', entityId: ids.income,
    });
    assert.equal(edited.row.before.price, 10_000);
    assert.equal(edited.row.after.price, 11_000);
  });

  it('clients', async () => {
    ids.client = (await logged(root, 'post', '/api/wholesale/clients', { name: 'Джавлон', phone: '10' }, {
      action: 'create', entity: 'client',
    })).body.client.id;
    const updated = await logged(root, 'patch', `/api/wholesale/clients/${ids.client}`, { phone: '11' }, {
      action: 'update', entity: 'client', entityId: ids.client,
    });
    assert.equal(updated.row.before.phone, '10');
    assert.equal(updated.row.after.phone, '11');
  });

  it('a sale and its edit: one row each, not one per ledger statement', async () => {
    const sale = await logged(acc, 'post', '/api/wholesale/sales', {
      clientId: ids.client, date: DAY, paidAtSale: 50_000,
      items: [{ itemId: ids.item, qty: 10, price: 45_000 }],
    }, { action: 'create', entity: 'sale', userId: accUser.id });
    ids.sale = sale.body.sale.id;
    assert.equal(sale.row.entity_id, ids.sale);
    assert.equal(sale.row.summary, `Продажа #${ids.sale} клиенту «Джавлон» на 450 000`);
    assert.deepEqual(sale.row.after, sale.body.sale);
    assert.equal(sale.row.before, null);

    // Edit: posts a compensating adjustment, rewrites the lines and re-posts the
    // till payment -- and is still one row.
    const edit = await logged(root, 'patch', `/api/wholesale/sales/${ids.sale}`, {
      items: [{ itemId: ids.item, qty: 8, price: 45_000 }],
    }, { action: 'update', entity: 'sale', entityId: ids.sale });
    assert.equal(edit.row.before.items[0].qty, 10);
    assert.equal(edit.row.after.items[0].qty, 8);
    assert.equal(edit.row.before.paidAtSale, 50_000);
    assert.equal(edit.row.summary, `Продажа #${ids.sale} клиенту «Джавлон» изменена: 450 000 → 360 000`);
  });

  it('client payments', async () => {
    ids.payment = (await logged(root, 'post', '/api/wholesale/payments', { clientId: ids.client, amount: 100_000, date: DAY }, {
      action: 'create', entity: 'client_payment',
    })).body.payment.id;
    await logged(root, 'patch', `/api/wholesale/payments/${ids.payment}`, { amount: 120_000 }, {
      action: 'update', entity: 'client_payment', entityId: ids.payment,
    });
    const deleted = await logged(root, 'delete', `/api/wholesale/payments/${ids.payment}`, undefined, {
      action: 'delete', entity: 'client_payment', entityId: ids.payment,
    });
    assert.equal(deleted.row.before.amount, 120_000);
  });

  it('supplier payments', async () => {
    const id = (await logged(root, 'post', '/api/wholesale/supplier-payments', { supplierId: ids.supplier, amount: 200_000, date: DAY }, {
      action: 'create', entity: 'supplier_payment',
    })).body.payment.id;
    await logged(root, 'patch', `/api/wholesale/supplier-payments/${id}`, { amount: 250_000 }, {
      action: 'update', entity: 'supplier_payment', entityId: id,
    });
    await logged(root, 'delete', `/api/wholesale/supplier-payments/${id}`, undefined, {
      action: 'delete', entity: 'supplier_payment', entityId: id,
    });
  });

  it('deleting a sale and a delivery', async () => {
    const sale = await logged(root, 'delete', `/api/wholesale/sales/${ids.sale}`, undefined, {
      action: 'delete', entity: 'sale', entityId: ids.sale,
    });
    assert.equal(sale.row.before.items[0].qty, 8);
    assert.equal(sale.row.after, null);

    const second = (await root.post('/api/wholesale/incomes').send({
      itemId: ids.item, qty: 5, price: 12_000, date: DAY, supplierId: ids.supplier,
    })).body.income.id;
    const income = await logged(root, 'delete', `/api/wholesale/incomes/${second}`, undefined, {
      action: 'delete', entity: 'income', entityId: second,
    });
    assert.equal(income.row.before.qty, 5);
  });

  it('retiring a client, a supplier and an item records the outcome', async () => {
    const client = await logged(root, 'delete', `/api/wholesale/clients/${ids.client}`, undefined, {
      action: 'delete', entity: 'client', entityId: ids.client,
    });
    assert.deepEqual(client.row.meta, { outcome: 'soft_deleted' });
    assert.equal(client.row.summary, 'Клиент «Джавлон» удалён (в архив)');

    // A second delete of a retired row changes nothing and logs nothing.
    const countBefore = await auditCount();
    const again = await root.delete(`/api/wholesale/clients/${ids.client}`);
    assert.equal(again.status, 204);
    assert.equal(await auditCount(), countBefore);

    await logged(root, 'delete', `/api/wholesale/suppliers/${ids.supplier}`, undefined, {
      action: 'delete', entity: 'supplier', entityId: ids.supplier,
    });
    await logged(root, 'delete', `/api/wholesale/items/${ids.item}`, undefined, {
      action: 'delete', entity: 'item', entityId: ids.item,
    });
  });

  it('staff and expenses', async () => {
    const staff = (await logged(root, 'post', '/api/staff', { full_name: 'Хасан' }, {
      action: 'create', entity: 'staff',
    })).body.staff.id;
    await logged(root, 'patch', `/api/staff/${staff}`, { position: 'Водитель' }, {
      action: 'update', entity: 'staff', entityId: staff,
    });

    const expense = await logged(acc, 'post', '/api/expenses', { staff_id: staff, title: 'Бензин', amount: 70_000, spent_on: DAY }, {
      action: 'create', entity: 'expense', userId: accUser.id,
    });
    assert.equal(expense.row.summary, 'Расход «Бензин» на 70 000 (Хасан)');
    const expenseId = expense.body.expense.id;
    await logged(root, 'patch', `/api/expenses/${expenseId}`, { amount: 75_000 }, {
      action: 'update', entity: 'expense', entityId: expenseId,
    });
    await logged(root, 'delete', `/api/expenses/${expenseId}`, undefined, {
      action: 'delete', entity: 'expense', entityId: expenseId,
    });
    await logged(root, 'delete', `/api/staff/${staff}`, undefined, {
      action: 'delete', entity: 'staff', entityId: staff,
    });
  });

  it('settings', async () => {
    const row = await logged(root, 'patch', '/api/settings', { clientLoanCutline: 1_000_000 }, {
      action: 'update', entity: 'settings', entityId: '1',
    });
    assert.equal(row.row.before.clientLoanCutline, 0);
    assert.equal(row.row.after.clientLoanCutline, 1_000_000);
  });

  it('the reference endpoints log against the same entities as the counter', async () => {
    const wh = (await logged(root, 'post', '/api/warehouses', { code: 'WH2', name: 'Второй склад' }, {
      action: 'create', entity: 'warehouse',
    })).body.warehouse.id;
    await logged(root, 'patch', `/api/warehouses/${wh}`, { name: 'Склад №2' }, {
      action: 'update', entity: 'warehouse', entityId: wh,
    });
    await logged(root, 'delete', `/api/warehouses/${wh}`, undefined, {
      action: 'delete', entity: 'warehouse', entityId: wh,
    });

    const product = await logged(root, 'post', '/api/products', {
      sku: 'SKU-1', name: 'Масло', category_id: ids.type, unit_of_measure: 'l',
    }, { action: 'create', entity: 'item' });
    assert.deepEqual(product.row.meta, { via: '/api/products' });
    const productId = product.body.product.id;
    await logged(root, 'patch', `/api/products/${productId}`, { name: 'Масло подсолнечное' }, {
      action: 'update', entity: 'item', entityId: productId,
    });
    await logged(root, 'delete', `/api/products/${productId}`, undefined, {
      action: 'delete', entity: 'item', entityId: productId,
    });

    const supplier = (await logged(root, 'post', '/api/suppliers', { code: 'S-1', name: 'Маслозавод' }, {
      action: 'create', entity: 'supplier',
    })).body.supplier.id;
    await logged(root, 'patch', `/api/suppliers/${supplier}`, { phone: '555' }, {
      action: 'update', entity: 'supplier', entityId: supplier,
    });
    await logged(root, 'delete', `/api/suppliers/${supplier}`, undefined, {
      action: 'delete', entity: 'supplier', entityId: supplier,
    });

    const customer = (await logged(root, 'post', '/api/customers', { code: 'C-1', name: 'Бобур' }, {
      action: 'create', entity: 'client',
    })).body.customer.id;
    await logged(root, 'patch', `/api/customers/${customer}`, { phone: '777' }, {
      action: 'update', entity: 'client', entityId: customer,
    });
    await logged(root, 'delete', `/api/customers/${customer}`, undefined, {
      action: 'delete', entity: 'client', entityId: customer,
    });
  });

  it('every import, as one row with counts and without the file', async () => {
    const clients = await logged(root, 'post', '/api/wholesale/clients/import', await xlsx([
      ['Name', 'Phone number', 'load', 'paid', 'total amount of money of trade'],
      ['Импорт Один', '901112233', 50_000, 50_000, 100_000],
      ['Импорт Два', '901112244', 0, 10_000, 10_000],
    ]), { action: 'import', entity: 'client', entityId: null });
    assert.equal(clients.row.meta.created, 2);
    assert.equal(clients.row.meta.fileRows, 2);
    assert.equal(clients.row.before, null);
    assert.equal(clients.row.after, null);
    assert.ok(!JSON.stringify(clients.row.meta).includes('Импорт'), 'no names from the file');
    assert.ok(!('rows' in clients.row.meta));

    const sales = await logged(root, 'post', '/api/wholesale/sales/import', await xlsx([
      ['Date', 'Client name', 'Item', 'amount', 'price per unit', 'total price'],
      ['2026-08-01', 'Импорт Один', 'Рис девзира', 2, 1_000, 2_000],
    ]), { action: 'import', entity: 'sale', entityId: null });
    assert.equal(sales.row.meta.salesCreated, 1);

    await logged(root, 'post', '/api/wholesale/payments/import', await xlsx([
      ['Date', 'Client name', 'amount'],
      ['2026-08-02', 'Импорт Один', 1_000],
    ]), { action: 'import', entity: 'client_payment', entityId: null });

    await logged(root, 'post', '/api/wholesale/suppliers/import', await xlsx([
      ['Name', 'phone number', 'loan of user', 'paid', 'total amount of trade'],
      ['Импорт Поставщик', '902', 0, 1_000, 1_000],
    ]), { action: 'import', entity: 'supplier', entityId: null });

    await logged(root, 'post', '/api/wholesale/incomes/import', await xlsx([
      ['Date', 'Supplier name', 'item', 'amount', 'price per unit', 'total price'],
      ['2026-08-01', 'Импорт Поставщик', 'Рис девзира', 3, 1_000, 3_000],
    ]), { action: 'import', entity: 'income', entityId: null });

    const payments = await logged(root, 'post', '/api/wholesale/supplier-payments/import', await xlsx([
      ['Date', 'name supplier', 'amount'],
      ['2026-08-03', 'Импорт Поставщик', 500],
    ]), { action: 'import', entity: 'supplier_payment', entityId: null });
    assert.equal(payments.row.meta.imported, 1);
    assert.equal(typeof payments.row.meta.suppliersCreated, 'number', 'lists are logged as counts');
  });

  it('a dry run imports nothing and logs nothing', async () => {
    const countBefore = await auditCount();
    const response = await root
      .post('/api/wholesale/clients/import?dryRun=true')
      .set('Content-Type', 'application/octet-stream')
      .send(await xlsx([
        ['Name', 'Phone number', 'load', 'paid', 'total amount of money of trade'],
        ['Пробный', '903', 0, 0, 0],
      ]));
    assert.equal(response.status, 200, response.text);
    assert.equal(await auditCount(), countBefore);
  });
});

describe('a change that fails logs nothing', () => {
  it('a 409 delete of a delivery whose goods are sold', async () => {
    const type = (await root.post('/api/wholesale/item-types').send({ name: 'Сахар-тип' })).body.itemType.id;
    const item = (await root.post('/api/wholesale/items').send({ name: 'Сахар', typeId: type, unit: 'кг' })).body.item.id;
    const income = (await root.post('/api/wholesale/incomes').send({ itemId: item, qty: 10, price: 5_000, date: DAY })).body.income.id;
    const client = (await root.post('/api/wholesale/clients').send({ name: 'Покупатель', phone: '1' })).body.client.id;
    const sold = await root.post('/api/wholesale/sales').send({
      clientId: client, date: DAY, paidAtSale: 0, items: [{ itemId: item, qty: 8, price: 6_000 }],
    });
    assert.equal(sold.status, 201, sold.text);

    const countBefore = await auditCount();
    const response = await root.delete(`/api/wholesale/incomes/${income}`);
    assert.equal(response.status, 409, response.text);
    assert.equal(await auditCount(), countBefore, 'the rolled-back delete left no row');

    // And the delivery is still there, so the log and the data agree.
    const snapshot = await root.get('/api/wholesale');
    assert.ok(snapshot.body.incomes.some((i: { id: string }) => i.id === income));
  });

  it('an oversell, a validation error and a permission refusal', async () => {
    const countBefore = await auditCount();
    const items = (await root.get('/api/wholesale')).body.items;
    const sugar = items.find((i: { name: string }) => i.name === 'Сахар');
    const clients = (await root.get('/api/wholesale')).body.clients;

    const oversell = await root.post('/api/wholesale/sales').send({
      clientId: clients[0].id, date: DAY, paidAtSale: 0, items: [{ itemId: sugar.id, qty: 1_000, price: 1 }],
    });
    assert.equal(oversell.status, 409);
    assert.equal((await root.post('/api/wholesale/item-types').send({})).status, 400);
    assert.equal((await acc.patch(`/api/wholesale/items/${sugar.id}`).send({ name: 'x' })).status, 403);
    assert.equal(await auditCount(), countBefore);
  });
});

describe('the log is append-only', () => {
  it('refuses UPDATE', async () => {
    await assert.rejects(query(`UPDATE audit_log SET summary = 'подделка'`), /append-only/);
  });

  it('refuses DELETE', async () => {
    await assert.rejects(query(`DELETE FROM audit_log`), /append-only/);
  });

  it('refuses TRUNCATE', async () => {
    await assert.rejects(pool.query(`TRUNCATE audit_log`), /append-only/);
  });

  it('refuses an unknown action or entity', async () => {
    await assert.rejects(
      query(`INSERT INTO audit_log (user_id, action, entity, summary) VALUES ($1, 'erase', 'sale', 'x')`, [rootUser.id]),
      /audit_log_action_check/,
    );
    await assert.rejects(
      query(`INSERT INTO audit_log (user_id, action, entity, summary) VALUES ($1, 'create', 'user', 'x')`, [rootUser.id]),
      /audit_log_entity_check/,
    );
  });
});

describe('GET /api/audit-logs access', () => {
  it('is 401 without a session', async () => {
    assert.equal((await request(sharedServer()).get('/api/audit-logs')).status, 401);
    assert.equal((await request(sharedServer()).get('/api/audit-logs/1')).status, 401);
  });

  it('is 403 for an accountant and for an administrator without the root permission', async () => {
    assert.equal((await acc.get('/api/audit-logs')).status, 403);
    assert.equal((await acc.get('/api/audit-logs/1')).status, 403);

    const admin = await createTestUser({ email: 'admin@audit.test', role: 'root_admin', isRoot: false });
    const session = await loginAs(admin);
    assert.equal((await session.get('/api/audit-logs')).status, 403);
  });

  it('is 200 with the root permission', async () => {
    assert.equal((await root.get('/api/audit-logs')).status, 200);
  });
});

describe('GET /api/audit-logs', () => {
  it('lists newest first, with who did it', async () => {
    const response = await root.get('/api/audit-logs?pageSize=5');
    assert.equal(response.status, 200, response.text);
    const { data, meta } = response.body;
    assert.equal(meta.page, 1);
    assert.equal(meta.pageSize, 5);
    assert.equal(meta.total, await auditCount());
    assert.equal(data.length, 5);

    const ids = data.map((r: { id: string }) => Number(r.id));
    assert.deepEqual(ids, [...ids].sort((a, b) => b - a), 'newest first');

    const row = data[0];
    assert.deepEqual(Object.keys(row).sort(), ['action', 'entity', 'entityId', 'id', 'meta', 'occurredAt', 'summary', 'user']);
    assert.ok(!('before' in row), 'the list leaves the snapshots to the detail endpoint');
    assert.deepEqual(Object.keys(row.user).sort(), ['email', 'fullName', 'id']);
  });

  it('pages', async () => {
    const total = await auditCount();
    const page2 = (await root.get('/api/audit-logs?pageSize=3&page=2')).body;
    assert.equal(page2.data.length, 3);
    assert.equal(page2.meta.totalPages, Math.ceil(total / 3));
    const page1 = (await root.get('/api/audit-logs?pageSize=3&page=1')).body;
    assert.ok(Number(page1.data[2].id) > Number(page2.data[0].id));

    const asc = (await root.get('/api/audit-logs?pageSize=1&order=asc')).body;
    assert.equal(asc.data[0].summary, 'Тип товара «Крупы» создан');
  });

  it('filters by user', async () => {
    const body = (await root.get(`/api/audit-logs?user_id=${accUser.id}&pageSize=200`)).body;
    // The min-qty edit, the sale and the expense.
    assert.equal(body.meta.total, 3);
    assert.ok(body.data.every((r: { user: { id: string; fullName: string } }) =>
      r.user.id === accUser.id && r.user.fullName === 'Дилноза'));
  });

  it('filters by entity, by one record, and by action', async () => {
    const sales = (await root.get('/api/audit-logs?entity=sale&pageSize=200')).body;
    assert.ok(sales.data.length >= 4);
    assert.ok(sales.data.every((r: { entity: string }) => r.entity === 'sale'));

    const one = (await root.get(`/api/audit-logs?entity=sale&entity_id=${ids.sale}`)).body;
    assert.deepEqual(one.data.map((r: { action: string }) => r.action), ['delete', 'update', 'create']);

    const imports = (await root.get('/api/audit-logs?action=import&pageSize=200')).body;
    assert.equal(imports.meta.total, 6);

    // An item edited through /api/products and through the counter is one
    // history under one entity.
    const items = (await root.get('/api/audit-logs?entity=item&action=create&pageSize=200')).body;
    assert.ok(items.data.some((r: { meta: { via?: string } | null }) => r.meta?.via === '/api/products'));
    assert.ok(items.data.some((r: { meta: unknown }) => r.meta === null));
  });

  it('searches the summary', async () => {
    const body = (await root.get(`/api/audit-logs?search=${encodeURIComponent('джавлон')}&pageSize=200`)).body;
    assert.ok(body.meta.total >= 5, 'case-insensitive');
    assert.ok(body.data.every((r: { summary: string }) => r.summary.toLowerCase().includes('джавлон')));

    const money = (await root.get(`/api/audit-logs?search=${encodeURIComponent('450 000')}`)).body;
    assert.ok(money.meta.total >= 1, 'amounts are searchable with an ordinary space');
  });

  it('filters by inclusive dates', async () => {
    const today = toIsoDate(new Date());
    const all = await auditCount();
    assert.equal((await root.get(`/api/audit-logs?from=${today}&to=${today}`)).body.meta.total, all);
    assert.equal((await root.get('/api/audit-logs?to=2020-01-01')).body.meta.total, 0);
    assert.equal((await root.get('/api/audit-logs?from=2999-01-01')).body.meta.total, 0);

    // Backdate one row (bypassing the guard, as only the table owner can) to
    // prove the bounds are inclusive on the calendar day.
    await query(`ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_mutation`);
    try {
      await query(`UPDATE audit_log SET occurred_at = '2026-03-31 23:30' WHERE id = 1`);
    } finally {
      await query(`ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_mutation`);
    }
    const march = (await root.get('/api/audit-logs?from=2026-03-31&to=2026-03-31')).body;
    assert.deepEqual(march.data.map((r: { id: string }) => r.id), ['1']);
    assert.equal((await root.get('/api/audit-logs?from=2026-04-01&to=2026-04-01')).body.meta.total, 0);
  });

  it('rejects bad filters with 400', async () => {
    for (const qs of ['entity=user', 'action=erase', 'user_id=abc', 'from=2026-02-31', 'from=2026-03-02&to=2026-03-01', 'pageSize=0']) {
      const response = await root.get(`/api/audit-logs?${qs}`);
      assert.equal(response.status, 400, qs);
      assert.equal(response.body.error.code, 'bad_request');
    }
  });
});

describe('GET /api/audit-logs/:id', () => {
  it('returns before and after in full, with the fields that changed', async () => {
    const list = (await root.get(`/api/audit-logs?entity=sale&entity_id=${ids.sale}&action=update`)).body;
    const response = await root.get(`/api/audit-logs/${list.data[0].id}`);
    assert.equal(response.status, 200, response.text);
    const { entry } = response.body;
    assert.equal(entry.entity, 'sale');
    assert.equal(entry.user.fullName, 'Шерзод Root');
    assert.equal(entry.before.items[0].qty, 10);
    assert.equal(entry.after.items[0].qty, 8);
    assert.deepEqual(entry.changedFields, ['items']);
  });

  it('has no changed fields for a create', async () => {
    const list = (await root.get(`/api/audit-logs?entity=sale&entity_id=${ids.sale}&action=create`)).body;
    const { entry } = (await root.get(`/api/audit-logs/${list.data[0].id}`)).body;
    assert.equal(entry.before, null);
    assert.equal(entry.after.id, ids.sale);
    assert.deepEqual(entry.changedFields, []);
  });

  it('is 404 for an unknown id and 400 for a malformed one', async () => {
    assert.equal((await root.get('/api/audit-logs/999999')).status, 404);
    assert.equal((await root.get('/api/audit-logs/abc')).status, 400);
  });
});

describe('helpers', () => {
  it('formats money with plain spaces', () => {
    assert.equal(formatMoney(450000), '450 000');
    assert.equal(formatMoney(1250000.5), '1 250 000,5');
    assert.equal(formatMoney('1000.0000'), '1 000');
    assert.equal(formatMoney(-5000), '-5 000');
    assert.equal(formatMoney(999), '999');
  });

  it('diffs top-level fields', () => {
    assert.deepEqual(changedFields({ a: 1, b: [1], c: 'x' }, { a: 1, b: [2], d: true }), ['b', 'c', 'd']);
    assert.deepEqual(changedFields(null, { a: 1 }), []);
  });
});
