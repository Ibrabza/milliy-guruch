/**
 * Staff business logic. Every statement this API runs against `staff` is in
 * this file; the route and controller layers above it contain no SQL.
 */

import { query } from '../db/pool.ts';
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
import { deleteOrSoftDelete, type DeleteOutcome } from './deletion.ts';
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

export async function create(input: CreateStaffInput): Promise<StaffWithExpenses> {
  const { rows } = await query<StaffRow>(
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
  return toStaffWithExpenses(row);
}

/**
 * There is deliberately no unique constraint on `full_name`.
 *
 * Two people called Akmal Rakhimov is a fact about the world, not a data-entry
 * error, and a unique index would force the second one to be entered under a
 * name nobody calls them. Telling them apart is what `position` and `phone` are
 * for.
 */
export async function update(id: string, input: UpdateStaffInput): Promise<StaffWithExpenses> {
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

  const { rowCount } = await query(
    `UPDATE staff SET ${sets.join(', ')} WHERE id = $1 AND deleted_at IS NULL`,
    values,
  );

  if (rowCount === 0) throw notFound('Сотрудник не найден');

  const updated = await findById(id);
  if (updated === null) throw notFound('Сотрудник не найден');
  return updated;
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
export async function remove(id: string): Promise<DeleteOutcome> {
  return deleteOrSoftDelete('staff', id);
}
