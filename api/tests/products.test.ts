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
import { pool, query } from '../src/db/pool.ts';
import { recordReceipt } from '../src/services/stockService.ts';

after(closeDatabase);

let admin: TestUser;
let accountant: TestUser;
let adminClient: TestAgent;
let accountantClient: TestAgent;

let categoryId: string;
let supplierId: string;
let warehouseA: string;
let warehouseB: string;

async function insertOne(sql: string, params: unknown[] = []): Promise<string> {
  const { rows } = await query<{ id: string }>(sql, params);
  const row = rows[0];
  if (row === undefined) {
    throw new Error(`Fixture insert returned no row: ${sql}`);
  }
  return row.id;
}

/**
 * The reference rows products hang off. Recreated per describe block rather
 * than once, because several cases below delete products and the catalogue has
 * to come back to a known state.
 */
async function seedReferenceData(): Promise<void> {
  categoryId = await insertOne(
    `INSERT INTO product_categories (name) VALUES ('Grains') RETURNING id`,
  );
  supplierId = await insertOne(
    `INSERT INTO suppliers (code, name) VALUES ('SUP-01', 'Tashkent Trading') RETURNING id`,
  );
  warehouseA = await insertOne(
    `INSERT INTO warehouses (code, name) VALUES ('WH-A', 'Central Depot') RETURNING id`,
  );
  warehouseB = await insertOne(
    `INSERT INTO warehouses (code, name) VALUES ('WH-B', 'City Branch') RETURNING id`,
  );
}

before(async () => {
  await resetDatabase();
  admin = await createTestUser({ email: 'admin@example.com', role: 'root_admin' });
  accountant = await createTestUser({ email: 'clerk@example.com', role: 'accountant' });
  adminClient = await loginAs(admin);
  accountantClient = await loginAs(accountant);
  await seedReferenceData();
});

/**
 * Clear products without disturbing the users, sessions or reference rows the
 * suite is built on. Children first: every FK into products is ON DELETE
 * RESTRICT by design.
 */
async function clearProducts(): Promise<void> {
  await query('DELETE FROM product_warehouse_settings');
  await query('DELETE FROM product_suppliers');
  await query('DELETE FROM products');
  await query('ALTER TABLE products ALTER COLUMN id RESTART WITH 1');
}

async function seedProducts(count: number): Promise<void> {
  for (let i = 1; i <= count; i += 1) {
    const n = String(i).padStart(3, '0');
    await query(
      `INSERT INTO products (sku, barcode, name, category_id, primary_supplier_id,
                             unit_of_measure, base_price, is_active)
            VALUES ($1, $2, $3, $4, $5, 'kg', $6, $7)`,
      [
        `SKU-${n}`,
        `860000000${n}`,
        `Basmati Rice ${n}`,
        categoryId,
        supplierId,
        `${i}.5000`,
        i % 5 !== 0,
      ],
    );
  }
}

describe('GET /api/products -- pagination', () => {
  before(async () => {
    await clearProducts();
    await seedProducts(60);
  });

  it('returns the { data, meta } envelope with a default page size of 50', async () => {
    const response = await adminClient.get('/api/products');

    assert.equal(response.status, 200);
    assert.equal(response.body.data.length, 50);
    assert.deepEqual(response.body.meta, { page: 1, pageSize: 50, total: 60, totalPages: 2 });
  });

  it('pages without repeating or dropping a row', async () => {
    const first = await adminClient.get('/api/products?pageSize=25&page=1');
    const second = await adminClient.get('/api/products?pageSize=25&page=2');
    const third = await adminClient.get('/api/products?pageSize=25&page=3');

    assert.equal(first.body.data.length, 25);
    assert.equal(second.body.data.length, 25);
    assert.equal(third.body.data.length, 10);

    const ids = [...first.body.data, ...second.body.data, ...third.body.data].map(
      (p: { id: string }) => p.id,
    );
    assert.equal(new Set(ids).size, 60, 'pages overlapped or skipped rows');
  });

  it('reports the true total on a page past the end', async () => {
    const response = await adminClient.get('/api/products?pageSize=25&page=9');

    assert.equal(response.body.data.length, 0);
    assert.equal(response.body.meta.total, 60);
    assert.equal(response.body.meta.totalPages, 3);
  });

  it('rejects a pageSize above the maximum rather than clamping it', async () => {
    const response = await adminClient.get('/api/products?pageSize=1000');

    assert.equal(response.status, 400);
    assert.ok(response.body.error.details.some((d: { field: string }) => d.field === 'pageSize'));
  });

  it('sorts on a whitelisted column and rejects anything else', async () => {
    const sorted = await adminClient.get('/api/products?sort=sku&order=desc&pageSize=3');
    assert.deepEqual(
      sorted.body.data.map((p: { sku: string }) => p.sku),
      ['SKU-060', 'SKU-059', 'SKU-058'],
    );

    // The value would otherwise reach an ORDER BY, which cannot be parameterised.
    const rejected = await adminClient.get('/api/products?sort=base_price; DROP TABLE products');
    assert.equal(rejected.status, 400);

    const { rows } = await query<{ count: string }>(
      'SELECT count(*)::text AS count FROM products',
    );
    assert.equal(rows[0]?.count, '60');
  });

  it('keeps numeric columns as exact strings, never floats', async () => {
    const response = await adminClient.get('/api/products?search=SKU-003');
    // 3.5 would survive a float round trip; the point is that the value is a
    // string at all, so nothing downstream can be tempted to do maths on it.
    assert.equal(response.body.data[0].base_price, '3.5000');
    assert.equal(typeof response.body.data[0].base_price, 'string');
  });
});

