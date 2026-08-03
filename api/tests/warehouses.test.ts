import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type TestAgent from 'supertest/lib/agent.js';

import {
  closeDatabase,
  createTestUser,
  loginAs,
  resetDatabase,
  type TestUser,
} from './helpers.ts';
import { query } from '../src/db/pool.ts';

after(closeDatabase);

let admin: TestUser;
let accountant: TestUser;
let adminClient: TestAgent;
let accountantClient: TestAgent;

before(async () => {
  await resetDatabase();
  admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
  accountant = await createTestUser({ email: 'clerk@example.com', role: 'accountant' });
  adminClient = await loginAs(admin);
  accountantClient = await loginAs(accountant);
});

/** Seed `count` warehouses directly, bypassing the API under test. */
async function seedWarehouses(count: number): Promise<void> {
  for (let i = 1; i <= count; i += 1) {
    const n = String(i).padStart(3, '0');
    await query(
      'INSERT INTO warehouses (code, name, address, is_active) VALUES ($1, $2, $3, $4)',
      [`WH-${n}`, `Warehouse ${n}`, `${i} Depot Road`, i % 5 !== 0],
    );
  }
}

async function clearWarehouses(): Promise<void> {
  // The referencing rows have to go first. Every FK into warehouses is ON
  // DELETE RESTRICT by design, so the "refuses to delete a referenced
  // warehouse" case below leaves a product_warehouse_settings row behind that
  // would otherwise make the *next* test's beforeEach fail with a foreign key
  // violation -- a failure reported against an innocent test, in a hook, with
  // nothing in its body to explain it.
  await query('DELETE FROM product_warehouse_settings');
  await query('DELETE FROM warehouses');
  await query('ALTER TABLE warehouses ALTER COLUMN id RESTART WITH 1');
}

describe('GET /api/warehouses', () => {
  before(async () => {
    await clearWarehouses();
    await seedWarehouses(60);
  });

  it('returns the { data, meta } envelope with a default page size of 50', async () => {
    const response = await adminClient.get('/api/warehouses');

    assert.equal(response.status, 200);
    assert.equal(response.body.data.length, 50);
    assert.deepEqual(response.body.meta, {
      page: 1,
      pageSize: 50,
      total: 60,
      totalPages: 2,
    });
  });

  it('pages without repeating or dropping a row', async () => {
    const first = await adminClient.get('/api/warehouses?pageSize=25&page=1');
    const second = await adminClient.get('/api/warehouses?pageSize=25&page=2');
    const third = await adminClient.get('/api/warehouses?pageSize=25&page=3');

    assert.equal(first.body.data.length, 25);
    assert.equal(second.body.data.length, 25);
    assert.equal(third.body.data.length, 10);
    assert.equal(third.body.meta.totalPages, 3);

    const ids = [...first.body.data, ...second.body.data, ...third.body.data].map(
      (w: { id: string }) => w.id,
    );
    assert.equal(new Set(ids).size, 60, 'pages overlapped or skipped rows');
  });

  it('reports the true total on a page past the end', async () => {
    // The window-function count has no row to ride on here, so this is the
    // fallback count path in listQuery.paginate.
    const response = await adminClient.get('/api/warehouses?pageSize=25&page=9');

    assert.equal(response.body.data.length, 0);
    assert.equal(response.body.meta.total, 60);
    assert.equal(response.body.meta.totalPages, 3);
  });

  it('searches code and name', async () => {
    const byCode = await adminClient.get('/api/warehouses?search=WH-007');
    assert.equal(byCode.body.meta.total, 1);
    assert.equal(byCode.body.data[0].code, 'WH-007');

    const byName = await adminClient.get('/api/warehouses?search=Warehouse 042');
    assert.equal(byName.body.meta.total, 1);
    assert.equal(byName.body.data[0].code, 'WH-042');
  });

  it('searches case-insensitively', async () => {
    const response = await adminClient.get('/api/warehouses?search=wh-011');
    assert.equal(response.body.meta.total, 1);
  });

  it('filters on is_active', async () => {
    const inactive = await adminClient.get('/api/warehouses?is_active=false');
    // Every fifth seeded warehouse is inactive.
    assert.equal(inactive.body.meta.total, 12);
    assert.ok(inactive.body.data.every((w: { is_active: boolean }) => !w.is_active));

    const active = await adminClient.get('/api/warehouses?is_active=true');
    assert.equal(active.body.meta.total, 48);
  });

  it('sorts, and respects order', async () => {
    const descending = await adminClient.get('/api/warehouses?sort=code&order=desc&pageSize=3');
    assert.deepEqual(
      descending.body.data.map((w: { code: string }) => w.code),
      ['WH-060', 'WH-059', 'WH-058'],
    );
  });

  it('rejects a pageSize above the maximum rather than clamping it', async () => {
    // Clamping would be worse than rejecting: the caller would page through
    // what it believed were 1000-row pages and silently skip most of the table.
    const response = await adminClient.get('/api/warehouses?pageSize=1000');

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'bad_request');
    assert.ok(
      response.body.error.details.some((d: { field: string }) => d.field === 'pageSize'),
    );
  });

  it('rejects an unknown sort column', async () => {
    // The value would otherwise reach an ORDER BY, which cannot be parameterised.
    const response = await adminClient.get('/api/warehouses?sort=address; DROP TABLE warehouses');

    assert.equal(response.status, 400);
    const { rows } = await query<{ count: string }>('SELECT count(*)::text AS count FROM warehouses');
    assert.equal(rows[0]?.count, '60');
  });

  it('lets an accountant read', async () => {
    const response = await accountantClient.get('/api/warehouses');
    assert.equal(response.status, 200);
  });
});

