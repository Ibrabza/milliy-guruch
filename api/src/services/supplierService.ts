/**
 * Supplier business logic. Every statement this API runs against `suppliers`
 * is in this file; the route and controller layers contain no SQL.
 */

import type { PoolClient } from 'pg';

import { query, withTransaction } from '../db/pool.ts';
import { SUPPLIER_COLUMNS, SUPPLIER_SORT, type Supplier } from '../domain/supplier.ts';
import { notFound } from '../errors.ts';
import type {
  CreateSupplierInput,
  ListSuppliersQuery,
  UpdateSupplierInput,
} from '../schemas/suppliers.ts';
import { deletedVerb, recordAudit } from './audit.ts';
import { deleteOrSoftDeleteIn, type DeleteOutcome } from './deletion.ts';
import { Bindings, paginate, type ListResult } from './listQuery.ts';
import { translateUniqueViolation } from './pgErrors.ts';

const UNIQUE_CONSTRAINTS = {
  suppliers_code_key: {
    field: 'code',
    message: 'A supplier with that code already exists',
  },
} as const;

export async function list(params: ListSuppliersQuery): Promise<ListResult<Supplier>> {
  const bindings = new Bindings();
  const where: string[] = [];

  // Retired suppliers are hidden unless asked for. This is the default that
  // makes soft delete behave like delete for everyone who has not opted in.
  if (!params.includeDeleted) {
    where.push('s.deleted_at IS NULL');
  }

  if (params.search !== undefined) {
    const term = bindings.bind(`%${params.search}%`);
    where.push(`(s.code ILIKE ${term} OR s.name ILIKE ${term} OR s.tax_id ILIKE ${term})`);
  }

  if (params.is_active !== undefined) {
    where.push(`s.is_active = ${bindings.bind(params.is_active)}`);
  }

  return paginate<Supplier>({
    select: SUPPLIER_COLUMNS,
    from: 'suppliers s',
    where,
    sortExpression: SUPPLIER_SORT[params.sort],
    order: params.order,
    tiebreaker: 's.id',
    page: params.page,
    pageSize: params.pageSize,
    bindings,
  });
}

/**
 * A single supplier.
 *
 * Soft-deleted rows are readable by id on purpose: a historical goods receipt
 * links to its supplier, and that link must not 404 just because the supplier
 * has since been retired. Hiding them applies to *lists*, where the row would
 * otherwise show up as a current option.
 */
export async function findById(id: string): Promise<Supplier | null> {
  const { rows } = await query<Supplier>(
    `SELECT ${SUPPLIER_COLUMNS} FROM suppliers s WHERE s.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

async function requireById(id: string): Promise<Supplier> {
  const supplier = await findById(id);
  if (supplier === null) {
    throw notFound('Supplier not found');
  }
  return supplier;
}

/**
 * requireById inside a write's transaction. `lock` holds the row until the
 * transaction ends, so the `before` the audit log records is the state this
 * write actually replaced.
 */
async function requireByIdIn(tx: PoolClient, id: string, lock = false): Promise<Supplier> {
  const { rows } = await tx.query<Supplier>(
    `SELECT ${SUPPLIER_COLUMNS} FROM suppliers s WHERE s.id = $1${lock ? ' FOR UPDATE' : ''}`,
    [id],
  );
  const row = rows[0];
  if (row === undefined) {
    throw notFound('Supplier not found');
  }
  return row;
}

async function insertRow(tx: PoolClient, input: CreateSupplierInput): Promise<Supplier> {
  try {
    const { rows } = await tx.query<Supplier>(
      `INSERT INTO suppliers AS s (code, name, tax_id, phone, email, address, is_active)
            VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING ${SUPPLIER_COLUMNS}`,
      [
        input.code,
        input.name,
        input.tax_id ?? null,
        input.phone ?? null,
        input.email ?? null,
        input.address ?? null,
        input.is_active,
      ],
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
 * Presence is tested with `in` rather than `!== undefined` for the nullable
 * columns, because `{ phone: null }` must clear the column while an absent
 * `phone` leaves it untouched -- a distinction `input.phone ?? existing.phone`
 * would destroy.
 */
async function updateRow(
  tx: PoolClient,
  id: string,
  input: UpdateSupplierInput,
): Promise<Supplier> {
  const sets: string[] = [];
  const values: unknown[] = [];

  const assign = (column: string, value: unknown): void => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };

  if (input.code !== undefined) assign('code', input.code);
  if (input.name !== undefined) assign('name', input.name);
  if ('tax_id' in input) assign('tax_id', input.tax_id ?? null);
  if ('phone' in input) assign('phone', input.phone ?? null);
  if ('email' in input) assign('email', input.email ?? null);
  if ('address' in input) assign('address', input.address ?? null);
  if (input.is_active !== undefined) assign('is_active', input.is_active);

  if (sets.length === 0) {
    return requireByIdIn(tx, id);
  }

  values.push(id);

  try {
    const { rows } = await tx.query<Supplier>(
      `UPDATE suppliers AS s
          SET ${sets.join(', ')}
        WHERE s.id = $${values.length}
    RETURNING ${SUPPLIER_COLUMNS}`,
      values,
    );

    const updated = rows[0];
    if (updated === undefined) {
      throw notFound('Supplier not found');
    }

    // updated_at is maintained by the touch trigger from migration 0003.
    return updated;
  } catch (err) {
    translateUniqueViolation(err, UNIQUE_CONSTRAINTS);
  }
}

/**
 * Remove the supplier if nothing references it, retire it if something does.
 *
 * See deleteOrSoftDelete for why this attempts the delete rather than probing
 * for references first.
 */
export async function remove(id: string, userId: string): Promise<DeleteOutcome> {
  return withTransaction(async (tx) => {
    const before = await requireByIdIn(tx, id);
    const outcome = await deleteOrSoftDeleteIn(tx, 'suppliers', id);
    // Retiring an already-retired row changed nothing and was logged the
    // first time.
    if (outcome !== 'already_deleted') {
      await recordAudit(tx, {
        userId,
        action: 'delete',
        entity: 'supplier',
        entityId: id,
        summary: `Поставщик «${before.name}» ${deletedVerb(outcome)}`,
        before,
        meta: { outcome, via: '/api/suppliers' },
      });
    }
    return outcome;
  });
}

/* ── writes, each with its audit row ──────────────────────────────────────
   One transaction per request: the change and its entry in the audit log
   (src/services/audit.ts) commit together or not at all.
   ───────────────────────────────────────────────────────────────────────── */

export async function create(input: CreateSupplierInput, userId: string): Promise<Supplier> {
  return withTransaction(async (tx) => {
    const created = await insertRow(tx, input);
    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'supplier',
      entityId: created.id,
      summary: `Поставщик «${created.name}» создан`,
      after: created,
      meta: { via: '/api/suppliers' },
    });
    return created;
  });
}

export async function update(
  id: string,
  input: UpdateSupplierInput,
  userId: string,
): Promise<Supplier> {
  return withTransaction(async (tx) => {
    const before = await requireByIdIn(tx, id, true);
    const updated = await updateRow(tx, id, input);
    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'supplier',
      entityId: id,
      summary: `Поставщик «${before.name}» изменён`,
      before,
      after: updated,
      meta: { via: '/api/suppliers' },
    });
    return updated;
  });
}
