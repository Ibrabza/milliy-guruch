import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import type TestAgent from 'supertest/lib/agent.js';

import { query } from '../src/db/pool.ts';
import { matchSupplier, renameNotice } from '../src/domain/supplierImport.ts';
import { closeDatabase, createTestUser, loginAs, resetDatabase } from './helpers.ts';

after(closeDatabase);

/**
 * The three supplier imports.
 *
 * The rule worth the most attention is the matching one, and it is the opposite
 * of the client side: **the phone is the identity**. A row whose phone matches
 * is added to that supplier even when the name differs; a row whose phone does
 * not match is a new supplier even when the name is one already on file. Two
 * businesses can share a name, and one business is routinely written three
 * ways, so the name is the unreliable field.
 *
 * After that, the same property the sales import turns on: imported deliveries
 * move no stock. It matters more here -- an over-large sales import fails
 * loudly because stock cannot go negative, while an over-large purchase import
 * would silently inflate the warehouse.
 */

let root: TestAgent;
let clerk: TestAgent;

async function xlsx(rows: (string | number | Date | null)[][]): Promise<Buffer> {
  const data: Row[] = rows.map((row) =>
    row.map((cell) => {
      if (cell === null) return null;
      if (cell instanceof Date) return { value: cell, type: Date, format: 'dd.mm.yyyy' };
      if (typeof cell === 'number') return { value: cell, type: Number };
      return { value: cell, type: String };
    }),
  );
  return writeXlsxFile(data, { sheet: 'Лист' }).toBuffer();
}

const BALANCES = ['Name', 'phone number', 'loan of user', 'paid', 'total amount of trade'];
const SUPPLIES = ['Date', 'Supplier name', 'item', 'amount', 'price per unit', 'total price'];
const PAYMENTS = ['Date', 'name supplier', 'amount'];

async function post(
  agent: TestAgent,
  path: string,
  file: Buffer,
  qs = '',
): Promise<{ status: number; body: any }> {
  const response = await agent
    .post(`/api/wholesale/${path}${qs}`)
    .set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .send(file);
  return { status: response.status, body: response.body };
}

const importBalances = (file: Buffer, qs = '', agent = root) =>
  post(agent, 'suppliers/import', file, qs);
const importSupplies = (file: Buffer, qs = '', agent = root) =>
  post(agent, 'incomes/import', file, qs);
const importPayments = (file: Buffer, qs = '', agent = root) =>
  post(agent, 'supplier-payments/import', file, qs);

/** The supplier page: name, phone and the two totals, computed server-side. */
async function suppliers() {
  const response = await root.get('/api/wholesale/suppliers');
  assert.equal(response.status, 200, response.text);
  return response.body;
}

async function snapshot() {
  return (await root.get('/api/wholesale')).body;
}

before(async () => {
  await resetDatabase();
  root = await loginAs(await createTestUser({ email: 'root@sup.test', role: 'root_admin' }));
  clerk = await loginAs(await createTestUser({ email: 'clerk@sup.test', role: 'accountant' }));
});

beforeEach(async () => {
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
    await query('DELETE FROM inventory_adjustment_lines');
    await query('DELETE FROM inventory_adjustments');
    await query('DELETE FROM goods_receipt_lines');
    await query('DELETE FROM goods_receipts');
    await query('DELETE FROM products');
    await query('DELETE FROM product_categories');
    await query('DELETE FROM customers');
    await query('DELETE FROM suppliers');
  } finally {
    await query('ALTER TABLE stock_movements ENABLE TRIGGER USER');
  }
});