describe('POST /api/warehouses', () => {
  beforeEach(clearWarehouses);

  it('creates a warehouse and returns 201', async () => {
    const response = await adminClient
      .post('/api/warehouses')
      .send({ code: 'TASH-01', name: 'Tashkent Central', address: '5 Amir Temur' });

    assert.equal(response.status, 201);
    assert.equal(response.body.warehouse.code, 'TASH-01');
    assert.equal(response.body.warehouse.is_active, true);
    assert.equal(typeof response.body.warehouse.id, 'string');
  });

  it('uppercases the code so casing cannot create a duplicate warehouse', async () => {
    const response = await adminClient
      .post('/api/warehouses')
      .send({ code: 'tash-02', name: 'Tashkent South' });

    assert.equal(response.body.warehouse.code, 'TASH-02');
  });

  it('returns 409 naming the field on a duplicate code, not a 500', async () => {
    await adminClient.post('/api/warehouses').send({ code: 'DUP-01', name: 'First' });
    const response = await adminClient
      .post('/api/warehouses')
      .send({ code: 'DUP-01', name: 'Second' });

    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'conflict');
    assert.equal(response.body.error.field, 'code');
    assert.match(response.body.error.message, /already exists/i);
  });

  it('rejects a missing name', async () => {
    const response = await adminClient.post('/api/warehouses').send({ code: 'NO-NAME' });

    assert.equal(response.status, 400);
    assert.ok(response.body.error.details.some((d: { field: string }) => d.field === 'name'));
  });

  it('forbids an accountant creating one', async () => {
    const response = await accountantClient
      .post('/api/warehouses')
      .send({ code: 'NOPE-01', name: 'Not allowed' });

    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'forbidden');
  });
});

