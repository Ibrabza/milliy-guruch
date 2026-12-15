/**
 * Product business logic. Every statement this API runs against `products` is
 * in this file; the route and controller layers contain no SQL.
 *
 * Note what is *not* here: any mention of stock_balances. Stock is read through
 * the stock service, which is the only module permitted to name that table (see
 * the header of src/services/stockService.ts). Attaching balances is therefore
 * a matter of asking that service for them and stitching the answer on, not of
 * adding a join.
 */

import type { PoolClient } from 'pg';

import { pool, query, withTransaction } from '../db/pool.ts';
import {
  PRODUCT_COLUMNS,
  PRODUCT_SORT,
  toProductBalance,
  type Product,
  type ProductWithBalances,
} from '../domain/product.ts';
import { notFound } from '../errors.ts';
import type {
  CreateProductInput,
  ListProductsQuery,
  UpdateProductInput,
} from '../schemas/products.ts';
import { deletedVerb, recordAudit } from './audit.ts';
import { deleteOrSoftDeleteIn, type DeleteOutcome } from './deletion.ts';
import { Bindings, paginate, type ListResult } from './listQuery.ts';
import { translateWriteConstraints } from './pgErrors.ts';
import { getBalancesForProducts } from './stockService.ts';

const UNIQUE_CONSTRAINTS = {
  products_sku_key: {
    field: 'sku',
    message: 'A product with that SKU already exists',
  },
  products_barcode_key: {
    field: 'barcode',
    message: 'A product with that barcode already exists',
  },
} as const;

const FOREIGN_KEYS = {
  products_category_id_fkey: {
    field: 'category_id',
    message: 'No category with that id exists',
  },
  products_primary_supplier_id_fkey: {
    field: 'primary_supplier_id',
    message: 'No supplier with that id exists',
  },
} as const;

/**
 * List products, optionally with per-warehouse stock attached.
 *
 * ## The query budget
 *
 * Two queries, always, regardless of page size:
 *
 *   1. the page of products (which carries its own total -- see paginate);
 *   2. one batch balance read for every product on that page, if and only if
 *      `include=balances` was asked for.
 *
 * The N+1 this avoids is not hypothetical. The natural implementation asks the
 * stock service for each product's levels inside the map, which on a default
 * page is fifty sequential round trips before the response starts, and grows
 * with page size. `tests/products.test.ts` counts the queries a request issues
 * and fails if that number scales with the number of rows.
 */
export async function list(
  params: ListProductsQuery,
): Promise<ListResult<Product | ProductWithBalances>> {
  const bindings = new Bindings();
  const where: string[] = [];

  if (!params.includeDeleted) {
    where.push('p.deleted_at IS NULL');
  }

  if (params.search !== undefined) {
    // Bound once, referenced three times.
    const term = bindings.bind(`%${params.search}%`);
    where.push(`(p.sku ILIKE ${term} OR p.barcode ILIKE ${term} OR p.name ILIKE ${term})`);
  }

  if (params.category_id !== undefined) {
    where.push(`p.category_id = ${bindings.bind(params.category_id)}`);
  }

  if (params.supplier_id !== undefined) {
    where.push(`p.primary_supplier_id = ${bindings.bind(params.supplier_id)}`);
  }

  if (params.is_active !== undefined) {
    where.push(`p.is_active = ${bindings.bind(params.is_active)}`);
  }

  const page = await paginate<Product>({
    select: PRODUCT_COLUMNS,
    from: 'products p',
    where,
    sortExpression: PRODUCT_SORT[params.sort],
    order: params.order,
    tiebreaker: 'p.id',
    page: params.page,
    pageSize: params.pageSize,
    bindings,
  });

  if (!params.include.balances) {
    return page;
  }

  return { data: await attachBalances(page.data), meta: page.meta };
}

/**
 * Attach per-warehouse stock to a set of products using one batch read.
 *
 * The grouping happens here in memory rather than in SQL because the balance
 * rows come back from another service, not from a join this file controls --
 * which is the whole point of the arrangement.
 */
async function attachBalances(products: Product[]): Promise<ProductWithBalances[]> {
  if (products.length === 0) {
    return [];
  }

  // The pool, not a checked-out client: this is a plain read that joins no
  // caller's transaction. See the Queryable note in stockService.
  const levels = await getBalancesForProducts(
    pool,
    products.map((product) => product.id),
  );

  const byProduct = new Map<string, ProductWithBalances['balances']>();
  for (const level of levels) {
    const existing = byProduct.get(level.productId);
    if (existing === undefined) {
      byProduct.set(level.productId, [toProductBalance(level)]);
    } else {
      existing.push(toProductBalance(level));
    }
  }

  // A product held in no warehouse gets [] rather than a missing key, so a
  // client needs one code path to render stock rather than two.
  return products.map((product) => ({
    ...product,
    balances: byProduct.get(product.id) ?? [],
  }));
}

/**
 * A single product.
 *
 * Soft-deleted products stay readable by id: every historical order line points
 * at one, and those links must not 404 because the product was later retired.
 * The exclusion applies to lists, where a retired SKU would otherwise look like
 * something you can still sell.
 */
