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

/**
 * Suppliers and customers are the same entity shape with different columns
 * bolted on, so they are exercised by one parameterised suite. Anything genuinely
 * specific to one of them gets its own describe at the bottom -- keeping the
 * shared behaviour in one place is what makes "the four endpoints behave
 * identically" a checkable claim rather than an aspiration.
 */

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

interface EntityUnderTest {
  /** URL segment and table name. */
  path: 'suppliers' | 'customers';
  /** Key the single-item routes wrap their payload in. */
  key: 'supplier' | 'customer';
  /** Build a referencing row so the delete falls back to a soft delete. */
  reference: (id: string) => Promise<void>;
}

const ENTITIES: EntityUnderTest[] = [
  {
    path: 'suppliers',
    key: 'supplier',
    reference: async (id) => {
      const warehouse = await insertOne(
        `INSERT INTO warehouses (code, name) VALUES ('WH-SUP', 'Depot') RETURNING id`,
      );
      await query(
        `INSERT INTO goods_receipts (supplier_id, warehouse_id, created_by)
              VALUES ($1, $2, $3)`,
        [id, warehouse, admin.id],
      );
    },
  },
  {
    path: 'customers',
    key: 'customer',
    reference: async (id) => {
      const warehouse = await insertOne(
        `INSERT INTO warehouses (code, name) VALUES ('WH-CUS', 'Depot') RETURNING id`,
      );
      await query(
        `INSERT INTO sales_orders (customer_id, warehouse_id, created_by)
              VALUES ($1, $2, $3)`,
        [id, warehouse, admin.id],
      );
    },
  },
];

async function insertOne(sql: string, params: unknown[] = []): Promise<string> {
  const { rows } = await query<{ id: string }>(sql, params);
  const row = rows[0];
  if (row === undefined) {
    throw new Error(`Fixture insert returned no row: ${sql}`);
  }
  return row.id;
}

/** Clear the documents that can reference these tables, then the tables. */
async function clearAll(): Promise<void> {
  await query('DELETE FROM sales_order_lines');
  await query('DELETE FROM sales_orders');
  await query('DELETE FROM goods_receipt_lines');
  await query('DELETE FROM goods_receipts');
  await query('DELETE FROM suppliers');
  await query('DELETE FROM customers');
  await query('DELETE FROM warehouses');
  for (const table of ['suppliers', 'customers', 'warehouses']) {
    await query(`ALTER TABLE ${table} ALTER COLUMN id RESTART WITH 1`);
  }
}