describe('GET /api/products -- search and filters', () => {
  before(async () => {
    await clearProducts();
    await seedProducts(30);
  });

  it('matches on SKU', async () => {
    const response = await adminClient.get('/api/products?search=SKU-007');
    assert.equal(response.body.meta.total, 1);
    assert.equal(response.body.data[0].sku, 'SKU-007');
  });

  it('matches on barcode', async () => {
    const response = await adminClient.get('/api/products?search=860000000012');
    assert.equal(response.body.meta.total, 1);
    assert.equal(response.body.data[0].sku, 'SKU-012');
  });

  it('matches on name', async () => {
    const response = await adminClient.get('/api/products?search=Basmati Rice 021');
    assert.equal(response.body.meta.total, 1);
    assert.equal(response.body.data[0].sku, 'SKU-021');
  });

  it('matches case-insensitively', async () => {
    const response = await adminClient.get('/api/products?search=basmati rice 004');
    assert.equal(response.body.meta.total, 1);
  });

  it('filters on category', async () => {
    const other = await insertOne(
      `INSERT INTO product_categories (name) VALUES ('Oils') RETURNING id`,
    );
    await query(
      `INSERT INTO products (sku, name, category_id, unit_of_measure)
            VALUES ('OIL-01', 'Sunflower Oil', $1, 'l')`,
      [other],
    );

    const inOther = await adminClient.get(`/api/products?category_id=${other}`);
    assert.equal(inOther.body.meta.total, 1);
    assert.equal(inOther.body.data[0].sku, 'OIL-01');

    const inGrains = await adminClient.get(`/api/products?category_id=${categoryId}`);
    assert.equal(inGrains.body.meta.total, 30);
  });

  it('filters on supplier', async () => {
    const response = await adminClient.get(`/api/products?supplier_id=${supplierId}`);
    assert.equal(response.body.meta.total, 30);
  });

  it('filters on is_active', async () => {
    // Every fifth seeded product is inactive.
    const inactive = await adminClient.get('/api/products?is_active=false');
    assert.equal(inactive.body.meta.total, 6);
    assert.ok(inactive.body.data.every((p: { is_active: boolean }) => !p.is_active));
  });

  it('lets an accountant read', async () => {
    const response = await accountantClient.get('/api/products');
    assert.equal(response.status, 200);
  });
});