describe('the matching rule', () => {
  const byPhone = new Map([['901234567', 'supplier-1']]);
  const byName = new Map([['агро импорт', 'supplier-1']]);

  it('matches on the phone even when the name is different', () => {
    assert.deepEqual(matchSupplier('901234567', 'совсем другое имя', byPhone, byName), {
      kind: 'phone',
      id: 'supplier-1',
    });
  });

  it('does NOT fall back to the name when the phone is present and unknown', () => {
    // This is the requirement's other half: same name, different phone means a
    // different business. Falling through to the name here would merge two.
    assert.deepEqual(matchSupplier('907777777', 'агро импорт', byPhone, byName), {
      kind: 'none',
    });
  });

  it('falls back to the name only when the row carries no phone', () => {
    assert.deepEqual(matchSupplier('', 'агро импорт', byPhone, byName), {
      kind: 'name',
      id: 'supplier-1',
    });
    assert.deepEqual(matchSupplier('', 'кто-то ещё', byPhone, byName), { kind: 'none' });
  });

  it('says so when a phone matched under a different name', () => {
    assert.ok(renameNotice('Агро Импорт', 'Агро Импорт ООО'));
    assert.equal(renameNotice('Агро Импорт', ' агро импорт '), undefined);
  });
});

describe('importing supplier balances', () => {
  it('creates suppliers with their opening figures', async () => {
    const { status, body } = await importBalances(
      await xlsx([
        BALANCES,
        ['Агро Импорт', '+998901234567', 2_500_000, 9_500_000, 12_000_000],
        ['Бета Трейд', '998907778899', 0, 4_000_000, 4_000_000],
      ]),
    );

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.imported, 2);
    assert.deepEqual(body.suppliersCreated.sort(), ['Агро Импорт', 'Бета Трейд']);

    const page = await suppliers();
    const agro = page.suppliers.find((s: { name: string }) => s.name === 'Агро Импорт');
    assert.equal(agro.totalToPay, 12_000_000, 'the opening figures reach the supplier page');
    assert.equal(agro.totalPaid, 9_500_000);
    assert.equal(agro.balance, 2_500_000);
    assert.equal(page.totals.balance, 2_500_000);
  });

  it('adds to the existing supplier when the phone matches but the name differs', async () => {
    await root
      .post('/api/wholesale/suppliers')
      .send({ name: 'Агро Импорт', phone: '+998901234567' });

    const { body } = await importBalances(
      await xlsx([BALANCES, ['АГРО ИМПОРТ ООО', '998 90 123 45 67', 0, 1_000_000, 3_000_000]]),
    );

    assert.deepEqual(body.suppliersCreated, [], 'nobody new');
    assert.equal(body.suppliersUpdated, 1);
    assert.ok(body.rows[0].warning, 'and the name difference is surfaced');

    const page = await suppliers();
    assert.equal(page.suppliers.length, 1, 'no duplicate');
    assert.equal(page.suppliers[0].name, 'Агро Импорт', 'the existing name is kept');
    assert.equal(page.suppliers[0].totalToPay, 3_000_000);
  });

  it('creates a new supplier when the name matches but the phone differs', async () => {
    await root
      .post('/api/wholesale/suppliers')
      .send({ name: 'Агро Импорт', phone: '+998901234567' });

    const { body } = await importBalances(
      await xlsx([BALANCES, ['Агро Импорт', '998905555555', 0, 0, 1_000_000]]),
    );

    assert.deepEqual(body.suppliersCreated, ['Агро Импорт']);

    const page = await suppliers();
    assert.equal(page.suppliers.length, 2, 'two businesses that happen to share a name');
  });

  it('matches by name when the row has no phone at all', async () => {
    await root.post('/api/wholesale/suppliers').send({ name: 'Агро Импорт', phone: '+998901234567' });

    const { body } = await importBalances(
      await xlsx([BALANCES, ['  агро   импорт ', '', 0, 500_000, 500_000]]),
    );

    assert.deepEqual(body.suppliersCreated, []);
    assert.equal((await suppliers()).suppliers.length, 1);
  });

  it('accumulates, so a second import doubles', async () => {
    const file = await xlsx([BALANCES, ['Агро', '998901234567', 0, 1_000_000, 3_000_000]]);

    await importBalances(file);
    await importBalances(file);

    const page = await suppliers();
    assert.equal(page.suppliers.length, 1);
    assert.equal(page.suppliers[0].totalToPay, 6_000_000);
    assert.equal(page.suppliers[0].totalPaid, 2_000_000);
  });

  it('adds opening figures to deliveries recorded here, rather than replacing them', async () => {
    await importBalances(
      await xlsx([BALANCES, ['Агро', '998901234567', 0, 0, 1_000_000]]),
    );

    const supplierId = (await suppliers()).suppliers[0].id;
    const type = await root.post('/api/wholesale/item-types').send({ name: 'Крупы' });
    const item = await root
      .post('/api/wholesale/items')
      .send({ name: 'Рис', typeId: type.body.itemType.id, unit: 'кг' });
    await root.post('/api/wholesale/incomes').send({
      itemId: item.body.item.id,
      qty: 10,
      price: 50_000,
      date: '2026-08-01',
      supplierId,
    });

    const page = await suppliers();
    assert.equal(page.suppliers[0].totalToPay, 1_500_000, '1 000 000 opening + 500 000 delivered');
  });

  it('skips bad rows and imports the rest', async () => {
    const { body } = await importBalances(
      await xlsx([
        BALANCES,
        ['Хороший', '998901111111', 0, 100, 100],
        ['', '998902222222', 0, 100, 100],
        ['Нечисло', '998903333333', 0, 'около 500', 100],
        [null, null, null, null, null],
        ['Тоже хороший', '998904444444', 0, 200, 200],
      ]),
    );

    assert.equal(body.imported, 2);
    assert.equal(body.skipped, 2);
    assert.match(body.rows.find((r: { row: number }) => r.row === 3).error, /названия/i);
  });

  it('reports a debt column that does not reconcile, but imports the row', async () => {
    const { body } = await importBalances(
      await xlsx([BALANCES, ['Агро', '998901234567', 999_999, 1_000_000, 3_000_000]]),
    );

    assert.equal(body.imported, 1);
    assert.ok(body.rows[0].warning);
    assert.equal((await suppliers()).suppliers[0].balance, 2_000_000, 'total − paid wins');
  });

  it('rejects a file missing a column, writing nothing', async () => {
    const { status } = await importBalances(await xlsx([['Name', 'phone number'], ['Агро', '998']]));
    assert.equal(status, 400);
    assert.equal((await suppliers()).suppliers.length, 0);
  });
});