for (const entity of ENTITIES) {
  describe(`/api/${entity.path}`, () => {
    beforeEach(clearAll);

    const create = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
      code: 'ACME-01',
      name: 'Acme Trading',
      ...overrides,
    });

    async function seed(count: number): Promise<void> {
      for (let i = 1; i <= count; i += 1) {
        const n = String(i).padStart(3, '0');
        await query(
          `INSERT INTO ${entity.path} (code, name, tax_id, is_active)
                VALUES ($1, $2, $3, $4)`,
          [`P-${n}`, `Party ${n}`, `TAX${n}`, i % 5 !== 0],
        );
      }
    }

    it('paginates with the shared { data, meta } envelope', async () => {
      await seed(60);
      const response = await adminClient.get(`/api/${entity.path}`);

      assert.equal(response.status, 200);
      assert.equal(response.body.data.length, 50);
      assert.deepEqual(response.body.meta, { page: 1, pageSize: 50, total: 60, totalPages: 2 });
    });

    it('searches code, name and tax id', async () => {
      await seed(20);

      const byCode = await adminClient.get(`/api/${entity.path}?search=P-007`);
      assert.equal(byCode.body.meta.total, 1);

      const byName = await adminClient.get(`/api/${entity.path}?search=Party 012`);
      assert.equal(byName.body.meta.total, 1);

      const byTax = await adminClient.get(`/api/${entity.path}?search=TAX015`);
      assert.equal(byTax.body.meta.total, 1);
    });

    it('filters on is_active', async () => {
      await seed(20);
      const response = await adminClient.get(`/api/${entity.path}?is_active=false`);
      assert.equal(response.body.meta.total, 4);
    });

    it('creates and returns 201', async () => {
      const response = await adminClient.post(`/api/${entity.path}`).send(create());

      assert.equal(response.status, 201);
      assert.equal(response.body[entity.key].code, 'ACME-01');
      assert.equal(response.body[entity.key].deleted_at, null);
    });

    it('uppercases the code and normalises blank optional fields to null', async () => {
      const response = await adminClient
        .post(`/api/${entity.path}`)
        .send(create({ code: 'acme-02', phone: '   ', email: 'SALES@ACME.COM' }));

      assert.equal(response.body[entity.key].code, 'ACME-02');
      assert.equal(response.body[entity.key].phone, null);
      assert.equal(response.body[entity.key].email, 'sales@acme.com');
    });

    it('returns 409 naming the field on a duplicate code', async () => {
      await adminClient.post(`/api/${entity.path}`).send(create());
      const response = await adminClient.post(`/api/${entity.path}`).send(create({ name: 'Other' }));

      assert.equal(response.status, 409);
      assert.equal(response.body.error.code, 'conflict');
      assert.equal(response.body.error.field, 'code');
    });

    it('patches only the fields supplied, and clears with an explicit null', async () => {
      const created = await adminClient
        .post(`/api/${entity.path}`)
        .send(create({ address: 'Old Road', phone: '+998901234567' }));
      const id = created.body[entity.key].id;

      const renamed = await adminClient.patch(`/api/${entity.path}/${id}`).send({ name: 'Renamed' });
      assert.equal(renamed.body[entity.key].name, 'Renamed');
      assert.equal(renamed.body[entity.key].address, 'Old Road');

      const cleared = await adminClient.patch(`/api/${entity.path}/${id}`).send({ address: null });
      assert.equal(cleared.body[entity.key].address, null);
      assert.equal(cleared.body[entity.key].phone, '+998901234567');
    });

    it('rejects an empty patch body', async () => {
      const created = await adminClient.post(`/api/${entity.path}`).send(create());
      const response = await adminClient
        .patch(`/api/${entity.path}/${created.body[entity.key].id}`)
        .send({});
      assert.equal(response.status, 400);
    });

    it('hard deletes when nothing references the row', async () => {
      const created = await adminClient.post(`/api/${entity.path}`).send(create());
      const id = created.body[entity.key].id;

      assert.equal((await adminClient.delete(`/api/${entity.path}/${id}`)).status, 204);

      const { rows } = await query(`SELECT id FROM ${entity.path} WHERE id = $1`, [id]);
      assert.equal(rows.length, 0);
    });

    it('soft deletes when a document references the row, and hides it from lists', async () => {
      const created = await adminClient.post(`/api/${entity.path}`).send(create());
      const id = created.body[entity.key].id;
      await entity.reference(id);

      assert.equal((await adminClient.delete(`/api/${entity.path}/${id}`)).status, 204);

      const { rows } = await query<{ deleted_at: Date | null }>(
        `SELECT deleted_at FROM ${entity.path} WHERE id = $1`,
        [id],
      );
      assert.equal(rows.length, 1, 'row must survive -- a document points at it');
      assert.notEqual(rows[0]?.deleted_at, null);

      const hidden = await adminClient.get(`/api/${entity.path}`);
      assert.equal(hidden.body.meta.total, 0);

      const shown = await adminClient.get(`/api/${entity.path}?includeDeleted=true`);
      assert.equal(shown.body.meta.total, 1);

      // Still reachable by id: historical documents link to it.
      const byId = await adminClient.get(`/api/${entity.path}/${id}`);
      assert.equal(byId.status, 200);
    });

    it('returns 404 for an id that does not exist', async () => {
      assert.equal((await adminClient.get(`/api/${entity.path}/999999`)).status, 404);
      assert.equal((await adminClient.delete(`/api/${entity.path}/999999`)).status, 404);
    });

    it('rejects a non-numeric id at the boundary', async () => {
      assert.equal((await adminClient.get(`/api/${entity.path}/abc`)).status, 400);
    });

    it('lets an accountant read but not write', async () => {
      const created = await adminClient.post(`/api/${entity.path}`).send(create());
      const id = created.body[entity.key].id;

      assert.equal((await accountantClient.get(`/api/${entity.path}`)).status, 200);
      assert.equal((await accountantClient.post(`/api/${entity.path}`).send(create({ code: 'X' }))).status, 403);
      assert.equal((await accountantClient.patch(`/api/${entity.path}/${id}`).send({ name: 'n' })).status, 403);
      assert.equal((await accountantClient.delete(`/api/${entity.path}/${id}`)).status, 403);
    });
  });
}