describe('POST /api/products -- uniqueness conflicts', () => {
  beforeEach(clearProducts);

  const body = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    sku: 'RICE-25',
    barcode: '8600000000001',
    name: 'Basmati 25kg',
    category_id: categoryId,
    unit_of_measure: 'kg',
    base_price: '125000.5000',
    ...overrides,
  });

  it('creates a product and returns 201', async () => {
    const response = await adminClient.post('/api/products').send(body());

    assert.equal(response.status, 201);
    assert.equal(response.body.product.sku, 'RICE-25');
    assert.equal(response.body.product.base_price, '125000.5000');
    assert.equal(response.body.product.deleted_at, null);
  });

  it('uppercases the SKU so casing cannot mint a duplicate product', async () => {
    const response = await adminClient.post('/api/products').send(body({ sku: 'rice-25' }));
    assert.equal(response.body.product.sku, 'RICE-25');
  });

  it('returns 409 naming sku on a duplicate SKU, not a 500', async () => {
    await adminClient.post('/api/products').send(body());
    const response = await adminClient.post('/api/products').send(body({ barcode: '999' }));

    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, 'conflict');
    assert.equal(response.body.error.field, 'sku');
    assert.match(response.body.error.message, /SKU already exists/i);
  });

  it('returns 409 naming barcode on a duplicate barcode', async () => {
    await adminClient.post('/api/products').send(body());
    const response = await adminClient.post('/api/products').send(body({ sku: 'RICE-50' }));

    assert.equal(response.status, 409);
    assert.equal(response.body.error.field, 'barcode');
    assert.match(response.body.error.message, /barcode already exists/i);
  });

  it('allows many products with no barcode at all', async () => {
    // A UNIQUE constraint permits many NULLs, which is exactly why barcode is
    // nullable -- most wholesale lines do not have one.
    const first = await adminClient.post('/api/products').send(body({ barcode: null }));
    const second = await adminClient
      .post('/api/products')
      .send(body({ sku: 'RICE-50', barcode: '' }));

    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(second.body.product.barcode, null);
  });

  it('reports a conflict on rename through PATCH too', async () => {
    const first = await adminClient.post('/api/products').send(body());
    await adminClient.post('/api/products').send(body({ sku: 'RICE-50', barcode: '222' }));

    const response = await adminClient
      .patch(`/api/products/${first.body.product.id}`)
      .send({ sku: 'RICE-50' });

    assert.equal(response.status, 409);
    assert.equal(response.body.error.field, 'sku');
  });

  it('returns 400 naming the field for an unknown category', async () => {
    const response = await adminClient.post('/api/products').send(body({ category_id: '999999' }));

    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'unknown_reference');
    assert.equal(response.body.error.field, 'category_id');
  });

  it('returns 400 naming the field for an unknown supplier', async () => {
    const response = await adminClient
      .post('/api/products')
      .send(body({ primary_supplier_id: '999999' }));

    assert.equal(response.status, 400);
    assert.equal(response.body.error.field, 'primary_supplier_id');
  });

  it('rejects an unknown unit_of_measure', async () => {
    const response = await adminClient.post('/api/products').send(body({ unit_of_measure: 'furlong' }));
    assert.equal(response.status, 400);
  });

  it('rejects a price with more precision than the column holds', async () => {
    const response = await adminClient.post('/api/products').send(body({ base_price: '1.000005' }));

    assert.equal(response.status, 400);
    assert.ok(response.body.error.details.some((d: { field: string }) => d.field === 'base_price'));
  });

  it('forbids an accountant creating one', async () => {
    const response = await accountantClient.post('/api/products').send(body());
    assert.equal(response.status, 403);
  });
});