describe('importing a delivery history', () => {
  async function stockedItem(): Promise<string> {
    const type = await root.post('/api/wholesale/item-types').send({ name: 'Крупы' });
    const item = await root
      .post('/api/wholesale/items')
      .send({ name: 'Рис', typeId: type.body.itemType.id, unit: 'кг' });
    const supplier = await root
      .post('/api/wholesale/suppliers')
      .send({ name: 'Существующий', phone: '+998900000000' });
    await root.post('/api/wholesale/incomes').send({
      itemId: item.body.item.id,
      qty: 100,
      price: 1000,
      date: '2026-07-01',
      supplierId: supplier.body.supplier.id,
    });
    return item.body.item.id;
  }

  it('creates deliveries, suppliers and items', async () => {
    const { status, body } = await importSupplies(
      await xlsx([
        SUPPLIES,
        ['2026-08-01', 'Агро Импорт', 'Рис Лазер', 100, 10_000, 1_000_000],
        ['2026-08-05', 'Бета', 'Мешки', 500, 1000, 500_000],
      ]),
    );

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.imported, 2);
    assert.equal(body.documentsCreated, 2);
    assert.deepEqual(body.suppliersCreated.sort(), ['Агро Импорт', 'Бета']);
    assert.deepEqual(body.itemsCreated.sort(), ['Мешки', 'Рис Лазер']);
    assert.equal(body.totalValue, 1_500_000);

    assert.equal((await snapshot()).incomes.length, 2);
  });

  it('groups rows sharing a supplier and a date into one delivery', async () => {
    const { body } = await importSupplies(
      await xlsx([
        SUPPLIES,
        ['2026-08-01', 'Агро', 'Рис', 100, 10_000, 1_000_000],
        ['2026-08-01', 'Агро', 'Мешки', 50, 1000, 50_000],
        ['2026-08-02', 'Агро', 'Рис', 10, 10_000, 100_000],
      ]),
    );

    assert.equal(body.documentsCreated, 2, 'two days, not three rows');
    assert.equal(body.imported, 3);

    const { rows } = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM goods_receipts`,
    );
    assert.equal(rows[0]?.n, '2');
  });

  it('raises what the supplier is owed', async () => {
    await importSupplies(
      await xlsx([SUPPLIES, ['2026-08-01', 'Агро', 'Рис', 100, 10_000, 1_000_000]]),
    );

    const page = await suppliers();
    assert.equal(page.suppliers[0].totalToPay, 1_000_000);
    assert.equal(page.suppliers[0].balance, 1_000_000, 'nothing paid yet');
  });

  it('moves no stock, because the goods arrived before this system existed', async () => {
    await stockedItem();
    assert.equal((await snapshot()).items[0].quantity, 100);

    await importSupplies(
      await xlsx([SUPPLIES, ['2026-08-01', 'Агро', 'Рис', 5000, 10_000, 50_000_000]]),
    );

    assert.equal(
      (await snapshot()).items[0].quantity,
      100,
      'the shelf is untouched -- 5000 kg of history did not appear on it',
    );

    const { rows } = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM stock_movements WHERE ref_type = 'goods_receipt'`,
    );
    assert.equal(rows[0]?.n, '1', 'only the one real delivery wrote movements');
  });

  /**
   * The mirror of the sales-import bug, and worse: removing stock that was
   * never added leaves the warehouse short with nothing to signal it.
   */
  it('does not remove stock when an imported delivery is deleted', async () => {
    await stockedItem();
    await importSupplies(
      await xlsx([SUPPLIES, ['2026-08-01', 'Агро', 'Рис', 40, 10_000, 400_000]]),
    );

    const imported = (await snapshot()).incomes.find(
      (i: { qty: number }) => i.qty === 40,
    );
    const deleted = await root.delete(`/api/wholesale/incomes/${imported.id}`);

    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(
      (await snapshot()).items[0].quantity,
      100,
      'still 100 -- nothing was taken off a shelf it never went onto',
    );
  });

  it('still reverses stock for a real counter delivery', async () => {
    await stockedItem();
    const real = (await snapshot()).incomes[0];

    await root.delete(`/api/wholesale/incomes/${real.id}`);

    assert.equal((await snapshot()).items[0].quantity, 0, 'a real delivery still reverses');
  });

  it('marks imported receipts so a bad batch can be found', async () => {
    await importSupplies(await xlsx([SUPPLIES, ['2026-08-01', 'Агро', 'Рис', 1, 100, 100]]));

    const { rows } = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM goods_receipts WHERE imported_at IS NOT NULL`,
    );
    assert.equal(rows[0]?.n, '1');
  });

  it('skips a row it cannot read and names it', async () => {
    const { body } = await importSupplies(
      await xlsx([
        SUPPLIES,
        ['2026-08-01', 'Агро', 'Рис', 1, 100, 100],
        ['вчера', 'Агро', 'Рис', 1, 100, 100],
        ['2026-08-01', 'Агро', '', 1, 100, 100],
        ['2026-08-01', 'Агро', 'Рис', 0, 100, 0],
      ]),
    );

    assert.equal(body.imported, 1);
    assert.equal(body.skipped, 3);
    assert.match(body.rows.find((r: { row: number }) => r.row === 3).error, /Дата/);
  });
});

describe('importing a payment history', () => {
  it('creates payments and settles what is owed', async () => {
    await importSupplies(
      await xlsx([SUPPLIES, ['2026-08-01', 'Агро', 'Рис', 100, 10_000, 1_000_000]]),
    );
    assert.equal((await suppliers()).suppliers[0].balance, 1_000_000);

    const { status, body } = await importPayments(
      await xlsx([
        PAYMENTS,
        ['2026-08-10', 'Агро', 600_000],
        ['15.08.2026', 'Агро', 400_000],
      ]),
    );

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.imported, 2);
    assert.equal(body.documentsCreated, 2);
    assert.equal(body.totalValue, 1_000_000);

    const page = await suppliers();
    assert.equal(page.suppliers[0].totalPaid, 1_000_000);
    assert.equal(page.suppliers[0].balance, 0, 'the debt is cleared');
  });

  it('creates a supplier named only in a payment file', async () => {
    const { body } = await importPayments(
      await xlsx([PAYMENTS, ['2026-08-10', 'Совсем Новый', 250_000]]),
    );

    assert.deepEqual(body.suppliersCreated, ['Совсем Новый']);
    assert.equal((await suppliers()).suppliers[0].totalPaid, 250_000);
  });

  it('lists them as standalone payments, not attached to a delivery', async () => {
    await importPayments(await xlsx([PAYMENTS, ['2026-08-10', 'Агро', 250_000]]));

    const snap = await snapshot();
    assert.equal(snap.supplierPayments.length, 1);
    assert.equal(snap.supplierPayments[0].amount, 250_000);
    assert.equal(snap.supplierPayments[0].date, '2026-08-10');
  });

  it('refuses a zero or negative amount', async () => {
    const { body } = await importPayments(
      await xlsx([
        PAYMENTS,
        ['2026-08-10', 'Агро', 0],
        ['2026-08-10', 'Агро', -500],
        ['2026-08-10', 'Агро', 100],
      ]),
    );

    assert.equal(body.imported, 1);
    assert.equal(body.skipped, 2);
  });

  it('marks imported payments so a bad batch can be found', async () => {
    await importPayments(await xlsx([PAYMENTS, ['2026-08-10', 'Агро', 100]]));

    const { rows } = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM supplier_payments WHERE imported_at IS NOT NULL`,
    );
    assert.equal(rows[0]?.n, '1');
  });
});

