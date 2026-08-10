import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type TestAgent from 'supertest/lib/agent.js';

import { query } from '../src/db/pool.ts';
import { closeDatabase, createTestUser, loginAs, resetDatabase, sharedServer } from './helpers.ts';

after(closeDatabase);

/**
 * Staff and the company expenses attributed to them.
 *
 * Two things under test. The first is the attribution itself -- an expense
 * belongs to exactly one person, follows them when it is re-pointed, and
 * survives them when they leave.
 *
 * The second is the filtering, which is where this kind of endpoint usually
 * goes wrong: a `summary` that describes a different set of rows than the page
 * beside it, a date range that quietly drops its last day, or a filter that
 * silently matches everything when its value is malformed. Each of those has a
 * test.
 */

let root: TestAgent;
let admin: TestAgent;
let clerk: TestAgent;

interface Fixture {
  akmalId: string;
  dilshodId: string;
}

async function seedStaff(): Promise<Fixture> {
  const akmal = await root
    .post('/api/staff')
    .send({ full_name: 'Акмал Рахимов', position: 'Водитель', phone: '+998901112233' });
  const dilshod = await root
    .post('/api/staff')
    .send({ full_name: 'Дилшод Каримов', position: 'Грузчик' });

  assert.equal(akmal.status, 201, akmal.text);
  return { akmalId: akmal.body.staff.id, dilshodId: dilshod.body.staff.id };
}

async function clearAll(): Promise<void> {
  await query('DELETE FROM expenses');
  await query('DELETE FROM staff');
}

/** The expense list, with whatever filters the caller passes. */
async function expenses(qs = '', agent: TestAgent = root) {
  const response = await agent.get(`/api/expenses${qs}`);
  assert.equal(response.status, 200, response.text);
  return response.body;
}

async function staffRow(id: string) {
  const response = await root.get(`/api/staff/${id}`);
  assert.equal(response.status, 200, response.text);
  return response.body.staff;
}

before(async () => {
  await resetDatabase();
  root = await loginAs(await createTestUser({ email: 'root@staff.test', role: 'root_admin' }));
  admin = await loginAs(
    await createTestUser({ email: 'admin@staff.test', role: 'root_admin', isRoot: false }),
  );
  clerk = await loginAs(await createTestUser({ email: 'clerk@staff.test', role: 'accountant' }));
});

describe('a staff member', () => {
  beforeEach(clearAll);

  it('is created with a name and optional details', async () => {
    const created = await root
      .post('/api/staff')
      .send({ full_name: 'Акмал Рахимов', position: 'Водитель', phone: '+998901112233' });

    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.staff.full_name, 'Акмал Рахимов');
    assert.equal(created.body.staff.position, 'Водитель');
    assert.equal(created.body.staff.is_active, true);
    assert.equal(created.body.staff.expenses_total, 0, 'a new hire has spent nothing');
    assert.equal(created.body.staff.expenses_count, 0);
  });

  it('needs only a name', async () => {
    const created = await root.post('/api/staff').send({ full_name: 'Только Имя' });

    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.staff.position, null, 'unknown, not an empty string');
    assert.equal(created.body.staff.phone, null);
  });

  it('rejects a blank name', async () => {
    for (const full_name of ['', '   ']) {
      assert.equal((await root.post('/api/staff').send({ full_name })).status, 400);
    }
  });

  it('allows two people with the same name, because that happens', async () => {
    assert.equal((await root.post('/api/staff').send({ full_name: 'Акмал Рахимов' })).status, 201);
    assert.equal(
      (await root.post('/api/staff').send({ full_name: 'Акмал Рахимов' })).status,
      201,
      'a unique name would force the second one to be entered under a name nobody calls them',
    );
  });

  it('carries the total of what they have spent', async () => {
    const { akmalId } = await seedStaff();

    await root
      .post('/api/expenses')
      .send({ staff_id: akmalId, title: 'Бензин', amount: 150_000, spent_on: '2026-08-03' });
    await root
      .post('/api/expenses')
      .send({ staff_id: akmalId, title: 'Ремонт', amount: 320_000, spent_on: '2026-08-05' });

    const staff = await staffRow(akmalId);
    assert.equal(staff.expenses_total, 470_000);
    assert.equal(staff.expenses_count, 2);
  });

  it('is renamed, and every expense follows the new name', async () => {
    const { akmalId } = await seedStaff();
    await root
      .post('/api/expenses')
      .send({ staff_id: akmalId, title: 'Бензин', amount: 1000, spent_on: '2026-08-03' });

    const renamed = await root
      .patch(`/api/staff/${akmalId}`)
      .send({ full_name: 'Акмал Р.', position: null });

    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.body.staff.full_name, 'Акмал Р.');
    assert.equal(renamed.body.staff.position, null, 'an explicit null clears the column');

    const list = await expenses();
    assert.equal(list.data[0].staff_name, 'Акмал Р.', 'the name is joined, never copied');
  });

  it('is retired rather than destroyed once they have spent something', async () => {
    const { akmalId } = await seedStaff();
    await root
      .post('/api/expenses')
      .send({ staff_id: akmalId, title: 'Бензин', amount: 1000, spent_on: '2026-08-03' });

    assert.equal((await root.delete(`/api/staff/${akmalId}`)).status, 204);

    const list = await root.get('/api/staff');
    assert.equal(
      list.body.data.find((s: { id: string }) => s.id === akmalId),
      undefined,
      'they leave the list',
    );

    const { rows } = await query<{ n: string }>(
      `SELECT count(*)::text AS n FROM staff WHERE id = $1`,
      [akmalId],
    );
    assert.equal(rows[0]?.n, '1', 'the row survives so the expense stays attributable');

    // The money the company spent stays spent.
    assert.equal((await expenses()).summary.total, 1000);
  });

  it('is removed outright when they have spent nothing', async () => {
    const { akmalId, dilshodId } = await seedStaff();

    assert.equal((await root.delete(`/api/staff/${dilshodId}`)).status, 204);

    const { rows } = await query<{ n: string }>(`SELECT count(*)::text AS n FROM staff`);
    assert.equal(rows[0]?.n, '1', 'only Akmal is left');
    assert.ok(akmalId);
  });

  it('cannot be given a new expense once retired', async () => {
    const { dilshodId } = await seedStaff();
    await root.delete(`/api/staff/${dilshodId}`);

    const response = await root
      .post('/api/expenses')
      .send({ staff_id: dilshodId, title: 'Поздно', amount: 500, spent_on: '2026-08-05' });

    assert.equal(response.status, 400);
    assert.equal(response.body.error.field, 'staff_id');
  });
});