describe('DELETE /api/products/:id -- soft delete exclusion', () => {
  let unreferenced: string;
  let referenced: string;

  beforeEach(async () => {
    await clearProducts();

    const first = await adminClient.post('/api/products').send({
      sku: 'FREE-01',
      name: 'Never used',
      category_id: categoryId,
      unit_of_measure: 'pcs',
    });
    unreferenced = first.body.product.id;

    const second = await adminClient.post('/api/products').send({
      sku: 'USED-01',
      name: 'Has stock history',
      category_id: categoryId,
      unit_of_measure: 'kg',
    });
    referenced = second.body.product.id;

    // A per-warehouse stocking rule is the cheapest referencing row to create.
    await query(
      'INSERT INTO product_warehouse_settings (product_id, warehouse_id) VALUES ($1, $2)',
      [referenced, warehouseA],
    );
  });

  it('hard deletes a product nothing references', async () => {
    const response = await adminClient.delete(`/api/products/${unreferenced}`);
    assert.equal(response.status, 204);

    const { rows } = await query('SELECT id FROM products WHERE id = $1', [unreferenced]);
    assert.equal(rows.length, 0, 'row should be gone entirely');
  });

  it('soft deletes a product a document references, keeping the row', async () => {
    const response = await adminClient.delete(`/api/products/${referenced}`);
    assert.equal(response.status, 204);

    const { rows } = await query<{ deleted_at: Date | null }>(
      'SELECT deleted_at FROM products WHERE id = $1',
      [referenced],
    );
    assert.equal(rows.length, 1, 'row must survive -- documents point at it');
    assert.notEqual(rows[0]?.deleted_at, null);
  });

  it('excludes soft-deleted products from lists by default', async () => {
    const before = await adminClient.get('/api/products');
    assert.equal(before.body.meta.total, 2);

    await adminClient.delete(`/api/products/${referenced}`);

    const after = await adminClient.get('/api/products');
    assert.equal(after.body.meta.total, 1);
    assert.deepEqual(
      after.body.data.map((p: { sku: string }) => p.sku),
      ['FREE-01'],
    );
  });

  it('includes them again with ?includeDeleted=true', async () => {
    await adminClient.delete(`/api/products/${referenced}`);

    const response = await adminClient.get('/api/products?includeDeleted=true');

    assert.equal(response.body.meta.total, 2);
    const retired = response.body.data.find((p: { sku: string }) => p.sku === 'USED-01');
    assert.notEqual(retired.deleted_at, null);
  });

  it('excludes them from search results too', async () => {
    await adminClient.delete(`/api/products/${referenced}`);

    const hidden = await adminClient.get('/api/products?search=USED-01');
    assert.equal(hidden.body.meta.total, 0);

    const shown = await adminClient.get('/api/products?search=USED-01&includeDeleted=true');
    assert.equal(shown.body.meta.total, 1);
  });

  it('still serves a soft-deleted product by id', async () => {
    // Historical order lines link to it; those links must not 404.
    await adminClient.delete(`/api/products/${referenced}`);

    const response = await adminClient.get(`/api/products/${referenced}`);
    assert.equal(response.status, 200);
    assert.notEqual(response.body.product.deleted_at, null);
  });

  it('is idempotent -- deleting an already-retired product is still 204', async () => {
    await adminClient.delete(`/api/products/${referenced}`);
    const again = await adminClient.delete(`/api/products/${referenced}`);
    assert.equal(again.status, 204);
  });

  it('returns 404 for a product that does not exist', async () => {
    const response = await adminClient.delete('/api/products/999999');
    assert.equal(response.status, 404);
  });

  it('forbids an accountant deleting one', async () => {
    const response = await accountantClient.delete(`/api/products/${unreferenced}`);
    assert.equal(response.status, 403);
  });
});

/**
 * ---------------------------------------------------------------------------
 * include=balances
 * ---------------------------------------------------------------------------
 */
