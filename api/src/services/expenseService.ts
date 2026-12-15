/**
 * Company expense business logic. Every statement this API runs against
 * `expenses` is in this file.
 */

import type { PoolClient } from 'pg';

import { query, withTransaction } from '../db/pool.ts';
import { formatMoney } from '../domain/audit.ts';
import {
  EXPENSE_COLUMNS,
  EXPENSE_FROM,
  EXPENSE_SORT,
  toExpense,
  type Expense,
  type ExpenseSummary,
} from '../domain/expense.ts';
import { badRequest, notFound, unknownReference } from '../errors.ts';
import type {
  CreateExpenseInput,
  ListExpensesQuery,
  UpdateExpenseInput,
} from '../schemas/expenses.ts';
import { recordAudit } from './audit.ts';
import { Bindings, paginate, type ListResult } from './listQuery.ts';
import { FOREIGN_KEY_VIOLATION, isPgError } from './pgErrors.ts';

/** The row shape before amount and spent_on are converted for the wire. */
type ExpenseRow = Omit<Expense, 'amount' | 'spent_on'> & {
  amount: string;
  spent_on: Date;
};

/**
 * The filters, built once and used twice.
 *
 * The paginated query and the summary must agree on what "matching" means, and
 * the only way to guarantee that is for both to be handed the same fragments
 * and the same bind values. Building the WHERE clause in two places is how a
 * summary comes to describe a different set of rows than the list beside it --
 * which is worse than no summary, because it looks authoritative.
 */
function buildFilters(params: ListExpensesQuery): { where: string[]; bindings: Bindings } {
  const bindings = new Bindings();
  const where: string[] = [];

  if (params.staff_id !== undefined) {
    where.push(`e.staff_id = ${bindings.bind(params.staff_id)}`);
  }

  // Inclusive on both ends -- see the note on listExpensesQuery.
  if (params.from !== undefined) {
    where.push(`e.spent_on >= ${bindings.bind(params.from)}::date`);
  }
  if (params.to !== undefined) {
    where.push(`e.spent_on <= ${bindings.bind(params.to)}::date`);
  }

  if (params.min_amount !== undefined) {
    where.push(`e.amount >= ${bindings.bind(params.min_amount)}`);
  }
  if (params.max_amount !== undefined) {
    where.push(`e.amount <= ${bindings.bind(params.max_amount)}`);
  }

  if (params.search !== undefined) {
    // Searches the description, the note and the person -- "fuel", "receipt
    // missing" and "Akmal" are all things somebody types into one box expecting
    // it to work.
    const term = bindings.bind(`%${params.search}%`);
    where.push(`(e.title ILIKE ${term} OR e.note ILIKE ${term} OR s.full_name ILIKE ${term})`);
  }

  return { where, bindings };
}

/**
 * A filtered, sorted, paginated page of expenses *and* what the whole filtered
 * set adds up to.
 *
 * The summary is the reason this returns more than `paginate` does. A client
 * holding one page can only sum that page, which answers a question nobody
 * asked -- "total on page 2 of 7" is not a number anyone wants. Two queries
 * rather than one: the window-function trick `paginate` uses for `total` counts
 * rows, and there is no equivalent that sums a column over the pre-LIMIT set
 * without also being computed per row.
 */
export async function list(
  params: ListExpensesQuery,
): Promise<ListResult<Expense> & { summary: ExpenseSummary }> {
  const { where, bindings } = buildFilters(params);

  const result = await paginate<ExpenseRow>({
    select: EXPENSE_COLUMNS,
    from: EXPENSE_FROM,
    where,
    sortExpression: EXPENSE_SORT[params.sort],
    order: params.order,
    tiebreaker: 'e.id',
    page: params.page,
    pageSize: params.pageSize,
    bindings,
  });

  const summary = await summarise(params);

  return { data: result.data.map(toExpense), meta: result.meta, summary };
}

/**
 * What the filtered set totals, independent of paging.
 *
 * Rebuilds the filters from the same function the list uses rather than reusing
 * the bindings object, which `paginate` has by then appended LIMIT and OFFSET
 * to.
 */
