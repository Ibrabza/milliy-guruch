import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import type TestAgent from 'supertest/lib/agent.js';

import { query } from '../src/db/pool.ts';
import {
  mapHeaders,
  nameKey,
  parseMoney,
  parsePhone,
  phoneKey,
  reconcile,
} from '../src/domain/clientImport.ts';
import { closeDatabase, createTestUser, loginAs, resetDatabase } from './helpers.ts';

after(closeDatabase);

/**
 * Importing a client list from a spreadsheet.
 *
 * The parsing rules get unit tests because the file was written by a person and
 * every one of those rules exists to survive that: a phone Excel turned into a
 * number, money with a space in it, a header in the wrong language.
 *
 * The import itself gets end-to-end tests through a *real* .xlsx, built here
 * with the same writer the export uses. Feeding the parser a hand-made array
 * would test the matching and skip the half most likely to break.
 */

let root: TestAgent;
let admin: TestAgent;
let clerk: TestAgent;

/** Build a workbook in memory, exactly as a user's file would arrive. */
async function xlsx(rows: (string | number | null)[][]): Promise<Buffer> {
  const data: Row[] = rows.map((row) =>
    row.map((cell) =>
      cell === null
        ? null
        : typeof cell === 'number'
          ? { value: cell, type: Number }
          : { value: cell, type: String },
    ),
  );
  return writeXlsxFile(data, { sheet: 'Клиенты' }).toBuffer();
}

const HEADER = ['Name', 'Phone number', 'load', 'paid', 'total amount of money of trade'];

/** POST the file the way a browser would: raw bytes, no multipart. */
async function upload(
  agent: TestAgent,
  file: Buffer,
  qs = '',
): Promise<{ status: number; body: any }> {
  const response = await agent
    .post(`/api/wholesale/clients/import${qs}`)
    .set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .send(file);
  return { status: response.status, body: response.body };
}

async function clients(): Promise<
  { name: string; phone: string; openingTradeTotal: number; openingPaid: number }[]
> {
  const response = await root.get('/api/wholesale');
  return response.body.clients;
}

before(async () => {
  await resetDatabase();
  root = await loginAs(await createTestUser({ email: 'root@imp.test', role: 'root_admin' }));
  admin = await loginAs(
    await createTestUser({ email: 'admin@imp.test', role: 'root_admin', isRoot: false }),
  );
  clerk = await loginAs(await createTestUser({ email: 'clerk@imp.test', role: 'accountant' }));
});

beforeEach(async () => {
  await query('DELETE FROM customer_payments');
  await query('DELETE FROM customers');
});

describe('reading a spreadsheet written by a person', () => {
  it('finds the columns whatever they are called and in whatever order', () => {
    const { columns, missing } = mapHeaders([
      'total amount of money of trade',
      'Имя',
      'Телефон №',
      'Оплачено',
      'Долг',
    ]);

    assert.deepEqual(missing, []);
    assert.equal(columns.tradeTotal, 0);
    assert.equal(columns.name, 1);
    assert.equal(columns.phone, 2);
    assert.equal(columns.paid, 3);
    assert.equal(columns.loan, 4);
  });

  it('names the columns it could not find', () => {
    const { missing } = mapHeaders(['Name', 'Phone']);
    assert.ok(missing.includes('paid'));
    assert.ok(missing.includes('tradeTotal'));
  });

  it('treats a missing loan column as derivable rather than fatal', () => {
    const { missing } = mapHeaders(['Name', 'Phone', 'paid', 'total']);
    assert.deepEqual(missing, [], 'loan is the one optional column');
  });

  it('reads money however it was typed', () => {
    assert.equal(parseMoney(150000), 150_000);
    assert.equal(parseMoney('150 000'), 150_000);
    assert.equal(parseMoney('150 000'), 150_000); // non-breaking space
    assert.equal(parseMoney("1'500'000"), 1_500_000);
    assert.equal(parseMoney('150000 сум'), 150_000);
    assert.equal(parseMoney('1234,56'), 1234.56, 'a comma is a decimal point here');
    assert.equal(parseMoney(''), 0, 'an empty cell is zero, not an error');
    assert.equal(parseMoney(null), 0);
  });

  it('refuses to invent a number it could not read', () => {
    assert.equal(parseMoney('около 500'), null);
    assert.equal(parseMoney('—'), null);
  });

  it('keeps a phone number Excel turned into a number', () => {
    assert.equal(parsePhone(998901234567), '998901234567');
    assert.equal(parsePhone('+998 90 123-45-67'), '+998 90 123-45-67');
    assert.equal(parsePhone(null), '');
  });

  it('matches the same phone written five different ways', () => {
    const key = phoneKey('+998 90 123-45-67');
    for (const variant of ['998901234567', '+998901234567', '90 123 45 67', '901234567']) {
      assert.equal(phoneKey(variant), key, `${variant} should match`);
    }
  });

  it('matches a name regardless of case and spacing', () => {
    assert.equal(nameKey('  Джавлон   Ака '), nameKey('джавлон ака'));
  });

  it('reports a stated debt that does not add up, without refusing the row', () => {
    const row = { name: 'X', phone: '', loan: 0, paid: 300_000, tradeTotal: 1_000_000 };

    assert.equal(reconcile(row, 700_000), undefined, 'this one adds up');
    assert.equal(reconcile(row, 700_000.5), undefined, 'within tolerance');

    const warning = reconcile(row, 900_000);
    assert.ok(warning, 'this one does not');
    assert.match(warning as string, /900000/);
  });
});

