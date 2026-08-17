import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import type TestAgent from 'supertest/lib/agent.js';

import { query } from '../src/db/pool.ts';
import {
  checkLineTotal,
  mapSalesHeaders,
  parseImportDate,
  parseQuantity,
} from '../src/domain/salesImport.ts';
import { PLACEHOLDER_PHONE } from '../src/services/salesImportService.ts';
import { closeDatabase, createTestUser, loginAs, resetDatabase } from './helpers.ts';

after(closeDatabase);

/**
 * Importing a sales history from a spreadsheet.
 *
 * The half worth the most attention is what these sales *do not* do: they carry
 * no shipment and move no stock, because the goods left before this system
 * existed. Several tests below exist only to pin that, including the one that
 * catches the bug this feature would otherwise have shipped -- deleting an
 * imported sale putting goods back on a shelf they never came off.
 */

let root: TestAgent;
let clerk: TestAgent;

async function xlsx(rows: (string | number | Date | null)[][]): Promise<Buffer> {
  const data: Row[] = rows.map((row) =>
    row.map((cell) => {
      if (cell === null) return null;
      // `format` is required by the writer for a Date cell, and it is also what
      // makes this a genuine date-formatted cell rather than text -- which is the
      // shape a real exported file has, and the one worth testing.
      if (cell instanceof Date) return { value: cell, type: Date, format: 'dd.mm.yyyy' };
      if (typeof cell === 'number') return { value: cell, type: Number };
      return { value: cell, type: String };
    }),
  );
  return writeXlsxFile(data, { sheet: 'Продажи' }).toBuffer();
}

const HEADER = ['Date', 'Client name', 'Item', 'amount', 'price per unit', 'total price'];

async function upload(
  agent: TestAgent,
  file: Buffer,
  qs = '',
): Promise<{ status: number; body: any }> {
  const response = await agent
    .post(`/api/wholesale/sales/import${qs}`)
    .set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .send(file);
  return { status: response.status, body: response.body };
}

async function snapshot() {
  return (await root.get('/api/wholesale')).body;
}

before(async () => {
  await resetDatabase();
  root = await loginAs(await createTestUser({ email: 'root@si.test', role: 'root_admin' }));
  clerk = await loginAs(await createTestUser({ email: 'clerk@si.test', role: 'accountant' }));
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
    await query('DELETE FROM inventory_adjustment_lines');
    await query('DELETE FROM inventory_adjustments');
    await query('DELETE FROM goods_receipt_lines');
    await query('DELETE FROM goods_receipts');
    await query('DELETE FROM products');
    await query('DELETE FROM product_categories');
    await query('DELETE FROM customers');
  } finally {
    await query('ALTER TABLE stock_movements ENABLE TRIGGER USER');
  }
});

describe('reading a sales file written by a person', () => {
  it('finds the columns in any order and either language', () => {
    const { columns, missing } = mapSalesHeaders([
      'Товар',
      'Дата',
      'Клиент',
      'Цена за единицу',
      'Количество',
      'Сумма',
    ]);

    assert.deepEqual(missing, []);
    assert.equal(columns.itemName, 0);
    assert.equal(columns.date, 1);
    assert.equal(columns.clientName, 2);
    assert.equal(columns.price, 3);
    assert.equal(columns.qty, 4);
    assert.equal(columns.total, 5);
  });

  it('treats the total column as optional, since it is derivable', () => {
    const { missing } = mapSalesHeaders(['Date', 'Client name', 'Item', 'amount', 'price']);
    assert.deepEqual(missing, []);
  });

  it('reads a date in each form Excel produces', () => {
    assert.equal(parseImportDate(new Date(2026, 7, 15)), '2026-08-15');
    assert.equal(parseImportDate('2026-08-15'), '2026-08-15');
    assert.equal(parseImportDate('15.08.2026'), '2026-08-15');
    assert.equal(parseImportDate('15/08/2026'), '2026-08-15');
    assert.equal(parseImportDate('5.8.2026'), '2026-08-05');
  });

  it('round-trips a real date-formatted cell, not just a string', async () => {
    // The unit tests above feed parseImportDate a Date directly. This proves
    // the library actually hands one back for a date-formatted cell -- the
    // difference between a rule that is right and a rule that is never reached.
    const { body } = await upload(
      root,
      await xlsx([HEADER, [new Date(2026, 7, 15), 'Джавлон', 'Рис', 1, 100, 100]]),
    );

    assert.equal(body.skipped, 0, JSON.stringify(body.rows));
    assert.equal(body.rows[0].date, '2026-08-15', 'and not a day early');
  });

  it('reads a day-first date as day-first', () => {
    // 03.04.2026 is the third of April here, not the fourth of March. Guessing
    // American order would silently shift a third of the year.
    assert.equal(parseImportDate('03.04.2026'), '2026-04-03');
  });

  it('refuses a date it cannot read rather than inventing one', () => {
    assert.equal(parseImportDate('вчера'), null);
    assert.equal(parseImportDate('31.02.2026'), null, 'February has no 31st');
    assert.equal(parseImportDate(''), null);
    assert.equal(parseImportDate(null), null);
  });

  it('requires a positive quantity', () => {
    assert.equal(parseQuantity('2,5'), 2.5);
    assert.equal(parseQuantity('1 000'), 1000);
    assert.equal(parseQuantity(0), null);
    assert.equal(parseQuantity(-5), null);
    assert.equal(parseQuantity('много'), null);
  });

  it('reports a stated line total that does not match the arithmetic', () => {
    const row = {
      date: '2026-08-01',
      clientName: 'X',
      itemName: 'Y',
      qty: 10,
      price: 9000,
      statedTotal: 90_000,
    };

    assert.equal(checkLineTotal(row), undefined);
    assert.ok(checkLineTotal({ ...row, statedTotal: 99_000 }));
    assert.equal(checkLineTotal({ ...row, statedTotal: undefined }), undefined);
  });
});