describe('recording an expense', () => {
  beforeEach(clearAll);

  it('attaches it to a staff member and names them in the response', async () => {
    const { akmalId } = await seedStaff();

    const created = await root.post('/api/expenses').send({
      staff_id: akmalId,
      title: 'Бензин для доставки',
      amount: 150_000,
      spent_on: '2026-08-03',
      note: 'Чек №42',
    });

    assert.equal(created.status, 201, created.text);
    assert.equal(created.body.expense.staff_id, akmalId);
    assert.equal(created.body.expense.staff_name, 'Акмал Рахимов', 'readable without a lookup');
    assert.equal(created.body.expense.amount, 150_000);
    assert.equal(created.body.expense.spent_on, '2026-08-03', 'a calendar date, not a timestamp');
    assert.equal(created.body.expense.note, 'Чек №42');
  });

  it('requires a staff member', async () => {
    await seedStaff();

    const response = await root
      .post('/api/expenses')
      .send({ title: 'Ничей расход', amount: 1000, spent_on: '2026-08-03' });

    assert.equal(response.status, 400, 'an expense nobody is responsible for is not a record');
  });

  it('rejects a staff member who does not exist, naming the field', async () => {
    await seedStaff();

    const response = await root
      .post('/api/expenses')
      .send({ staff_id: '999999', title: 'Бензин', amount: 1000, spent_on: '2026-08-03' });

    assert.equal(response.status, 400, 'not 404 -- the URL is fine, the body is not');
    assert.equal(response.body.error.field, 'staff_id');
  });

  it('rejects a zero or negative amount, and a blank description', async () => {
    const { akmalId } = await seedStaff();
    const base = { staff_id: akmalId, title: 'Бензин', spent_on: '2026-08-03' };

    for (const amount of [0, -5]) {
      assert.equal((await root.post('/api/expenses').send({ ...base, amount })).status, 400);
    }
    assert.equal(
      (await root.post('/api/expenses').send({ ...base, amount: 100, title: '  ' })).status,
      400,
    );
  });

  it('rejects a malformed date rather than guessing at it', async () => {
    const { akmalId } = await seedStaff();

    const response = await root
      .post('/api/expenses')
      .send({ staff_id: akmalId, title: 'Бензин', amount: 100, spent_on: '03.08.2026' });

    assert.equal(response.status, 400);
  });
});

