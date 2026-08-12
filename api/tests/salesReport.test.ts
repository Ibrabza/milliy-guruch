import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { unzipSync, strFromU8 } from 'fflate';
import type TestAgent from 'supertest/lib/agent.js';

import { query } from '../src/db/pool.ts';
import { totalsOf } from '../src/domain/salesReport.ts';
import { salesReportFilename, salesReportToXlsx } from '../src/services/salesReportXlsx.ts';
import { closeDatabase, createTestUser, loginAs, resetDatabase } from './helpers.ts';

after(closeDatabase);

/**
 * The client statement: what one client bought over a range, and the .xlsx of
 * it.
 *
 * The document is handed to a customer, so the failures that matter are the
 * ones they would notice and we would not: a range that quietly drops its last
 * day, a total that disagrees with the column above it, a cancelled sale still
 * being charged for. Each has a test.
 *
 * The spreadsheet itself is verified by unzipping it and reading the XML rather
 * than by trusting the library. An .xlsx is a zip of XML parts, and `fflate`
 * comes with the writer, so this costs nothing and is the difference between
 * "a file was produced" and "the file says what we meant".
 */

let client: TestAgent;

interface Fixture {
  clientId: string;
  otherClientId: string;
  riceId: string;
  sacksId: string;
}

async function seed(): Promise<Fixture> {
  const type = await client.post('/api/wholesale/item-types').send({ name: 'Крупы' });
  const rice = await client
    .post('/api/wholesale/items')
    .send({ name: 'Рис Лазер', typeId: type.body.itemType.id, unit: 'кг' });
  const sacks = await client
    .post('/api/wholesale/items')
    .send({ name: 'Мешки', typeId: type.body.itemType.id, unit: 'шт' });

  for (const id of [rice.body.item.id, sacks.body.item.id]) {
    await client
      .post('/api/wholesale/incomes')
      .send({ itemId: id, qty: 10_000, price: 1000, date: '2026-07-01' });
  }

  const buyer = await client
    .post('/api/wholesale/clients')
    .send({ name: 'Джавлон Ака', phone: '+998901234567' });
  const other = await client
    .post('/api/wholesale/clients')
    .send({ name: 'Кто-то Другой', phone: '+998900000000' });

  return {
    clientId: buyer.body.client.id,
    otherClientId: other.body.client.id,
    riceId: rice.body.item.id,
    sacksId: sacks.body.item.id,
  };
}

