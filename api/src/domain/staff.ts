/**
 * A member of staff, and what they have spent.
 *
 * Deliberately not a `users` row -- see the head of
 * migrations/0019_staff_and_expenses.sql for why the two are separate tables.
 *
 * `id` is a string because the column is bigint and node-postgres returns
 * bigint as text rather than risk silent precision loss (src/db/pool.ts).
 */
export interface Staff {
  id: string;
  full_name: string;
  position: string | null;
  phone: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

/**
 * A staff row with the half of "what a staff member is" that lives in another
 * table: the expenses attributed to them.
 *
 * Computed in SQL alongside the row rather than left to the client, on the same
 * reasoning as the supplier balances: the list screen wants two numbers per
 * person and shipping every expense so the browser can add them up would be a
 * lot of payload for a subtotal -- and two implementations of one sum is one
 * too many.
 *
 * Both figures come back as numbers. Amounts are `numeric(18,2)` and arrive as
 * strings to preserve precision; they are converted at the edge of this module
 * because these are UZS totals well inside the range a double represents
 * exactly, and the client already does arithmetic with them.
 */
export interface StaffWithExpenses extends Staff {
  /** Total of every expense recorded against them. */
  expenses_total: number;
  /** How many expenses that total is made of. */
  expenses_count: number;
}

/**
 * The exact column list for every query whose result can reach a response.
 *
 * Spelled out rather than `SELECT *` for the reason PUBLIC_USER_COLUMNS gives
 * (src/domain/user.ts): adding a column to the table should not silently add it
 * to the API. Qualified with the `s` alias staffService uses throughout.
 *
 * `deleted_at` is deliberately absent. A retired staff member is filtered out
 * before the client sees them, so the timestamp is bookkeeping the API has no
 * reason to publish.
 */
export const STAFF_COLUMNS = `
  s.id,
  s.full_name,
  s.position,
  s.phone,
  s.is_active,
  s.created_at,
  s.updated_at
` as const;

/**
 * The expense rollup, as a correlated subquery rather than a GROUP BY join.
 *
 * A LEFT JOIN onto an aggregate would work equally well here, but this list is
 * paginated: the subquery runs for the rows on the page and no others, while
 * the join aggregates the whole expenses table before the LIMIT is applied.
 * With `expenses_staff_time_idx` both figures are an index-only lookup.
 */
export const STAFF_EXPENSE_ROLLUP = `
  COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE e.staff_id = s.id), 0) AS expenses_total,
  (SELECT count(*) FROM expenses e WHERE e.staff_id = s.id)                   AS expenses_count
` as const;

/**
 * Columns a client may sort by, mapped to the SQL implementing each.
 *
 * The map is the whitelist: `sort` never reaches a query as itself, it is a key
 * into this object, so an unmapped value cannot become SQL even if the schema
 * layer were bypassed. Name sorting is case-insensitive, because a list where
 * 'Zulfiya' precedes 'akmal' looks broken to everyone who is not a database.
 *
 * `expenses_total` is sortable because "who spends the most" is the first
 * question anyone asks of this list.
 */
export const STAFF_SORT = {
  full_name: 'lower(s.full_name)',
  position: 'lower(coalesce(s.position, \'\'))',
  is_active: 's.is_active',
  expenses_total: `(SELECT COALESCE(SUM(e.amount), 0) FROM expenses e WHERE e.staff_id = s.id)`,
  created_at: 's.created_at',
  updated_at: 's.updated_at',
} as const satisfies Record<string, string>;

export type StaffSortKey = keyof typeof STAFF_SORT;

/** The literal tuple zod needs to build the `sort` enum. */
export const STAFF_SORT_KEYS = [
  'full_name',
  'position',
  'is_active',
  'expenses_total',
  'created_at',
  'updated_at',
] as const satisfies readonly StaffSortKey[];

/**
 * `numeric` arrives from node-postgres as an exact decimal string. These are
 * whole-сум totals, so a number is safe and is what the client expects.
 */
export function toStaffWithExpenses(row: {
  expenses_total: string | number;
  expenses_count: string | number;
} & Staff): StaffWithExpenses {
  return {
    ...row,
    expenses_total: Number(row.expenses_total),
    expenses_count: Number(row.expenses_count),
  };
}