describe('importing a file', () => {
  it('creates clients with their opening balances', async () => {
    const file = await xlsx([
      HEADER,
      ['Джавлон Ака', '+998901234567', 700_000, 300_000, 1_000_000],
      ['Азиз', '998907778899', 0, 500_000, 500_000],
    ]);

    const { status, body } = await upload(root, file);

    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(body.created, 2);
    assert.equal(body.updated, 0);
    assert.equal(body.skipped, 0);

    const list = await clients();
    const javlon = list.find((c) => c.name === 'Джавлон Ака');
    assert.equal(javlon?.openingTradeTotal, 1_000_000);
    assert.equal(javlon?.openingPaid, 300_000);
    assert.equal(javlon?.phone, '+998901234567');
  });

  it('gives each new client a printable code, as the counter does', async () => {
    await upload(root, await xlsx([HEADER, ['Новый', '998900000001', 0, 0, 0]]));

    const { rows } = await query<{ code: string }>(`SELECT code FROM customers`);
    assert.match(rows[0]?.code ?? '', /^CL-\d+$/);
  });

  it('adds to an existing client matched by phone, rather than duplicating them', async () => {
    await root
      .post('/api/wholesale/clients')
      .send({ name: 'Джавлон', phone: '+998901234567' });

    // Same person, name spelled differently, phone formatted differently.
    const file = await xlsx([
      HEADER,
      ['Джавлон Ака', '998 90 123 45 67', 700_000, 300_000, 1_000_000],
    ]);

    const { body } = await upload(root, file);

    assert.equal(body.created, 0);
    assert.equal(body.updated, 1);

    const list = await clients();
    assert.equal(list.length, 1, 'no duplicate was created');
    assert.equal(list[0]?.openingTradeTotal, 1_000_000);
    assert.equal(list[0]?.name, 'Джавлон', 'the existing name is kept');
  });

  it('matches by name when the row has no phone', async () => {
    await root.post('/api/wholesale/clients').send({ name: 'Азиз', phone: '+998900000000' });

    const { body } = await upload(root, await xlsx([HEADER, ['  азиз ', '', 0, 250_000, 250_000]]));

    assert.equal(body.updated, 1);
    const list = await clients();
    assert.equal(list.length, 1);
    assert.equal(list[0]?.openingPaid, 250_000);
  });

  it('accumulates rather than replacing, so a second import doubles', async () => {
    const file = await xlsx([
      HEADER,
      ['Джавлон', '998901234567', 700_000, 300_000, 1_000_000],
    ]);

    await upload(root, file);
    await upload(root, file);

    const list = await clients();
    assert.equal(list.length, 1, 'still one client');
    assert.equal(list[0]?.openingTradeTotal, 2_000_000, 'importing twice adds twice');
    assert.equal(list[0]?.openingPaid, 600_000);
  });

  it('adds the same client listed twice in one file to one record', async () => {
    const file = await xlsx([
      HEADER,
      ['Джавлон', '998901234567', 0, 100_000, 400_000],
      ['Джавлон Ака', '+998 90 123 45 67', 0, 50_000, 200_000],
    ]);

    const { body } = await upload(root, file);

    assert.equal(body.created, 1);
    assert.equal(body.updated, 1, 'the second row found the first');

    const list = await clients();
    assert.equal(list.length, 1);
    assert.equal(list[0]?.openingTradeTotal, 600_000);
    assert.equal(list[0]?.openingPaid, 150_000);
  });

  it('fills in a phone it did not have, and never overwrites one it did', async () => {
    await root.post('/api/wholesale/clients').send({ name: 'Азиз', phone: '+998900000000' });
    await query(`UPDATE customers SET phone = '' WHERE name = 'Азиз'`);
    await root.post('/api/wholesale/clients').send({ name: 'Botir', phone: '+998911111111' });

    await upload(
      root,
      await xlsx([
        HEADER,
        ['Азиз', '998905555555', 0, 0, 0],
        ['Botir', '998999999999', 0, 0, 0],
      ]),
    );

    const list = await clients();
    assert.equal(list.find((c) => c.name === 'Азиз')?.phone, '998905555555', 'gap filled');
    assert.equal(
      list.find((c) => c.name === 'Botir')?.phone,
      '+998911111111',
      'the system knows better than the old file',
    );
  });

  it('skips bad rows and imports the rest, naming the Excel row', async () => {
    const file = await xlsx([
      HEADER,
      ['Хороший', '998901111111', 0, 100, 100],
      ['', '998902222222', 0, 100, 100],
      ['Нечисло', '998903333333', 0, 'около 500', 100],
      [null, null, null, null, null],
      ['Тоже хороший', '998904444444', 0, 200, 200],
    ]);

    const { body } = await upload(root, file);

    assert.equal(body.created, 2);
    assert.equal(body.skipped, 2);

    const noName = body.rows.find((r: { row: number }) => r.row === 3);
    assert.equal(noName.outcome, 'skipped');
    assert.match(noName.error, /имени/i);

    const notANumber = body.rows.find((r: { row: number }) => r.row === 4);
    assert.match(notANumber.error, /число/i);

    assert.equal((await clients()).length, 2, 'the blank row was not a client');
  });

  it('reports a row whose stated debt does not reconcile, but imports it', async () => {
    const file = await xlsx([
      HEADER,
      ['Джавлон', '998901234567', 999_999, 300_000, 1_000_000],
    ]);

    const { body } = await upload(root, file);

    assert.equal(body.created, 1);
    const row = body.rows[0];
    assert.equal(row.outcome, 'created');
    assert.ok(row.warning, 'the discrepancy should be surfaced');

    assert.equal((await clients())[0]?.openingTradeTotal, 1_000_000);
  });

  it('rejects a file missing a required column, without importing anything', async () => {
    const { status, body } = await upload(
      root,
      await xlsx([['Name', 'Phone number'], ['Джавлон', '998901234567']]),
    );

    assert.equal(status, 400);
    assert.match(body.error.message, /paid|tradeTotal|столбц/i);
    assert.equal((await clients()).length, 0);
  });

  it('rejects something that is not a spreadsheet', async () => {
    const { status, body } = await upload(root, Buffer.from('name,phone\nJavlon,998'));

    assert.equal(status, 400);
    assert.match(body.error.message, /xlsx|прочитать/i);
  });

  it('rejects an empty body', async () => {
    const response = await root.post('/api/wholesale/clients/import');
    assert.equal(response.status, 400);
  });
});