describe('PATCH /api/warehouses/:id', () => {
  let id: string;

  beforeEach(async () => {
    await clearWarehouses();
    const created = await adminClient
      .post('/api/warehouses')
      .send({ code: 'PATCH-01', name: 'Original', address: 'Old Road' });
    id = created.body.warehouse.id;
  });

  it('updates only the fields supplied', async () => {
    const response = await adminClient.patch(`/api/warehouses/${id}`).send({ name: 'Renamed' });

    assert.equal(response.status, 200);
    assert.equal(response.body.warehouse.name, 'Renamed');
    assert.equal(response.body.warehouse.code, 'PATCH-01');
    assert.equal(response.body.warehouse.address, 'Old Road');
  });

  it('clears a nullable column when given an explicit null', async () => {
    const response = await adminClient.patch(`/api/warehouses/${id}`).send({ address: null });

    assert.equal(response.status, 200);
    assert.equal(response.body.warehouse.address, null);
  });

  it('rejects an empty patch body', async () => {
    const response = await adminClient.patch(`/api/warehouses/${id}`).send({});
    assert.equal(response.status, 400);
  });

  it('returns 409 when a rename collides with another code', async () => {
    await adminClient.post('/api/warehouses').send({ code: 'TAKEN-01', name: 'Other' });
    const response = await adminClient
      .patch(`/api/warehouses/${id}`)
      .send({ code: 'TAKEN-01' });

    assert.equal(response.status, 409);
    assert.equal(response.body.error.field, 'code');
  });

  it('returns 404 for a warehouse that does not exist', async () => {
    const response = await adminClient.patch('/api/warehouses/999999').send({ name: 'Ghost' });
    assert.equal(response.status, 404);
    assert.equal(response.body.error.code, 'not_found');
  });

  it('rejects a non-numeric id at the boundary', async () => {
    const response = await adminClient.patch('/api/warehouses/abc').send({ name: 'x' });
    assert.equal(response.status, 400);
  });
});

describe('DELETE /api/warehouses/:id', () => {
  beforeEach(clearWarehouses);

  it('hard deletes a warehouse nothing references', async () => {
    const created = await adminClient
      .post('/api/warehouses')
      .send({ code: 'GONE-01', name: 'Unused' });

    const response = await adminClient.delete(`/api/warehouses/${created.body.warehouse.id}`);
    assert.equal(response.status, 204);

    const after = await adminClient.get(`/api/warehouses/${created.body.warehouse.id}`);
    assert.equal(after.status, 404);
  });

  it('refuses to delete a warehouse a document references', async () => {
    const created = await adminClient
      .post('/api/warehouses')
      .send({ code: 'USED-01', name: 'In use' });
    const warehouseId = created.body.warehouse.id;

    // A per-warehouse stocking rule is the cheapest referencing row to build --
    // it needs only a product, and no posted stock movement.
    const { rows: categoryRows } = await query<{ id: string }>(
      "INSERT INTO product_categories (name) VALUES ('Grains') RETURNING id",
    );
    const { rows: productRows } = await query<{ id: string }>(
      `INSERT INTO products (sku, name, category_id, unit_of_measure)
            VALUES ('SKU-REF-1', 'Basmati 25kg', $1, 'kg')
         RETURNING id`,
      [categoryRows[0]?.id],
    );
    await query(
      'INSERT INTO product_warehouse_settings (product_id, warehouse_id) VALUES ($1, $2)',
      [productRows[0]?.id, warehouseId],
    );

    const response = await adminClient.delete(`/api/warehouses/${warehouseId}`);

    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'referenced');
    assert.match(response.body.error.message, /is_active/);

    // Still there, and still readable.
    const after = await adminClient.get(`/api/warehouses/${warehouseId}`);
    assert.equal(after.status, 200);
  });

  it('returns 404 for a warehouse that does not exist', async () => {
    const response = await adminClient.delete('/api/warehouses/999999');
    assert.equal(response.status, 404);
  });

  it('forbids an accountant deleting one', async () => {
    const created = await adminClient
      .post('/api/warehouses')
      .send({ code: 'KEEP-01', name: 'Protected' });

    const response = await accountantClient.delete(
      `/api/warehouses/${created.body.warehouse.id}`,
    );
    assert.equal(response.status, 403);
  });
});