describe('importing a sales history', () => {
  it('creates sales, clients and items from nothing', async () => {
    const file = await xlsx([
      HEADER,
      ['2026-08-01', 'Джавлон Ака', 'Рис Лазер', 25, 12_000, 300_000],
      ['2026-08-05', 'Азиз', 'Мешки', 100, 1500, 150_000],
    ]);

    const { status, body } = await upload(root, file);

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.salesCreated, 2);
    assert.equal(body.linesImported, 2);
    assert.equal(body.skipped, 0);
    assert.deepEqual(body.clientsCreated.sort(), ['Азиз', 'Джавлон Ака']);
    assert.deepEqual(body.itemsCreated.sort(), ['Мешки', 'Рис Лазер']);
    assert.equal(body.totalValue, 450_000);

    const snap = await snapshot();
    assert.equal(snap.sales.length, 2);
    assert.equal(snap.clients.length, 2);
  });

  it('gives an invented client the placeholder phone', async () => {
    await upload(root, await xlsx([HEADER, ['2026-08-01', 'Новый', 'Рис', 1, 1000, 1000]]));

    const snap = await snapshot();
    assert.equal(snap.clients[0].phone, PLACEHOLDER_PHONE);
    assert.equal(PLACEHOLDER_PHONE, '00 000 00 00');
  });

  it('matches an existing client by name rather than creating a second', async () => {
    await root.post('/api/wholesale/clients').send({ name: 'Джавлон Ака', phone: '+998901234567' });

    const { body } = await upload(
      root,
      await xlsx([HEADER, ['2026-08-01', '  джавлон   ака ', 'Рис', 1, 1000, 1000]]),
    );

    assert.deepEqual(body.clientsCreated, [], 'nobody new');

    const snap = await snapshot();
    assert.equal(snap.clients.length, 1);
    assert.equal(snap.clients[0].phone, '+998901234567', 'the real phone is untouched');
  });

  it('matches an existing item by name', async () => {
    const type = await root.post('/api/wholesale/item-types').send({ name: 'Крупы' });
    await root
      .post('/api/wholesale/items')
      .send({ name: 'Рис Лазер', typeId: type.body.itemType.id, unit: 'кг' });

    const { body } = await upload(
      root,
      await xlsx([HEADER, ['2026-08-01', 'Клиент', 'рис лазер', 5, 1000, 5000]]),
    );

    assert.deepEqual(body.itemsCreated, []);
    assert.equal((await snapshot()).items.length, 1);
  });

  it('files invented items under an Импорт category, so they can be found', async () => {
    await upload(root, await xlsx([HEADER, ['2026-08-01', 'Клиент', 'Неизвестный', 1, 100, 100]]));

    const snap = await snapshot();
    const type = snap.itemTypes.find((t: { name: string }) => t.name === 'Импорт');
    assert.ok(type, 'an Импорт category should exist');
    assert.equal(snap.items[0].typeId, type.id);
  });

  it('does not leave an empty Импорт category when every item already exists', async () => {
    const type = await root.post('/api/wholesale/item-types').send({ name: 'Крупы' });
    await root
      .post('/api/wholesale/items')
      .send({ name: 'Рис', typeId: type.body.itemType.id, unit: 'кг' });

    await upload(root, await xlsx([HEADER, ['2026-08-01', 'Клиент', 'Рис', 1, 100, 100]]));

    const snap = await snapshot();
    assert.equal(
      snap.itemTypes.find((t: { name: string }) => t.name === 'Импорт'),
      undefined,
    );
  });

  it('groups rows sharing a client and a date into one sale', async () => {
    const file = await xlsx([
      HEADER,
      ['2026-08-01', 'Джавлон', 'Рис', 25, 12_000, 300_000],
      ['2026-08-01', 'Джавлон', 'Мешки', 100, 1500, 150_000],
      ['2026-08-02', 'Джавлон', 'Рис', 5, 12_000, 60_000],
    ]);

    const { body } = await upload(root, file);

    assert.equal(body.salesCreated, 2, 'two days, not three rows');
    assert.equal(body.linesImported, 3);

    const snap = await snapshot();
    const first = snap.sales.find((s: { date: string }) => s.date === '2026-08-01');
    assert.equal(first.items.length, 2, 'both items on one sale');
  });

  it('adds the whole value to what the client owes', async () => {
    await upload(
      root,
      await xlsx([HEADER, ['2026-08-01', 'Джавлон', 'Рис', 25, 12_000, 300_000]]),
    );

    const snap = await snapshot();
    const sale = snap.sales[0];

    assert.equal(sale.paidAtSale, 0, 'an imported sale is unpaid, so it is all debt');
    assert.equal(
      sale.items.reduce((t: number, l: { qty: number; price: number }) => t + l.qty * l.price, 0),
      300_000,
    );
  });

  it('skips a bad row and imports the rest, naming the Excel row', async () => {
    const file = await xlsx([
      HEADER,
      ['2026-08-01', 'Хороший', 'Рис', 1, 100, 100],
      ['вчера', 'Плохая дата', 'Рис', 1, 100, 100],
      ['2026-08-01', '', 'Рис', 1, 100, 100],
      ['2026-08-01', 'Ноль', 'Рис', 0, 100, 0],
      ['2026-08-01', 'Даром', 'Рис', 1, 0, 0],
      [null, null, null, null, null, null],
      ['2026-08-02', 'Тоже хороший', 'Рис', 2, 100, 200],
    ]);

    const { body } = await upload(root, file);

    assert.equal(body.linesImported, 2);
    assert.equal(body.skipped, 4);

    const byRow = (n: number) => body.rows.find((r: { row: number }) => r.row === n);
    assert.match(byRow(3).error, /Дата/);
    assert.match(byRow(4).error, /клиент/i);
    assert.match(byRow(5).error, /Количество/);
    assert.match(byRow(6).error, /Цена/, 'a zero price ships goods for free');
  });

  it('reports a line whose stated total does not match, but imports it', async () => {
    const { body } = await upload(
      root,
      await xlsx([HEADER, ['2026-08-01', 'Джавлон', 'Рис', 10, 9000, 99_999]]),
    );

    assert.equal(body.linesImported, 1);
    assert.ok(body.rows[0].warning);
    assert.equal(body.totalValue, 90_000, 'quantity × price wins');
  });

  it('rejects a file missing a required column, importing nothing', async () => {
    const { status, body } = await upload(
      root,
      await xlsx([['Date', 'Client name'], ['2026-08-01', 'Джавлон']]),
    );

    assert.equal(status, 400);
    assert.equal((await snapshot()).sales.length, 0);
  });

  it('rejects something that is not a spreadsheet', async () => {
    const { status } = await upload(root, Buffer.from('date,client\n2026-08-01,Javlon'));
    assert.equal(status, 400);
  });
});