export async function summarise(params: ListExpensesQuery): Promise<ExpenseSummary> {
  const { where, bindings } = buildFilters(params);
  const clause = where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`;

  const { rows } = await query<{ total: string; count: string }>(
    `SELECT COALESCE(SUM(e.amount), 0)::text AS total, count(*)::text AS count
       FROM ${EXPENSE_FROM} ${clause}`,
    bindings.values,
  );

  return { total: Number(rows[0]?.total ?? '0'), count: Number(rows[0]?.count ?? '0') };
}

export async function findById(id: string): Promise<Expense | null> {
  const { rows } = await query<ExpenseRow>(
    `SELECT ${EXPENSE_COLUMNS} FROM ${EXPENSE_FROM} WHERE e.id = $1`,
    [id],
  );

  const row = rows[0];
  return row === undefined ? null : toExpense(row);
}

/**
 * The same read inside a write's transaction, so the audit log's before/after
 * are what this transaction saw. `lock` takes the row for the rest of it, so a
 * concurrent edit cannot slip between the `before` and the UPDATE.
 */
async function readExpenseIn(tx: PoolClient, id: string, lock = false): Promise<Expense | null> {
  const { rows } = await tx.query<ExpenseRow>(
    `SELECT ${EXPENSE_COLUMNS} FROM ${EXPENSE_FROM} WHERE e.id = $1${lock ? ' FOR UPDATE OF e' : ''}`,
    [id],
  );

  const row = rows[0];
  return row === undefined ? null : toExpense(row);
}

/** "Расход «Бензин» на 70 000 (Хасан)". */
function expenseSummary(expense: Expense, verb = ''): string {
  return `Расход «${expense.title}» на ${formatMoney(expense.amount)} (${expense.staff_name})${verb}`;
}

/**
 * A staff_id naming nobody is a 400 rather than a 404, and rather than a 500
 * from the foreign key.
 *
 * The distinction matters: the thing that was not found is named by a *field of
 * the body*, not by the URL, and a 404 on `POST /api/expenses` would read as
 * "this endpoint does not exist". Same reasoning as `unknownReference`
 * throughout the rest of the API.
 */
function translateStaffReference(err: unknown): never {
  if (isPgError(err, FOREIGN_KEY_VIOLATION)) {
    throw unknownReference('Сотрудник не найден', 'staff_id');
  }
  throw err;
}

export async function create(input: CreateExpenseInput, userId: string): Promise<Expense> {
  return withTransaction(async (tx) => {
    // Checked explicitly as well as by the foreign key, because the FK cannot
    // see `deleted_at`: a retired staff member still satisfies it, and
    // attributing a new expense to somebody who has been removed from every
    // list is not something the API should quietly accept.
    const staff = await tx.query(`SELECT 1 FROM staff WHERE id = $1 AND deleted_at IS NULL`, [
      input.staff_id,
    ]);
    if (staff.rowCount === 0) throw unknownReference('Сотрудник не найден', 'staff_id');

    let id: string;
    try {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO expenses (staff_id, title, amount, spent_on, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [input.staff_id, input.title, input.amount, input.spent_on, input.note ?? null, userId],
      );

      const created = rows[0];
      if (created === undefined) throw new Error('INSERT ... RETURNING produced no row');
      id = created.id;
    } catch (err) {
      translateStaffReference(err);
    }

    // Re-read through the join so the response carries staff_name, which the
    // INSERT itself cannot produce.
    const expense = await readExpenseIn(tx, id);
    if (expense === null) throw new Error('The expense just written could not be read back');

    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'expense',
      entityId: expense.id,
      summary: expenseSummary(expense),
      after: expense,
    });
    return expense;
  });
}

export async function update(
  id: string,
  input: UpdateExpenseInput,
  userId: string,
): Promise<Expense> {
  const sets: string[] = [];
  const values: unknown[] = [id];

  const push = (column: string, value: unknown): void => {
    values.push(value);
    sets.push(`${column} = $${values.length}`);
  };

  if (input.staff_id !== undefined) push('staff_id', input.staff_id);
  if (input.title !== undefined) push('title', input.title);
  if (input.amount !== undefined) push('amount', input.amount);
  if (input.spent_on !== undefined) push('spent_on', input.spent_on);
  // `null` is meaningful -- it clears the note -- so this tests for presence.
  if (input.note !== undefined) push('note', input.note);

  if (sets.length === 0) throw badRequest('Нечего обновлять');

  return withTransaction(async (tx) => {
    if (input.staff_id !== undefined) {
      const staff = await tx.query(`SELECT 1 FROM staff WHERE id = $1 AND deleted_at IS NULL`, [
        input.staff_id,
      ]);
      if (staff.rowCount === 0) throw unknownReference('Сотрудник не найден', 'staff_id');
    }

    const before = await readExpenseIn(tx, id, true);
    if (before === null) throw notFound('Расход не найден');

    try {
      await tx.query(`UPDATE expenses SET ${sets.join(', ')} WHERE id = $1`, values);
    } catch (err) {
      translateStaffReference(err);
    }

    const updated = await readExpenseIn(tx, id);
    if (updated === null) throw notFound('Расход не найден');

    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'expense',
      entityId: id,
      summary: expenseSummary(updated, ' изменён'),
      before,
      after: updated,
    });
    return updated;
  });
}

/**
 * A real delete.
 *
 * Nothing references an expense row and the totals are sums over them, so
 * removing one is exactly "this expense never happened" -- which is what
 * somebody correcting a mis-keyed entry means. The same treatment
 * customer_payments and supplier_payments get, and for the same reason: unlike
 * stock, there is no downstream document that would be left explaining a
 * movement that no longer has a cause. The audit log is where it is still
 * remembered.
 */
export async function remove(id: string, userId: string): Promise<void> {
  await withTransaction(async (tx) => {
    const before = await readExpenseIn(tx, id, true);
    if (before === null) throw notFound('Расход не найден');

    await tx.query(`DELETE FROM expenses WHERE id = $1`, [id]);

    await recordAudit(tx, {
      userId,
      action: 'delete',
      entity: 'expense',
      entityId: id,
      summary: expenseSummary(before, ' удалён'),
      before,
    });
  });
}
