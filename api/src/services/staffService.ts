/**
 * Staff business logic. Every statement this API runs against `staff` is in
 * this file; the route and controller layers above it contain no SQL.
 */

import type { PoolClient } from 'pg';

import { query, withTransaction } from '../db/pool.ts';
import {
  STAFF_COLUMNS,
  STAFF_EXPENSE_ROLLUP,
  STAFF_SORT,
  toStaffWithExpenses,
  type Staff,
  type StaffWithExpenses,
} from '../domain/staff.ts';
import { badRequest, notFound } from '../errors.ts';
import type { CreateStaffInput, ListStaffQuery, UpdateStaffInput } from '../schemas/staff.ts';
import { deletedVerb, recordAudit } from './audit.ts';
import { deleteOrSoftDeleteIn, type DeleteOutcome } from './deletion.ts';
import { Bindings, paginate, type ListResult } from './listQuery.ts';

/** The row shape before the numeric columns are converted. */
type StaffRow = Staff & { expenses_total: string; expenses_count: string };

export async function list(params: ListStaffQuery): Promise<ListResult<StaffWithExpenses>> {
  const bindings = new Bindings();
  // Retired staff are never listed. Unlike `is_active`, which is a filter the
  // caller controls, deleted_at is not a state the API exposes a view of.
  const where: string[] = ['s.deleted_at IS NULL'];

  if (params.search !== undefined) {
    // Bound once and referenced three times: separate binds would push the same
    // string into the parameter list under three numbers for no benefit.
    const term = bindings.bind(`%${params.search}%`);
    where.push(`(s.full_name ILIKE ${term} OR s.position ILIKE ${term} OR s.phone ILIKE ${term})`);
  }

  if (params.is_active !== undefined) {
    where.push(`s.is_active = ${bindings.bind(params.is_active)}`);
  }

  const result = await paginate<StaffRow>({
    select: `${STAFF_COLUMNS}, ${STAFF_EXPENSE_ROLLUP}`,
    from: 'staff s',
    where,
    sortExpression: STAFF_SORT[params.sort],
    order: params.order,
    tiebreaker: 's.id',
    page: params.page,
    pageSize: params.pageSize,
    bindings,
  });

  return { data: result.data.map(toStaffWithExpenses), meta: result.meta };
}

export async function findById(id: string): Promise<StaffWithExpenses | null> {
  const { rows } = await query<StaffRow>(
    `SELECT ${STAFF_COLUMNS}, ${STAFF_EXPENSE_ROLLUP}
       FROM staff s
      WHERE s.id = $1 AND s.deleted_at IS NULL`,
    [id],
  );

  const row = rows[0];
  return row === undefined ? null : toStaffWithExpenses(row);
}

/**
 * One staff member inside a write's transaction, retired or not -- the audit
 * log's `before` for a delete is read before the row is retired. `lock` holds
 * the row so the `before` of an update is what the update replaced.
 */
async function readStaffIn(
  tx: PoolClient,
  id: string,
  options: { lock?: boolean; includeRetired?: boolean } = {},
): Promise<StaffWithExpenses | null> {
  const { rows } = await tx.query<StaffRow>(
    `SELECT ${STAFF_COLUMNS}, ${STAFF_EXPENSE_ROLLUP}
       FROM staff s
      WHERE s.id = $1${options.includeRetired ? '' : ' AND s.deleted_at IS NULL'}
      ${options.lock ? 'FOR UPDATE OF s' : ''}`,
    [id],
  );

  const row = rows[0];
  return row === undefined ? null : toStaffWithExpenses(row);
}

export async function create(input: CreateStaffInput, userId: string): Promise<StaffWithExpenses> {
  return withTransaction(async (tx) => {
    const { rows } = await tx.query<StaffRow>(
      `WITH inserted AS (
         INSERT INTO staff (full_name, position, phone, is_active)
         VALUES ($1, $2, $3, $4)
         RETURNING *
       )
       SELECT ${STAFF_COLUMNS}, ${STAFF_EXPENSE_ROLLUP} FROM inserted s`,
      [input.full_name, input.position ?? null, input.phone ?? null, input.is_active],
    );

    const row = rows[0];
    if (row === undefined) throw new Error('INSERT ... RETURNING produced no row');
    const created = toStaffWithExpenses(row);

    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'staff',
      entityId: created.id,
      summary: `Сотрудник «${created.full_name}» добавлен`,
      after: created,
    });
    return created;
  });
}

/**
 * There is deliberately no unique constraint on `full_name`.
 *
 * Two people called Akmal Rakhimov is a fact about the world, not a data-entry
 * error, and a unique index would force the second one to be entered under a
 * name nobody calls them. Telling them apart is what `position` and `phone` are
 * for.
 */
export async function update(
  id: string,
  input: UpdateStaffInput,
  userId: string,
): Promise<StaffWithExpenses> {
  const sets: string[] = [];
  const values: unknown[] = [id];

  const push = (column: string, value: unknown): void => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };

  // `!== undefined` rather than a truthiness check: `null` is a meaningful
  // value here (clear the column) and `false` is one for is_active.
  if (input.full_name !== undefined) push('full_name', input.full_name);
  if (input.position !== undefined) push('position', input.position);
  if (input.phone !== undefined) push('phone', input.phone);
  if (input.is_active !== undefined) push('is_active', input.is_active);

  // Guaranteed non-empty by the schema's refine(), but an empty SET is a syntax
  // error rather than a no-op, so it is not left to chance.
  if (sets.length === 0) throw badRequest('Нечего обновлять');

  return withTransaction(async (tx) => {
    const before = await readStaffIn(tx, id, { lock: true });
    if (before === null) throw notFound('Сотрудник не найден');

    await tx.query(`UPDATE staff SET ${sets.join(', ')} WHERE id = $1`, values);

    const updated = await readStaffIn(tx, id);
    if (updated === null) throw notFound('Сотрудник не найден');

    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'staff',
      entityId: id,
      summary: `Сотрудник «${before.full_name}» изменён`,
      before,
      after: updated,
    });
    return updated;
  });
}

/**
 * Delete a staff member, or retire one who has spent company money.
 *
 * The rule the rest of the application uses (src/services/deletion.ts): a row
 * nothing references is removed outright, one that appears on an expense keeps
 * existing so the expense stays attributable. `expenses.staff_id` is
 * ON DELETE RESTRICT, which is what makes the attempt itself the check.
 *
 * Note what this does *not* do: it does not delete their expenses. Money the
 * company spent stays spent when the person who spent it leaves, and a delete
 * that quietly reduced the expense total would be the most damaging kind of
 * convenience.
 */
export async function remove(id: string, userId: string): Promise<DeleteOutcome> {
  return withTransaction(async (tx) => {
    const before = await readStaffIn(tx, id, { includeRetired: true });
    const outcome = await deleteOrSoftDeleteIn(tx, 'staff', id);

    // A repeat delete of a retired row changed nothing; the first was logged.
    if (outcome !== 'already_deleted') {
      await recordAudit(tx, {
        userId,
        action: 'delete',
        entity: 'staff',
        entityId: id,
        summary: `Сотрудник «${before?.full_name ?? `#${id}`}» ${deletedVerb(outcome)}`,
        before,
        meta: { outcome },
      });
    }
    return outcome;
  });
}
