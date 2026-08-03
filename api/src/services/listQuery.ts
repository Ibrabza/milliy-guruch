/**
 * The machinery behind every list endpoint: safe parameter binding, one-query
 * pagination, and the `meta` block clients page with.
 *
 * Lives in services/ rather than in a route helper because it emits SQL, and
 * SQL is exactly what the route layer is not allowed to contain.
 */

import type { QueryResultRow } from 'pg';

import { query } from '../db/pool.ts';

/**
 * The list response envelope, identical for warehouses, products, suppliers and
 * customers.
 *
 * `total` is the number of rows matching the filters, not the number on this
 * page, and `totalPages` is derived here rather than left to each client to
 * compute -- four frontends dividing and rounding it themselves is four chances
 * to disagree about what happens when total is 0.
 */
export interface ListMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface ListResult<T> {
  data: T[];
  meta: ListMeta;
}

/**
 * Accumulates bind values and hands back the `$n` placeholder for each.
 *
 * The point is that there is no way to get a *value* into a query except by
 * calling `bind`, which returns a placeholder and never the value itself. A
 * service can still concatenate SQL structure (column names, operators), but it
 * cannot concatenate user input, because the only thing it ever holds for a
 * user-supplied value is the string `$3`.
 *
 * Bind each value once and reuse the returned placeholder; calling `bind` twice
 * with the same value works but wastes a parameter slot.
 */
export class Bindings {
  readonly values: unknown[] = [];

  bind(value: unknown): string {
    this.values.push(value);
    return `$${this.values.length}`;
  }
}

/** `WHERE a AND b`, or the empty string when there is nothing to filter on. */
function whereClause(conditions: readonly string[]): string {
  return conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`;
}

export interface PaginateOptions {
  /** Column list for the SELECT, already qualified with the table alias. */
  select: string;
  /** Table plus any JOINs, e.g. `warehouses w`. */
  from: string;
  /** Fragments combined with AND. Values must have gone through `Bindings`. */
  where: readonly string[];
  /**
   * A whitelisted column expression -- never raw user input. The route layer
   * closes the set of legal sort keys with a zod enum; the service maps that
   * key to an expression.
   */
  sortExpression: string;
  order: 'asc' | 'desc';
  /**
   * A unique column used as the final tiebreaker, so that rows which tie on the
   * sort column keep a stable relative order between requests. Without it,
   * "sort by name" over 300 identically-named rows can show the same row on
   * page 1 and page 2 and never show another at all -- Postgres is under no
   * obligation to return a tied set in the same order twice.
   */
  tiebreaker: string;
  page: number;
  pageSize: number;
  bindings: Bindings;
}

/**
 * Run a filtered, sorted, paginated SELECT and report the total alongside it.
 *
 * The total comes from `count(*) OVER ()`, evaluated over the full filtered set
 * before LIMIT applies, so one round trip answers both questions. The cost is
 * the same scan a separate `SELECT count(*)` would have done, minus the second
 * round trip and minus any chance of the two statements seeing different
 * snapshots and reporting a total that contradicts the rows beside it.
 *
 * Its one blind spot is a page past the end of the result set: no rows come
 * back, so no window value does either. That case falls back to an explicit
 * count, which is correct and costs a second query only when someone has
 * already paged off the end.
 */
export async function paginate<T extends QueryResultRow>(
  options: PaginateOptions,
): Promise<ListResult<T>> {
  const { bindings, page, pageSize } = options;
  const where = whereClause(options.where);
  const direction = options.order === 'desc' ? 'DESC' : 'ASC';

  // Snapshot before LIMIT/OFFSET are bound: the fallback count below reuses the
  // filter placeholders but refers to neither of those two, and Postgres rejects
  // a bind carrying more parameters than the statement mentions.
  const filterValues = [...bindings.values];

  const limit = bindings.bind(pageSize);
  const offset = bindings.bind((page - 1) * pageSize);

  const { rows } = await query<T & { total_count: string }>(
    `SELECT ${options.select},
            count(*) OVER () AS total_count
       FROM ${options.from}
       ${where}
      ORDER BY ${options.sortExpression} ${direction}, ${options.tiebreaker} ASC
      LIMIT ${limit} OFFSET ${offset}`,
    bindings.values,
  );

  const total =
    rows.length > 0
      ? Number(rows[0]?.total_count ?? '0')
      : await countMatching(options.from, where, filterValues);

  // total_count is an implementation detail of the pagination, not a field of
  // the entity, so it is stripped before the row is handed back.
  const data = rows.map(({ total_count: _total, ...rest }) => rest as unknown as T);

  return {
    data,
    meta: {
      page,
      pageSize,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / pageSize),
    },
  };
}

/**
 * Only reached for a page beyond the last one, where the window function has no
 * row to report a total on. Takes the filter placeholders only -- see the
 * snapshot in `paginate`.
 */
async function countMatching(
  from: string,
  where: string,
  filterValues: readonly unknown[],
): Promise<number> {
  const { rows } = await query<{ total: string }>(
    `SELECT count(*)::text AS total FROM ${from} ${where}`,
    [...filterValues],
  );
  return Number(rows[0]?.total ?? '0');
}
