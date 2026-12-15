/**
 * Warehouse business logic. Every statement this API runs against `warehouses`
 * is in this file; the route and controller layers above it contain no SQL.
 */

import type { PoolClient } from 'pg';

import { query, withTransaction } from '../db/pool.ts';
import { WAREHOUSE_COLUMNS, WAREHOUSE_SORT, type Warehouse } from '../domain/warehouse.ts';
import { notFound } from '../errors.ts';
import type {
  CreateWarehouseInput,
  ListWarehousesQuery,
  UpdateWarehouseInput,
} from '../schemas/warehouses.ts';
import { recordAudit } from './audit.ts';
import { Bindings, paginate, type ListResult } from './listQuery.ts';
import { translateDeleteRestriction, translateUniqueViolation } from './pgErrors.ts';

/**
 * Every unique constraint on `warehouses`, and what to tell a client that trips
 * one.
 *
 * Keyed on constraint name so the 409 can name the field. Without this map the
 * duplicate lands in the generic 500 path, and "Internal Server Error" is a
 * spectacularly unhelpful answer to "you already have a warehouse with that
 * code".
 */
const UNIQUE_CONSTRAINTS = {
  warehouses_code_key: {
    field: 'code',
    message: 'A warehouse with that code already exists',
  },
} as const;

export async function list(params: ListWarehousesQuery): Promise<ListResult<Warehouse>> {
  const bindings = new Bindings();
  const where: string[] = [];

  if (params.search !== undefined) {
    // Bound once and referenced twice: two binds would push the same string
    // into the parameter list under two numbers for no benefit.
    const term = bindings.bind(`%${params.search}%`);
    where.push(`(w.code ILIKE ${term} OR w.name ILIKE ${term})`);
  }

  if (params.is_active !== undefined) {
    where.push(`w.is_active = ${bindings.bind(params.is_active)}`);
  }

  return paginate<Warehouse>({
    select: WAREHOUSE_COLUMNS,
    from: 'warehouses w',
    where,
    sortExpression: WAREHOUSE_SORT[params.sort],
    order: params.order,
    tiebreaker: 'w.id',
    page: params.page,
    pageSize: params.pageSize,
    bindings,
  });
}