describe('filtering the expense list', () => {
  let ids: Fixture;

  beforeEach(async () => {
    await clearAll();
    ids = await seedStaff();

    const rows = [
      { staff_id: ids.akmalId, title: 'Бензин', amount: 100_000, spent_on: '2026-08-01' },
      { staff_id: ids.akmalId, title: 'Ремонт фуры', amount: 500_000, spent_on: '2026-08-15' },
      { staff_id: ids.akmalId, title: 'Парковка', amount: 20_000, spent_on: '2026-08-31' },
      { staff_id: ids.dilshodId, title: 'Верёвка', amount: 30_000, spent_on: '2026-08-10' },
      { staff_id: ids.dilshodId, title: 'Перчатки', amount: 50_000, spent_on: '2026-09-02' },
    ];
    for (const row of rows) {
      const response = await root.post('/api/expenses').send(row);
      assert.equal(response.status, 201, response.text);
    }
  });

  it('returns everything with a summary over the whole set', async () => {
    const list = await expenses();

    assert.equal(list.meta.total, 5);
    assert.equal(list.summary.total, 700_000, '100+500+20+30+50 thousand');
    assert.equal(list.summary.count, 5);
  });

  it('filters by staff member', async () => {
    const list = await expenses(`?staff_id=${ids.akmalId}`);

    assert.equal(list.meta.total, 3);
    assert.equal(list.summary.total, 620_000);
    assert.ok(
      list.data.every((e: { staff_id: string }) => e.staff_id === ids.akmalId),
      'nobody else leaked in',
    );
  });

  it('filters by date range, inclusive on both ends', async () => {
    // The 1st and the 31st are the boundary rows on purpose: an exclusive upper
    // bound is the classic bug, and it silently drops the last day of a month.
    const list = await expenses('?from=2026-08-01&to=2026-08-31');

    assert.equal(list.meta.total, 4, 'the whole of August, including both edges');
    assert.equal(list.summary.total, 650_000);

    const inner = await expenses('?from=2026-08-02&to=2026-08-30');
    assert.equal(inner.meta.total, 2, 'and the edges really were the edges');
  });

  it('filters by amount', async () => {
    const list = await expenses('?min_amount=50000');

    assert.equal(list.meta.total, 3, '100k, 500k and 50k');
    assert.equal(list.summary.total, 650_000);

    const banded = await expenses('?min_amount=30000&max_amount=100000');
    assert.equal(banded.meta.total, 3, '100k, 30k and 50k');
  });

  it('searches the description, the note and the person', async () => {
    assert.equal((await expenses('?search=Ремонт')).meta.total, 1);
    assert.equal(
      (await expenses('?search=Дилшод')).meta.total,
      2,
      'searching a person by name works without knowing their id',
    );
  });

  it('combines filters', async () => {
    const list = await expenses(`?staff_id=${ids.akmalId}&from=2026-08-01&to=2026-08-20`);

    assert.equal(list.meta.total, 2, 'Бензин and Ремонт фуры');
    assert.equal(list.summary.total, 600_000);
  });

  it('keeps the summary describing the filtered set, not the page', async () => {
    const list = await expenses(`?staff_id=${ids.akmalId}&pageSize=1`);

    assert.equal(list.data.length, 1, 'one row on the page');
    assert.equal(list.meta.total, 3);
    assert.equal(
      list.summary.total,
      620_000,
      'the summary still covers all three, which is the only reason it exists',
    );
    assert.equal(list.summary.count, list.meta.total, 'and it agrees with the row count');
  });

  it('defaults to newest first, and sorts by amount on request', async () => {
    const list = await expenses();
    assert.equal(list.data[0].spent_on, '2026-09-02', 'a ledger opens at the newest row');

    const byAmount = await expenses('?sort=amount&order=desc');
    assert.equal(byAmount.data[0].amount, 500_000);
  });

  it('rejects a backwards date range instead of returning nothing', async () => {
    const response = await root.get('/api/expenses?from=2026-08-31&to=2026-08-01');

    assert.equal(response.status, 400);
    assert.ok(
      response.body.error.details.some((d: { field: string }) => d.field === 'from'),
      'an empty list would read as "they spent nothing"',
    );
  });

  it('rejects an unknown sort column rather than interpolating it', async () => {
    assert.equal((await root.get('/api/expenses?sort=amount;DROP TABLE staff')).status, 400);
    const { rows } = await query<{ n: string }>(`SELECT count(*)::text AS n FROM staff`);
    assert.equal(rows[0]?.n, '2', 'staff table intact');
  });
});