export async function findById(id: string): Promise<Product | null> {
  const { rows } = await query<Product>(
    `SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** As findById, with stock attached. One extra query, never more. */
export async function findByIdWithBalances(id: string): Promise<ProductWithBalances | null> {
  const product = await findById(id);
  if (product === null) {
    return null;
  }
  const [withBalances] = await attachBalances([product]);
  return withBalances ?? null;
}

async function requireById(id: string): Promise<Product> {
  const product = await findById(id);
  if (product === null) {
    throw notFound('Product not found');
  }
  return product;
}

/**
 * requireById inside a write's transaction. `lock` holds the row until the
 * transaction ends, so the `before` the audit log records is the state this
 * write actually replaced.
 */
async function requireByIdIn(tx: PoolClient, id: string, lock = false): Promise<Product> {
  const { rows } = await tx.query<Product>(
    `SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.id = $1${lock ? ' FOR UPDATE' : ''}`,
    [id],
  );
  const row = rows[0];
  if (row === undefined) {
    throw notFound('Product not found');
  }
  return row;
}

async function insertRow(tx: PoolClient, input: CreateProductInput): Promise<Product> {
  try {
    const { rows } = await tx.query<Product>(
      `INSERT INTO products AS p
              (sku, barcode, name, description, category_id, primary_supplier_id,
               unit_of_measure, base_price, default_cost, reorder_point, is_active)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         RETURNING ${PRODUCT_COLUMNS}`,
      [
        input.sku,
        input.barcode ?? null,
        input.name,
        input.description ?? null,
        input.category_id,
        input.primary_supplier_id ?? null,
        input.unit_of_measure,
        // Decimal strings, never JS numbers -- see decimalField.
        input.base_price,
        input.default_cost,
        input.reorder_point,
        input.is_active,
      ],
    );

    const created = rows[0];
    if (created === undefined) {
      throw new Error('INSERT ... RETURNING produced no row');
    }
    return created;
  } catch (err) {
    translateWriteConstraints(err, { unique: UNIQUE_CONSTRAINTS, foreignKey: FOREIGN_KEYS });
  }
}

async function updateRow(
  tx: PoolClient,
  id: string,
  input: UpdateProductInput,
): Promise<Product> {
  const sets: string[] = [];
  const values: unknown[] = [];

  const assign = (column: string, value: unknown): void => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };

  if (input.sku !== undefined) assign('sku', input.sku);
  if ('barcode' in input) assign('barcode', input.barcode ?? null);
  if (input.name !== undefined) assign('name', input.name);
  if ('description' in input) assign('description', input.description ?? null);
  if (input.category_id !== undefined) assign('category_id', input.category_id);
  if ('primary_supplier_id' in input) {
    assign('primary_supplier_id', input.primary_supplier_id ?? null);
  }
  if (input.unit_of_measure !== undefined) assign('unit_of_measure', input.unit_of_measure);
  if (input.base_price !== undefined) assign('base_price', input.base_price);
  if (input.default_cost !== undefined) assign('default_cost', input.default_cost);
  if (input.reorder_point !== undefined) assign('reorder_point', input.reorder_point);
  if (input.is_active !== undefined) assign('is_active', input.is_active);

  if (sets.length === 0) {
    return requireByIdIn(tx, id);
  }

  values.push(id);

  try {
    const { rows } = await tx.query<Product>(
      `UPDATE products AS p
          SET ${sets.join(', ')}
        WHERE p.id = $${values.length}
    RETURNING ${PRODUCT_COLUMNS}`,
      values,
    );

    const updated = rows[0];
    if (updated === undefined) {
      throw notFound('Product not found');
    }

    // updated_at is maintained by the touch trigger from migration 0003.
    return updated;
  } catch (err) {
    translateWriteConstraints(err, { unique: UNIQUE_CONSTRAINTS, foreignKey: FOREIGN_KEYS });
  }
}

/**
 * Remove the product if nothing references it, retire it if something does.
 *
 * In practice a product that has ever moved stock is always the second case:
 * stock_movements is append-only, so its rows outlive any attempt to tidy up,
 * and the FK from stock_movements.product_id is ON DELETE RESTRICT.
 */
export async function remove(id: string, userId: string): Promise<DeleteOutcome> {
  return withTransaction(async (tx) => {
    const before = await requireByIdIn(tx, id);
    const outcome = await deleteOrSoftDeleteIn(tx, 'products', id);
    // Retiring an already-retired row changed nothing and was logged the
    // first time.
    if (outcome !== 'already_deleted') {
      await recordAudit(tx, {
        userId,
        action: 'delete',
        entity: 'item',
        entityId: id,
        summary: `Товар «${before.name}» ${deletedVerb(outcome)}`,
        before,
        meta: { outcome, via: '/api/products' },
      });
    }
    return outcome;
  });
}

/* ── writes, each with its audit row ──────────────────────────────────────
   One transaction per request: the change and its entry in the audit log
   (src/services/audit.ts) commit together or not at all.
   ───────────────────────────────────────────────────────────────────────── */

export async function create(input: CreateProductInput, userId: string): Promise<Product> {
  return withTransaction(async (tx) => {
    const created = await insertRow(tx, input);
    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'item',
      entityId: created.id,
      summary: `Товар «${created.name}» создан`,
      after: created,
      meta: { via: '/api/products' },
    });
    return created;
  });
}

export async function update(
  id: string,
  input: UpdateProductInput,
  userId: string,
): Promise<Product> {
  return withTransaction(async (tx) => {
    const before = await requireByIdIn(tx, id, true);
    const updated = await updateRow(tx, id, input);
    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'item',
      entityId: id,
      summary: `Товар «${before.name}» изменён`,
      before,
      after: updated,
      meta: { via: '/api/products' },
    });
    return updated;
  });
}