export async function findById(id: string): Promise<Warehouse | null> {
  const { rows } = await query<Warehouse>(
    `SELECT ${WAREHOUSE_COLUMNS} FROM warehouses w WHERE w.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

/** Same read, but 404s rather than returning null -- for the mutating paths. */
async function requireById(id: string): Promise<Warehouse> {
  const warehouse = await findById(id);
  if (warehouse === null) {
    throw notFound('Warehouse not found');
  }
  return warehouse;
}

/**
 * requireById inside a write's transaction. `lock` holds the row until the
 * transaction ends, so the `before` the audit log records is the state this
 * write actually replaced.
 */
async function requireByIdIn(tx: PoolClient, id: string, lock = false): Promise<Warehouse> {
  const { rows } = await tx.query<Warehouse>(
    `SELECT ${WAREHOUSE_COLUMNS} FROM warehouses w WHERE w.id = $1${lock ? ' FOR UPDATE' : ''}`,
    [id],
  );
  const row = rows[0];
  if (row === undefined) {
    throw notFound('Warehouse not found');
  }
  return row;
}

async function insertRow(tx: PoolClient, input: CreateWarehouseInput): Promise<Warehouse> {
  try {
    const { rows } = await tx.query<Warehouse>(
      // Aliased so RETURNING can use the same qualified column list as every
      // other read. Postgres allows the alias on INSERT and UPDATE alike.
      `INSERT INTO warehouses AS w (code, name, address, is_active)
            VALUES ($1, $2, $3, $4)
         RETURNING ${WAREHOUSE_COLUMNS}`,
      [input.code, input.name, input.address ?? null, input.is_active],
    );

    const created = rows[0];
    if (created === undefined) {
      throw new Error('INSERT ... RETURNING produced no row');
    }
    return created;
  } catch (err) {
    translateUniqueViolation(err, UNIQUE_CONSTRAINTS);
  }
}

/**
 * Partial update.
 *
 * The SET list is assembled from the keys actually present in the body, so
 * `{ address: null }` clears the address while an absent `address` leaves it
 * untouched -- a distinction `input.address ?? existing.address` would destroy,
 * and the reason this checks `in` rather than `!== undefined`.
 */
async function updateRow(
  tx: PoolClient,
  id: string,
  input: UpdateWarehouseInput,
): Promise<Warehouse> {
  const sets: string[] = [];
  const values: unknown[] = [];

  const assign = (column: string, value: unknown): void => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };

  if (input.code !== undefined) assign('code', input.code);
  if (input.name !== undefined) assign('name', input.name);
  if ('address' in input) assign('address', input.address ?? null);
  if (input.is_active !== undefined) assign('is_active', input.is_active);

  // The schema's refine() guarantees a non-empty body, but the SET list is
  // built dynamically and an empty one is a syntax error rather than a no-op.
  if (sets.length === 0) {
    return requireByIdIn(tx, id);
  }

  values.push(id);

  try {
    const { rows } = await tx.query<Warehouse>(
      `UPDATE warehouses AS w
          SET ${sets.join(', ')}
        WHERE w.id = $${values.length}
    RETURNING ${WAREHOUSE_COLUMNS}`,
      values,
    );

    const updated = rows[0];
    if (updated === undefined) {
      throw notFound('Warehouse not found');
    }

    // updated_at is maintained by the touch trigger attached in migration 0003,
    // so it is deliberately not set here.
    return updated;
  } catch (err) {
    translateUniqueViolation(err, UNIQUE_CONSTRAINTS);
  }
}

/**
 * ---------------------------------------------------------------------------
 * Delete
 * ---------------------------------------------------------------------------
 *
 * Warehouses are the one entity here with no soft delete, and that is the
 * schema's decision rather than this layer's: `warehouses` has no deleted_at
 * column, and migration 0003 records why -- a warehouse referenced by stock is
 * protected by ON DELETE RESTRICT, and a closed one is simply is_active =
 * false. There is no state in between worth modelling.
 *
 * So: hard delete, and only for a warehouse nothing has ever pointed at. That
 * check is the DELETE itself. Eleven tables reference warehouses (stock
 * movements, balances, reservations, receipts, orders, shipments, transfers
 * from both ends, returns, write-offs, adjustments, per-warehouse settings),
 * every one of them ON DELETE RESTRICT, so attempting the delete asks all
 * eleven questions atomically. A hand-written list of EXISTS probes would ask
 * the same questions in a way that goes stale the day a twelfth table is added
 * -- and would still be a TOCTOU race, since a receipt can be posted between
 * the probe and the delete.
 */
export async function remove(id: string, userId: string): Promise<void> {
  await withTransaction(async (tx) => {
    // Establishes 404-vs-409: without it, deleting a warehouse that never
    // existed and deleting one that is in use are indistinguishable at the
    // DELETE.
    const before = await requireByIdIn(tx, id, true);

    try {
      await tx.query('DELETE FROM warehouses WHERE id = $1', [id]);
    } catch (err) {
      translateDeleteRestriction(
        err,
        'This warehouse is referenced by existing documents and cannot be deleted. ' +
          'Set is_active to false to retire it instead.',
      );
    }

    await recordAudit(tx, {
      userId,
      action: 'delete',
      entity: 'warehouse',
      entityId: id,
      summary: `Склад «${before.name}» удалён`,
      before,
    });
  });
}

/* ── writes, each with its audit row ──────────────────────────────────────
   One transaction per request: the change and its entry in the audit log
   (src/services/audit.ts) commit together or not at all.
   ───────────────────────────────────────────────────────────────────────── */

export async function create(input: CreateWarehouseInput, userId: string): Promise<Warehouse> {
  return withTransaction(async (tx) => {
    const created = await insertRow(tx, input);
    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'warehouse',
      entityId: created.id,
      summary: `Склад «${created.name}» создан`,
      after: created,
    });
    return created;
  });
}

export async function update(
  id: string,
  input: UpdateWarehouseInput,
  userId: string,
): Promise<Warehouse> {
  return withTransaction(async (tx) => {
    const before = await requireByIdIn(tx, id, true);
    const updated = await updateRow(tx, id, input);
    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'warehouse',
      entityId: id,
      summary: `Склад «${before.name}» изменён`,
      before,
      after: updated,
    });
    return updated;
  });
}