async function clearCounter(): Promise<void> {
  await query('ALTER TABLE stock_movements DISABLE TRIGGER USER');
  try {
    await query('DELETE FROM customer_payments');
    await query('DELETE FROM supplier_payments');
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

before(async () => {
  await resetDatabase();
  client = await loginAs(await createTestUser({ email: 'root@rep.test', role: 'root_admin' }));
});

async function report(clientId: string, from: string, to: string) {
  const response = await client.get(
    `/api/wholesale/clients/${clientId}/report?from=${from}&to=${to}`,
  );
  assert.equal(response.status, 200, response.text);
  return response.body;
}

describe('the client statement', () => {
  let f: Fixture;

  beforeEach(async () => {
    await clearCounter();
    f = await seed();

    const sales = [
      { date: '2026-08-01', items: [{ itemId: f.riceId, qty: 25, price: 12_000 }] },
      {
        date: '2026-08-15',
        items: [
          { itemId: f.riceId, qty: 10, price: 12_000 },
          { itemId: f.sacksId, qty: 100, price: 1500 },
        ],
      },
      { date: '2026-08-31', items: [{ itemId: f.sacksId, qty: 20, price: 1500 }] },
      { date: '2026-09-02', items: [{ itemId: f.riceId, qty: 5, price: 12_000 }] },
    ];

    for (const sale of sales) {
      const response = await client
        .post('/api/wholesale/sales')
        .send({ clientId: f.clientId, paidAtSale: 0, ...sale });
      assert.equal(response.status, 201, response.text);
    }

    // Somebody else's purchase, which must never appear on this client's
    // statement.
    await client.post('/api/wholesale/sales').send({
      clientId: f.otherClientId,
      date: '2026-08-10',
      paidAtSale: 0,
      items: [{ itemId: f.riceId, qty: 999, price: 12_000 }],
    });
  });

  it('lists one row per line, oldest first, with the line total', async () => {
    const body = await report(f.clientId, '2026-08-01', '2026-08-31');

    assert.equal(body.rows.length, 4, 'three sales, one of which has two lines');
    assert.deepEqual(
      body.rows.map((r: { date: string; itemName: string }) => [r.date, r.itemName]),
      [
        ['2026-08-01', 'Рис Лазер'],
        ['2026-08-15', 'Рис Лазер'],
        ['2026-08-15', 'Мешки'],
        ['2026-08-31', 'Мешки'],
      ],
      'ascending, because a statement reads from the start of the period',
    );

    const first = body.rows[0];
    assert.equal(first.price, 12_000);
    assert.equal(first.qty, 25);
    assert.equal(first.total, 300_000);
    assert.equal(first.unit, 'кг', 'a quantity without its unit is ambiguous on paper');
  });

  it('totals the column, and the total equals the rows above it', async () => {
    const body = await report(f.clientId, '2026-08-01', '2026-08-31');

    // 300 000 + 120 000 + 150 000 + 30 000
    assert.equal(body.totals.total, 600_000);
    assert.equal(body.totals.rows, 4);

    const summed = body.rows.reduce((sum: number, r: { total: number }) => sum + r.total, 0);
    assert.equal(
      body.totals.total,
      summed,
      'the figure at the foot must equal the column a reader can add up themselves',
    );
  });

  it('includes both end dates', async () => {
    // The 1st and the 31st are the boundary rows deliberately: an exclusive
    // upper bound silently drops the last day of the month, and on an invoice
    // the customer notices before you do.
    const august = await report(f.clientId, '2026-08-01', '2026-08-31');
    assert.equal(august.rows.length, 4);

    const inner = await report(f.clientId, '2026-08-02', '2026-08-30');
    assert.equal(inner.rows.length, 2, 'and the edges really were the edges');
  });

  it('excludes other clients and dates outside the range', async () => {
    const body = await report(f.clientId, '2026-08-01', '2026-08-31');

    assert.ok(
      body.rows.every((r: { qty: number }) => r.qty !== 999),
      "the other client's sale is absent",
    );
    assert.ok(
      body.rows.every((r: { date: string }) => r.date <= '2026-08-31'),
      'September is absent',
    );
  });

  it('stops charging for a sale that was deleted', async () => {
    const before = await report(f.clientId, '2026-08-01', '2026-08-31');
    assert.equal(before.totals.total, 600_000);

    const sales = (await client.get('/api/wholesale')).body.sales;
    const august1 = sales.find((s: { date: string }) => s.date === '2026-08-01');
    assert.equal((await client.delete(`/api/wholesale/sales/${august1.id}`)).status, 200);

    const after = await report(f.clientId, '2026-08-01', '2026-08-31');
    assert.equal(after.rows.length, 3);
    assert.equal(
      after.totals.total,
      300_000,
      'a statement must agree with the app, and the app says that sale never happened',
    );
  });

  it('returns an empty statement rather than an error for a quiet period', async () => {
    const body = await report(f.clientId, '2026-01-01', '2026-01-31');

    assert.deepEqual(body.rows, []);
    assert.equal(body.totals.total, 0);
    assert.equal(body.client.name, 'Джавлон Ака', 'the client is still identified');
  });

  it('names the client and echoes the period back', async () => {
    const body = await report(f.clientId, '2026-08-01', '2026-08-31');

    assert.equal(body.client.name, 'Джавлон Ака');
    assert.equal(body.client.phone, '+998901234567');
    assert.equal(body.from, '2026-08-01');
    assert.equal(body.to, '2026-08-31');
  });

  it('rejects a backwards range and a missing one', async () => {
    const backwards = await client.get(
      `/api/wholesale/clients/${f.clientId}/report?from=2026-08-31&to=2026-08-01`,
    );
    assert.equal(backwards.status, 400);

    const missing = await client.get(`/api/wholesale/clients/${f.clientId}/report`);
    assert.equal(missing.status, 400, 'a statement with no stated period is not a statement');
  });

  it('is 404 for a client who does not exist', async () => {
    const response = await client.get(
      '/api/wholesale/clients/999999/report?from=2026-08-01&to=2026-08-31',
    );
    assert.equal(response.status, 404);
  });
});

describe('the spreadsheet', () => {
  const report = {
    client: { id: '1', name: 'Джавлон Ака', phone: '+998901234567' },
    from: '2026-08-01',
    to: '2026-08-31',
    rows: [
      {
        date: '2026-08-01',
        saleId: '1',
        itemId: '1',
        itemName: 'Рис Лазер',
        unit: 'кг',
        price: 12_000,
        qty: 25,
        total: 300_000,
      },
      {
        date: '2026-08-15',
        saleId: '2',
        itemId: '2',
        itemName: 'Мешки',
        unit: 'шт',
        price: 1500,
        qty: 100,
        total: 150_000,
      },
    ],
    totals: { total: 450_000, rows: 2 },
  };

  /** Unzip the workbook and hand back the parts we care about, as text. */
  function open(buffer: Buffer): { sheet: string; strings: string } {
    const files = unzipSync(new Uint8Array(buffer));
    return {
      sheet: strFromU8(files['xl/worksheets/sheet1.xml'] ?? new Uint8Array()),
      strings: strFromU8(files['xl/sharedStrings.xml'] ?? new Uint8Array()),
    };
  }

  it('is a real xlsx, not a renamed csv', async () => {
    const buffer = await salesReportToXlsx(report);

    // Every xlsx is a zip, and every zip starts "PK".
    assert.equal(buffer.subarray(0, 2).toString(), 'PK');

    const files = unzipSync(new Uint8Array(buffer));
    for (const part of ['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']) {
      assert.ok(files[part], `${part} should be present`);
    }
  });

  it('carries the headings and the data', async () => {
    const { strings } = open(await salesReportToXlsx(report));

    for (const heading of ['Дата', 'Товар', 'Цена', 'Количество', 'Сумма', 'Итого']) {
      assert.ok(strings.includes(heading), `heading ${heading} should appear`);
    }
    assert.ok(strings.includes('Рис Лазер'));
    assert.ok(strings.includes('Мешки'));
  });

  it('writes money as numbers, so Excel can sum the column', async () => {
    const { sheet } = open(await salesReportToXlsx(report));

    // A numeric cell carries its value inline as <v>300000</v>. A string cell
    // would be a shared-string index instead, and Excel would refuse to total
    // the column -- the single most common way an exported "spreadsheet" is
    // useless to whoever receives it.
    assert.ok(sheet.includes('<v>300000</v>'), 'line total is numeric');
    assert.ok(sheet.includes('<v>12000</v>'), 'unit price is numeric');
    assert.ok(sheet.includes('<v>450000</v>'), 'the grand total is numeric');
  });

  it('puts the total on the row after the last line', async () => {
    const { sheet } = open(await salesReportToXlsx(report));

    // header + 2 lines + total = 4 rows.
    const rowCount = [...sheet.matchAll(/<row /g)].length;
    assert.equal(rowCount, 4);
    assert.ok(
      sheet.lastIndexOf('<v>450000</v>') > sheet.lastIndexOf('<v>150000</v>'),
      'the total comes after the rows it totals',
    );
  });

  /**
   * The column, not just the row.
   *
   * Every cell carries its own reference, so the total's position does not
   * depend on how many cells precede it in the XML -- which means a bug that
   * dropped the spacers between the "Итого" label and the figure would put the
   * total under "Товар" while every row-ordering assertion above still passed
   * and the document read as nonsense. This pins the reference itself.
   */
  it('puts the total underneath the column it totals', async () => {
    const { sheet } = open(await salesReportToXlsx(report));

    const lastRow = [...sheet.matchAll(/<row[^>]*r="(\d+)"[^>]*>(.*?)<\/row>/gs)].at(-1);
    assert.ok(lastRow, 'there should be a final row');

    const [, rowNumber, body] = lastRow;
    assert.equal(rowNumber, '4');
    assert.ok(
      body?.includes(`<c r="F${rowNumber}"`),
      'the total belongs in column F -- Сумма -- not wherever the spacers left it',
    );
    assert.ok(body?.includes('<v>450000</v>'));
  });

  it('survives a period with no purchases', async () => {
    const buffer = await salesReportToXlsx({ ...report, rows: [], totals: totalsOf([]) });
    const { sheet } = open(buffer);

    assert.equal([...sheet.matchAll(/<row /g)].length, 2, 'header and a zero total');
    assert.ok(sheet.includes('<v>0</v>'));
  });

  it('names the file after the client and the period', () => {
    assert.equal(salesReportFilename(report), 'Джавлон Ака-2026-08-01_2026-08-31.xlsx');
  });

  it('strips characters a filesystem would refuse', () => {
    const named = salesReportFilename({
      ...report,
      client: { ...report.client, name: 'ООО "Рис" / Ташкент' },
    });

    assert.ok(!/[\\/:*?"<>|]/.test(named), `${named} should be safe to save`);
  });
});

describe('downloading the document', () => {
  let f: Fixture;

  beforeEach(async () => {
    await clearCounter();
    f = await seed();
    await client.post('/api/wholesale/sales').send({
      clientId: f.clientId,
      date: '2026-08-05',
      paidAtSale: 0,
      items: [{ itemId: f.riceId, qty: 25, price: 12_000 }],
    });
  });

  it('serves an xlsx with a download filename', async () => {
    const response = await client
      .get(`/api/wholesale/clients/${f.clientId}/report.xlsx?from=2026-08-01&to=2026-08-31`)
      .buffer()
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => callback(null, Buffer.concat(chunks)));
      });

    assert.equal(response.status, 200);
    assert.equal(
      response.headers['content-type'],
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );

    const disposition = response.headers['content-disposition'] ?? '';
    assert.ok(disposition.startsWith('attachment;'), 'it should download, not render');
    assert.ok(
      disposition.includes("filename*=UTF-8''"),
      'the Cyrillic name needs the RFC 5987 form',
    );
    // Derived from the function rather than hardcoded a second time. The
    // literal spelling of the filename is pinned once, in the unit test above;
    // repeating it here is how this assertion came to disagree with it when the
    // format changed.
    assert.ok(
      disposition.includes(encodeURIComponent('Джавлон Ака')),
      `the header should name the client, got: ${disposition}`,
    );

    const body = response.body as Buffer;
    assert.equal(body.subarray(0, 2).toString(), 'PK', 'a real workbook came back');

    const files = unzipSync(new Uint8Array(body));
    const strings = strFromU8(files['xl/sharedStrings.xml'] ?? new Uint8Array());
    assert.ok(strings.includes('Рис Лазер'));
  });

  it('applies the same range rules as the JSON view', async () => {
    const bad = await client.get(
      `/api/wholesale/clients/${f.clientId}/report.xlsx?from=2026-08-31&to=2026-08-01`,
    );
    assert.equal(bad.status, 400, 'validation is on the route, not in the renderer');

    const missing = await client.get(`/api/wholesale/clients/${f.clientId}/report.xlsx`);
    assert.equal(missing.status, 400);
  });

  it('needs a session', async () => {
    const { default: request } = await import('supertest');
    const { sharedServer } = await import('./helpers.ts');

    const response = await request(sharedServer()).get(
      `/api/wholesale/clients/${f.clientId}/report.xlsx?from=2026-08-01&to=2026-08-31`,
    );
    assert.equal(response.status, 401, 'a customer statement is not public');
  });
});