describe('checking before committing', () => {
  it('previews each of the three without writing', async () => {
    const cases: [string, Buffer][] = [
      ['suppliers/import', await xlsx([BALANCES, ['Агро', '998901234567', 0, 1, 2]])],
      ['incomes/import', await xlsx([SUPPLIES, ['2026-08-01', 'Агро', 'Рис', 1, 100, 100]])],
      ['supplier-payments/import', await xlsx([PAYMENTS, ['2026-08-10', 'Агро', 100]])],
    ];

    for (const [path, file] of cases) {
      const { body } = await post(root, path, file, '?dryRun=true');
      assert.equal(body.dryRun, true, path);
      assert.equal((await suppliers()).suppliers.length, 0, `${path} wrote nothing`);
    }
  });

  it('agrees with the real run', async () => {
    const file = await xlsx([
      BALANCES,
      ['Агро', '998901234567', 0, 1_000_000, 3_000_000],
      ['', '', 0, 0, 0],
    ]);

    const preview = (await importBalances(file, '?dryRun=true')).body;
    const real = (await importBalances(file)).body;

    assert.equal(preview.imported, real.imported);
    assert.equal(preview.skipped, real.skipped);
    assert.equal(preview.totalValue, real.totalValue);
  });
});

describe('who may import supplier data', () => {
  const file = () => xlsx([BALANCES, ['Агро', '998901234567', 0, 1, 2]]);

  it('turns an accountant away from all three', async () => {
    for (const path of ['suppliers/import', 'incomes/import', 'supplier-payments/import']) {
      const { status } = await post(clerk, path, await file());
      assert.equal(status, 403, path);
    }
    assert.equal((await suppliers()).suppliers.length, 0);
  });

  it('needs a session', async () => {
    const { default: request } = await import('supertest');
    const { sharedServer } = await import('./helpers.ts');

    const response = await request(sharedServer())
      .post('/api/wholesale/suppliers/import')
      .send(await file());

    assert.equal(response.status, 401);
  });
});