describe('checking before committing', () => {
  it('reports what would happen and writes nothing', async () => {
    await root.post('/api/wholesale/clients').send({ name: 'Джавлон', phone: '+998901234567' });

    const file = await xlsx([
      HEADER,
      ['Джавлон Ака', '998901234567', 700_000, 300_000, 1_000_000],
      ['Новый', '998907778899', 0, 0, 500_000],
    ]);

    const { body } = await upload(root, file, '?dryRun=true');

    assert.equal(body.dryRun, true);
    assert.equal(body.updated, 1, 'it would match the existing client');
    assert.equal(body.created, 1, 'and create the other');

    const list = await clients();
    assert.equal(list.length, 1, 'but nothing was written');
    assert.equal(list[0]?.openingTradeTotal, 0);
  });

  it('is the same run as the real one, so the report can be trusted', async () => {
    const file = await xlsx([
      HEADER,
      ['Джавлон', '998901234567', 700_000, 300_000, 1_000_000],
      ['', '', 0, 0, 0],
    ]);

    const preview = (await upload(root, file, '?dryRun=true')).body;
    const real = (await upload(root, file)).body;

    assert.equal(preview.created, real.created);
    assert.equal(preview.updated, real.updated);
    assert.equal(preview.skipped, real.skipped);
  });
});

describe('who may import', () => {
  const file = () => xlsx([HEADER, ['Джавлон', '998901234567', 0, 0, 100]]);

  it('turns away an accountant', async () => {
    const { status } = await upload(clerk, await file());
    assert.equal(status, 403);
    assert.equal((await clients()).length, 0);
  });

  it('turns away an administrator without the root permission', async () => {
    const { status } = await upload(admin, await file());
    assert.equal(status, 403);
    assert.equal((await clients()).length, 0);
  });

  it('needs a session at all', async () => {
    const { default: request } = await import('supertest');
    const { sharedServer } = await import('./helpers.ts');

    const response = await request(sharedServer())
      .post('/api/wholesale/clients/import')
      .send(await file());

    assert.equal(response.status, 401);
  });
});