describe('GET /api/products?include=balances', () => {
  let withStock: string;
  let withoutStock: string;

  before(async () => {
    await clearProducts();

    withStock = await insertOne(
      `INSERT INTO products (sku, name, category_id, unit_of_measure)
            VALUES ('STK-01', 'Stocked everywhere', $1, 'kg') RETURNING id`,
      [categoryId],
    );
    withoutStock = await insertOne(
      `INSERT INTO products (sku, name, category_id, unit_of_measure)
            VALUES ('STK-02', 'Held nowhere', $1, 'kg') RETURNING id`,
      [categoryId],
    );

    // Real stock, posted through the stock service rather than written into
    // stock_balances directly -- the rollup is trigger-maintained and a test
    // that forged it would be testing nothing.
    const receiptA = await insertOne(
      `INSERT INTO goods_receipts (supplier_id, warehouse_id, created_by)
            VALUES ($1, $2, $3) RETURNING id`,
      [supplierId, warehouseA, admin.id],
    );
    const receiptB = await insertOne(
      `INSERT INTO goods_receipts (supplier_id, warehouse_id, created_by)
            VALUES ($1, $2, $3) RETURNING id`,
      [supplierId, warehouseB, admin.id],
    );

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await recordReceipt(client, {
        warehouseId: warehouseA,
        items: [{ productId: withStock, quantity: '40' }],
        ref: { type: 'goods_receipt', id: receiptA },
        userId: admin.id,
      });
      await recordReceipt(client, {
        warehouseId: warehouseB,
        items: [{ productId: withStock, quantity: '15.5' }],
        ref: { type: 'goods_receipt', id: receiptB },
        userId: admin.id,
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  });

  it('omits balances unless asked', async () => {
    const response = await adminClient.get('/api/products');
    assert.equal('balances' in response.body.data[0], false);
  });

  it('attaches per-warehouse stock, ordered by warehouse code', async () => {
    const response = await adminClient.get('/api/products?include=balances&sort=sku');

    const stocked = response.body.data.find((p: { sku: string }) => p.sku === 'STK-01');
    assert.equal(stocked.balances.length, 2);
    assert.deepEqual(
      stocked.balances.map((b: { warehouse_code: string }) => b.warehouse_code),
      ['WH-A', 'WH-B'],
    );
    assert.equal(stocked.balances[0].quantity, '40.0000');
    assert.equal(stocked.balances[0].available, '40.0000');
    assert.equal(stocked.balances[0].reserved, '0.0000');
    assert.equal(stocked.balances[1].quantity, '15.5000');
    assert.equal(stocked.balances[1].warehouse_name, 'City Branch');
  });

  it('gives a product held nowhere an empty array, not a missing key', async () => {
    const response = await adminClient.get('/api/products?include=balances');

    const bare = response.body.data.find((p: { sku: string }) => p.sku === 'STK-02');
    assert.deepEqual(bare.balances, []);
    assert.equal(withoutStock === bare.id, true);
  });

  it('honours include=balances on the single-product route', async () => {
    const response = await adminClient.get(`/api/products/${withStock}?include=balances`);

    assert.equal(response.status, 200);
    assert.equal(response.body.product.balances.length, 2);
  });

  it('rejects an unknown include rather than silently ignoring it', async () => {
    // A typo'd ?include=balence must not quietly return products with no stock
    // and leave somebody debugging the frontend.
    const response = await adminClient.get('/api/products?include=balence');
    assert.equal(response.status, 400);
  });

  /**
   * -------------------------------------------------------------------------
   * The N+1 assertion
   * -------------------------------------------------------------------------
   *
   * Formulated as "the query count does not grow with the number of rows"
   * rather than as a fixed number. Session handling and auth add a constant
   * overhead per request that has nothing to do with this feature, and pinning
   * an absolute total would make the test fail the next time the session store
   * changes -- while still passing if balances went quadratic on a page twice
   * as large. Comparing two page sizes measures the thing that actually
   * matters.
   */
  it('issues no N+1 queries: the count is flat in the number of products', async () => {
    // Deliberately additive rather than starting from a clean table: the
    // products above now have ledger rows against them, and stock_movements is
    // append-only, so they cannot be deleted. The two requests below are scoped
    // with ?search=BULK- instead, which is a filter this feature has to handle
    // correctly anyway.
    const many: string[] = [];
    for (let i = 1; i <= 24; i += 1) {
      many.push(
        await insertOne(
          `INSERT INTO products (sku, name, category_id, unit_of_measure)
                VALUES ($1, $2, $3, 'kg') RETURNING id`,
          [`BULK-${String(i).padStart(3, '0')}`, `Bulk item ${i}`, categoryId],
        ),
      );
    }

    // Give every one of them stock in both warehouses, so a naive
    // implementation would have 48 balance lookups to make rather than 0.
    const receipt = await insertOne(
      `INSERT INTO goods_receipts (supplier_id, warehouse_id, created_by)
            VALUES ($1, $2, $3) RETURNING id`,
      [supplierId, warehouseA, admin.id],
    );
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await recordReceipt(client, {
        warehouseId: warehouseA,
        items: many.map((productId) => ({ productId, quantity: '5' })),
        ref: { type: 'goods_receipt', id: receipt },
        userId: admin.id,
      });
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const small = await countQueries(() =>
      adminClient.get('/api/products?search=BULK-&include=balances&pageSize=3'),
    );
    const large = await countQueries(() =>
      adminClient.get('/api/products?search=BULK-&include=balances&pageSize=24'),
    );

    assert.equal(small.result.body.data.length, 3);
    assert.equal(large.result.body.data.length, 24);
    assert.ok(
      large.result.body.data.every((p: { balances: unknown[] }) => p.balances.length === 1),
      'every product should have come back with its balance',
    );

    assert.equal(
      large.queries,
      small.queries,
      `serving 24 products took ${large.queries} queries but 3 took ${small.queries} -- ` +
        'the balance read is per-product rather than batched',
    );

    // A second, cruder net: whatever the constant overhead is, one page of
    // products with balances must not need anything like one query per row.
    assert.ok(
      large.queries < 12,
      `expected a handful of queries for one page, saw ${large.queries}`,
    );
  });
});

/**
 * Count the queries issued while `fn` runs.
 *
 * Patches pool.query, which is the single chokepoint every read in the
 * application goes through -- the `query` helper in src/db/pool.ts delegates to
 * it, and the stock service is handed the same pool object.
 */
async function countQueries<T>(fn: () => Promise<T>): Promise<{ result: T; queries: number }> {
  const original = pool.query.bind(pool);
  let queries = 0;

  (pool as { query: unknown }).query = (...args: unknown[]): unknown => {
    queries += 1;
    return (original as (...a: unknown[]) => unknown)(...args);
  };

  try {
    const result = await fn();
    return { result, queries };
  } finally {
    (pool as { query: unknown }).query = original;
  }
}