describe('/api/customers -- commercial terms', () => {
  beforeEach(clearAll);

  it('keeps credit_limit an exact decimal string', async () => {
    const response = await adminClient.post('/api/customers').send({
      code: 'BIG-01',
      name: 'Big Buyer',
      credit_limit: '15000.50',
      payment_terms_days: 30,
    });

    assert.equal(response.status, 201);
    assert.equal(response.body.customer.credit_limit, '15000.50');
    assert.equal(typeof response.body.customer.credit_limit, 'string');
    assert.equal(response.body.customer.payment_terms_days, 30);
  });

  it('defaults credit_limit and payment terms to zero', async () => {
    const response = await adminClient
      .post('/api/customers')
      .send({ code: 'CASH-01', name: 'Cash Buyer' });

    assert.equal(response.body.customer.credit_limit, '0.00');
    assert.equal(response.body.customer.payment_terms_days, 0);
  });

  it('rejects a negative credit limit at the boundary, not at the constraint', async () => {
    const response = await adminClient
      .post('/api/customers')
      .send({ code: 'NEG-01', name: 'Negative', credit_limit: '-5' });

    assert.equal(response.status, 400);
    assert.ok(
      response.body.error.details.some((d: { field: string }) => d.field === 'credit_limit'),
    );
  });

  it('rejects implausible payment terms', async () => {
    const response = await adminClient
      .post('/api/customers')
      .send({ code: 'LONG-01', name: 'Long', payment_terms_days: 9999 });

    assert.equal(response.status, 400);
  });

  it('returns 400 naming the field for an unknown price list', async () => {
    const response = await adminClient
      .post('/api/customers')
      .send({ code: 'PL-01', name: 'Priced', price_list_id: '999999' });

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'unknown_reference');
    assert.equal(response.body.error.field, 'price_list_id');
  });
});

describe('/api/suppliers -- soft delete column', () => {
  beforeEach(clearAll);

  it('exposes deleted_at, added by migration 0014', async () => {
    const response = await adminClient
      .post('/api/suppliers')
      .send({ code: 'NEW-01', name: 'New Supplier' });

    assert.equal(response.status, 201);
    assert.equal('deleted_at' in response.body.supplier, true);
    assert.equal(response.body.supplier.deleted_at, null);
  });

  it('keeps a retired code reserved, so it cannot be handed to somebody else', async () => {
    const created = await adminClient
      .post('/api/suppliers')
      .send({ code: 'ONCE-01', name: 'First holder' });
    await ENTITIES[0]!.reference(created.body.supplier.id);
    await adminClient.delete(`/api/suppliers/${created.body.supplier.id}`);

    // The unique constraint spans soft-deleted rows on purpose: reusing the
    // code would make historical receipts ambiguous about who delivered.
    const response = await adminClient
      .post('/api/suppliers')
      .send({ code: 'ONCE-01', name: 'Second holder' });

    assert.equal(response.status, 409);
    assert.equal(response.body.error.field, 'code');
  });
});
