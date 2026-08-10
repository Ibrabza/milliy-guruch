/**
 * A company expense: money spent, and the person who spent it.
 *
 * The staff member is carried on the row as `staff_id` *and* denormalised as
 * `staff_name`. The name is not stored -- it is joined on every read -- but it
 * is returned, because an expense list that shows only an id is unreadable and
 * the alternative is every client holding the whole staff list to resolve them.
 */
export interface Expense {
  id: string;
  staff_id: string;
  staff_name: string;
  title: string;
  amount: number;
  /** ISO calendar date, `YYYY-MM-DD`. No time, no zone. */
  spent_on: string;
  note: string | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * What a filtered list of expenses adds up to.
 *
 * Reported alongside the page rather than derived by the client, because the
 * client only ever holds one page: summing the rows in front of it would answer
 * "total on this page", which is never the question anybody meant to ask.
 */
export interface ExpenseSummary {
  /** Total of every expense matching the filters -- not just this page. */
  total: number;
  /** How many expenses that is, which equals `meta.total`. */
  count: number;
}

/**
 * The exact column list for every query whose result can reach a response.
 * Qualified with the aliases expenseService uses: `e` for the expense, `s` for
 * the joined staff row.
 */
export const EXPENSE_COLUMNS = `
  e.id,
  e.staff_id,
  s.full_name AS staff_name,
  e.title,
  e.amount,
  e.spent_on,
  e.note,
  e.created_at,
  e.updated_at
` as const;

/** The join every expense read needs, since staff_name comes from it. */
export const EXPENSE_FROM = 'expenses e JOIN staff s ON s.id = e.staff_id' as const;

/**
 * Columns a client may sort by. The map is the whitelist -- see the equivalent
 * note in src/domain/warehouse.ts.
 *
 * `spent_on` rather than `created_at` is the default everywhere: a receipt
 * entered late belongs in the list where it was spent, not where it was typed.
 */
export const EXPENSE_SORT = {
  spent_on: 'e.spent_on',
  amount: 'e.amount',
  title: 'lower(e.title)',
  staff_name: 'lower(s.full_name)',
  created_at: 'e.created_at',
} as const satisfies Record<string, string>;

export type ExpenseSortKey = keyof typeof EXPENSE_SORT;

export const EXPENSE_SORT_KEYS = [
  'spent_on',
  'amount',
  'title',
  'staff_name',
  'created_at',
] as const satisfies readonly ExpenseSortKey[];

/**
 * A `date` column as `2026-08-10`.
 *
 * Built from the local calendar fields rather than `toISOString`, which would
 * convert first: node-postgres hands back a `date` as local midnight, and in any
 * timezone ahead of UTC that instant is still the previous day in UTC. The naive
 * version reports every date one day early east of Greenwich -- the same bug
 * src/domain/wholesale.ts documents, and the same fix.
 */
export function toIsoDate(value: Date | string): string {
  if (!(value instanceof Date)) return String(value).slice(0, 10);

  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${value.getFullYear()}-${month}-${day}`;
}

/** Row -> wire shape: numeric as a number, date as a calendar string. */
export function toExpense(row: Omit<Expense, 'amount' | 'spent_on'> & {
  amount: string | number;
  spent_on: Date | string;
}): Expense {
  return {
    ...row,
    amount: Number(row.amount),
    spent_on: toIsoDate(row.spent_on),
  };
}