describe('correcting an expense', () => {
  beforeEach(clearAll);

  it('re-points it at another staff member, moving the total with it', async () => {
    const { akmalId, dilshodId } = await seedStaff();
    const created = await root
      .post('/api/expenses')
      .send({ staff_id: akmalId, title: 'Верёвка', amount: 30_000, spent_on: '2026-08-10' });

    const patched = await root
      .patch(`/api/expenses/${created.body.expense.id}`)
      .send({ staff_id: dilshodId });

    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.body.expense.staff_name, 'Дилшод Каримов');

    assert.equal((await staffRow(akmalId)).expenses_total, 0, 'it left the wrong person');
    assert.equal((await staffRow(dilshodId)).expenses_total, 30_000, 'and landed on the right one');
  });

  it('changes the amount, the date and the description', async () => {
    const { akmalId } = await seedStaff();
    const created = await root
      .post('/api/expenses')
      .send({ staff_id: akmalId, title: 'Бензин', amount: 100_000, spent_on: '2026-08-10' });

    const patched = await root.patch(`/api/expenses/${created.body.expense.id}`).send({
      title: 'Бензин и масло',
      amount: 130_000,
      spent_on: '2026-08-11',
      note: 'Чек найден',
    });

    assert.equal(patched.status, 200, patched.text);
    assert.deepEqual(
      {
        title: patched.body.expense.title,
        amount: patched.body.expense.amount,
        spent_on: patched.body.expense.spent_on,
        note: patched.body.expense.note,
      },
      { title: 'Бензин и масло', amount: 130_000, spent_on: '2026-08-11', note: 'Чек найден' },
    );
    assert.equal((await staffRow(akmalId)).expenses_total, 130_000);
  });

  it('rejects an empty patch body', async () => {
    const { akmalId } = await seedStaff();
    const created = await root
      .post('/api/expenses')
      .send({ staff_id: akmalId, title: 'Бензин', amount: 100, spent_on: '2026-08-10' });

    assert.equal((await root.patch(`/api/expenses/${created.body.expense.id}`).send({})).status, 400);
  });

  it('deletes one outright, because nothing hangs off it', async () => {
    const { akmalId } = await seedStaff();
    const created = await root
      .post('/api/expenses')
      .send({ staff_id: akmalId, title: 'Ошибка', amount: 100, spent_on: '2026-08-10' });

    assert.equal((await root.delete(`/api/expenses/${created.body.expense.id}`)).status, 204);
    assert.equal((await expenses()).meta.total, 0);
    assert.equal((await staffRow(akmalId)).expenses_total, 0);
    assert.equal((await root.delete(`/api/expenses/${created.body.expense.id}`)).status, 404);
  });
});

describe('who may do what', () => {
  beforeEach(clearAll);

  it('lets an accountant read staff and record expenses', async () => {
    const { akmalId } = await seedStaff();

    assert.equal((await clerk.get('/api/staff')).status, 200, 'they must pick who spent it');
    assert.equal(
      (
        await clerk
          .post('/api/expenses')
          .send({ staff_id: akmalId, title: 'Бензин', amount: 1000, spent_on: '2026-08-10' })
      ).status,
      201,
      'recording an expense is the day job',
    );
    assert.equal((await clerk.get('/api/expenses')).status, 200);
  });

  it('stops an accountant creating staff or editing anything', async () => {
    const { akmalId } = await seedStaff();
    const created = await root
      .post('/api/expenses')
      .send({ staff_id: akmalId, title: 'Бензин', amount: 1000, spent_on: '2026-08-10' });
    const expenseId = created.body.expense.id;

    assert.equal((await clerk.post('/api/staff').send({ full_name: 'Новый' })).status, 403);
    assert.equal((await clerk.patch(`/api/staff/${akmalId}`).send({ full_name: 'X' })).status, 403);
    assert.equal((await clerk.delete(`/api/staff/${akmalId}`)).status, 403);
    assert.equal((await clerk.patch(`/api/expenses/${expenseId}`).send({ amount: 5 })).status, 403);
    assert.equal((await clerk.delete(`/api/expenses/${expenseId}`)).status, 403);
  });

  it('lets an administrator without the root permission create but not rewrite', async () => {
    const created = await admin.post('/api/staff').send({ full_name: 'Создан админом' });
    assert.equal(created.status, 201, 'creating reference data is the role, not the permission');

    const staffId = created.body.staff.id;
    const expense = await admin
      .post('/api/expenses')
      .send({ staff_id: staffId, title: 'Бензин', amount: 1000, spent_on: '2026-08-10' });
    assert.equal(expense.status, 201);

    assert.equal((await admin.patch(`/api/staff/${staffId}`).send({ full_name: 'X' })).status, 403);
    assert.equal(
      (await admin.patch(`/api/expenses/${expense.body.expense.id}`).send({ amount: 2 })).status,
      403,
    );
    assert.equal((await admin.delete(`/api/expenses/${expense.body.expense.id}`)).status, 403);
  });

  it('requires a session at all', async () => {
    const { default: request } = await import('supertest');

    assert.equal((await request(sharedServer()).get('/api/expenses')).status, 401);
    assert.equal((await request(sharedServer()).get('/api/staff')).status, 401);
  });
});