/**
 * The property this whole feature turns on.
 */
describe('imported sales and the stock ledger', () => {
  async function stockedItem(): Promise<string> {
    const type = await root.post('/api/wholesale/item-types').send({ name: 'Крупы' });
    const item = await root
      .post('/api/wholesale/items')
      .send({ name: 'Рис', typeId: type.body.itemType.id, unit: 'кг' });
    await root
      .post('/api/wholesale/incomes')
      .send({ itemId: item.body.item.id, qty: 100, price: 1000, date: '2026-07-01' });
    return item.body.item.id;
  }

  it('moves no stock, because the goods left before this system existed', async () => {
    await stockedItem();
    const before = (await snapshot()).items[0].quantity;
    assert.equal(before, 100);

    await upload(root, await xlsx([HEADER, ['2026-08-01', 'Джавлон', 'Рис', 25, 12_000, 300_000]]));

    assert.equal((await snapshot()).items[0].quantity, 100, 'the shelf is untouched');

    const { rows } = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM shipments`,
    );
    assert.equal(rows[0]?.n, '0', 'and no shipment was written');
  });

  it('imports a history far larger than current stock, which is the point', async () => {
    await stockedItem();

    // 5000 kg sold historically against 100 kg on the shelf. A real shipment
    // would fail the non-negative balance constraint and take the whole import
    // with it.
    const { status, body } = await upload(
      root,
      await xlsx([HEADER, ['2026-08-01', 'Джавлон', 'Рис', 5000, 12_000, 60_000_000]]),
    );

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.linesImported, 1);
    assert.equal((await snapshot()).items[0].quantity, 100);
  });

  /**
   * The bug this feature would have shipped.
   *
   * deleteSale reversed stock from the order lines unconditionally, so deleting
   * an imported sale credited the warehouse with goods that never came off it --
   * inventing inventory, which is the one direction of error the ledger exists
   * to prevent.
   */
  it('does not invent stock when an imported sale is deleted', async () => {
    await stockedItem();
    await upload(root, await xlsx([HEADER, ['2026-08-01', 'Джавлон', 'Рис', 25, 12_000, 300_000]]));

    const sale = (await snapshot()).sales[0];
    const deleted = await root.delete(`/api/wholesale/sales/${sale.id}`);

    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(
      (await snapshot()).items[0].quantity,
      100,
      'still 100 -- nothing was returned to the shelf, because nothing left it',
    );

    const { rows } = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM inventory_adjustments`,
    );
    assert.equal(rows[0]?.n, '0', 'and no compensating adjustment was posted');
  });

  it('still reverses stock for a real counter sale', async () => {
    const itemId = await stockedItem();
    const clientRes = await root
      .post('/api/wholesale/clients')
      .send({ name: 'Джавлон', phone: '+998901234567' });

    const sale = await root.post('/api/wholesale/sales').send({
      clientId: clientRes.body.client.id,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId, qty: 10, price: 12_000 }],
    });

    assert.equal((await snapshot()).items[0].quantity, 90);

    await root.delete(`/api/wholesale/sales/${sale.body.sale.id}`);
    assert.equal(
      (await snapshot()).items[0].quantity,
      100,
      'a sale that moved stock still puts it back',
    );
  });

  it('marks imported orders so a bad batch can be found', async () => {
    await upload(root, await xlsx([HEADER, ['2026-08-01', 'Джавлон', 'Рис', 1, 100, 100]]));

    const { rows } = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM sales_orders WHERE imported_at IS NOT NULL`,
    );
    assert.equal(rows[0]?.n, '1');
  });
});

describe('checking before committing', () => {
  it('reports what would happen and writes nothing', async () => {
    const file = await xlsx([
      HEADER,
      ['2026-08-01', 'Джавлон', 'Рис', 25, 12_000, 300_000],
      ['2026-08-01', 'Азиз', 'Мешки', 10, 1500, 15_000],
    ]);

    const { body } = await upload(root, file, '?dryRun=true');

    assert.equal(body.dryRun, true);
    assert.equal(body.salesCreated, 2);
    assert.equal(body.clientsCreated.length, 2);
    assert.equal(body.itemsCreated.length, 2);

    const snap = await snapshot();
    assert.equal(snap.sales.length, 0, 'nothing written');
    assert.equal(snap.clients.length, 0);
    assert.equal(snap.items.length, 0);
  });

  it('agrees with the real run', async () => {
    const file = await xlsx([
      HEADER,
      ['2026-08-01', 'Джавлон', 'Рис', 25, 12_000, 300_000],
      ['вчера', 'Плохая', 'Рис', 1, 1, 1],
    ]);

    const preview = (await upload(root, file, '?dryRun=true')).body;
    const real = (await upload(root, file)).body;

    assert.equal(preview.salesCreated, real.salesCreated);
    assert.equal(preview.linesImported, real.linesImported);
    assert.equal(preview.skipped, real.skipped);
    assert.equal(preview.totalValue, real.totalValue);
  });
});

describe('who may import sales', () => {
  const file = () => xlsx([HEADER, ['2026-08-01', 'Джавлон', 'Рис', 1, 100, 100]]);

  it('turns away an accountant', async () => {
    assert.equal((await upload(clerk, await file())).status, 403);
    assert.equal((await snapshot()).sales.length, 0);
  });

  it('needs a session', async () => {
    const { default: request } = await import('supertest');
    const { sharedServer } = await import('./helpers.ts');

    const response = await request(sharedServer())
      .post('/api/wholesale/sales/import')
      .send(await file());

    assert.equal(response.status, 401);
  });
});

/**
 * Client payment history — the sixth import, and the mirror of the supplier one.
 *
 * Sales create debt; these take it away. Together they are the whole of a
 * client's balance, which is why both had to exist: importing only the sales
 * half would show every migrated client owing far more than they do.
 */
describe('importing a client payment history', () => {
  const PAYMENTS = ['Date', 'Client name', 'amount'];

  async function importPayments(file: Buffer, qs = '', agent: TestAgent = root) {
    const response = await agent
      .post(`/api/wholesale/payments/import${qs}`)
      .set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .send(file);
    return { status: response.status, body: response.body };
  }

  it('creates payments and reduces what the client owes', async () => {
    await upload(
      root,
      await xlsx([HEADER, ['2026-08-01', 'Джавлон', 'Рис', 25, 12_000, 300_000]]),
    );

    const { status, body } = await importPayments(
      await xlsx([
        PAYMENTS,
        ['2026-08-10', 'Джавлон', 200_000],
        ['15.08.2026', 'Джавлон', 50_000],
      ]),
    );

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.imported, 2);
    assert.equal(body.paymentsCreated, 2);
    assert.equal(body.totalValue, 250_000);

    const snap = await snapshot();
    assert.equal(snap.payments.length, 2, 'listed as standalone payments');
    assert.equal(snap.payments[0].date, '2026-08-15', 'newest first');
  });

  it('creates a client named only in a payment file, with the placeholder phone', async () => {
    const { body } = await importPayments(
      await xlsx([PAYMENTS, ['2026-08-10', 'Совсем Новый', 250_000]]),
    );

    assert.deepEqual(body.clientsCreated, ['Совсем Новый']);
    const snap = await snapshot();
    assert.equal(snap.clients[0].phone, PLACEHOLDER_PHONE);
  });

  it('matches an existing client by name rather than creating a second', async () => {
    await root.post('/api/wholesale/clients').send({ name: 'Джавлон', phone: '+998901234567' });

    const { body } = await importPayments(
      await xlsx([PAYMENTS, ['2026-08-10', '  джавлон ', 100_000]]),
    );

    assert.deepEqual(body.clientsCreated, []);
    const snap = await snapshot();
    assert.equal(snap.clients.length, 1);
    assert.equal(snap.clients[0].phone, '+998901234567', 'the real phone is untouched');
  });

  it('refuses a zero or negative amount and names the row', async () => {
    const { body } = await importPayments(
      await xlsx([
        PAYMENTS,
        ['2026-08-10', 'Джавлон', 0],
        ['2026-08-10', 'Джавлон', -500],
        ['вчера', 'Джавлон', 100],
        ['2026-08-10', '', 100],
        ['2026-08-10', 'Джавлон', 100],
      ]),
    );

    assert.equal(body.imported, 1);
    assert.equal(body.skipped, 4);
    assert.match(body.rows.find((r: { row: number }) => r.row === 2).error, /больше нуля/);
    assert.match(body.rows.find((r: { row: number }) => r.row === 4).error, /Дата/);
  });

  it('rejects a file missing a column, writing nothing', async () => {
    const { status } = await importPayments(
      await xlsx([['Date', 'Client name'], ['2026-08-10', 'Джавлон']]),
    );

    assert.equal(status, 400);
    assert.equal((await snapshot()).payments.length, 0);
  });

  it('marks imported payments so a bad batch can be found', async () => {
    await importPayments(await xlsx([PAYMENTS, ['2026-08-10', 'Джавлон', 100]]));

    const { rows } = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM customer_payments WHERE imported_at IS NOT NULL`,
    );
    assert.equal(rows[0]?.n, '1');
  });

  it('previews without writing', async () => {
    const file = await xlsx([PAYMENTS, ['2026-08-10', 'Джавлон', 100_000]]);

    const { body } = await importPayments(file, '?dryRun=true');

    assert.equal(body.dryRun, true);
    assert.equal(body.paymentsCreated, 1);
    assert.equal(body.clientsCreated.length, 1);

    const snap = await snapshot();
    assert.equal(snap.payments.length, 0, 'nothing written');
    assert.equal(snap.clients.length, 0);
  });

  it('turns away an accountant', async () => {
    const { status } = await importPayments(
      await xlsx([PAYMENTS, ['2026-08-10', 'Джавлон', 100]]),
      '',
      clerk,
    );

    assert.equal(status, 403);
    assert.equal((await snapshot()).payments.length, 0);
  });
});
