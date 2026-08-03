/**
 * The warehouse as the rest of the application sees it.
 *
 * `id` is a string because the column is bigint and node-postgres returns
 * bigint as text rather than risk silent precision loss -- see src/db/pool.ts.
 * Ids travel through this application and out to JSON as strings, everywhere.
 */
export interface Warehouse {
  id: string;
  code: string;
  name: string;
  address: string | null;
  is_active: boolean;
  created_at: Date;
  updated_at: Date;
}

/**
 * The exact column list for every query whose result can reach a response.
 *
 * Spelled out rather than `SELECT *` for the same reason PUBLIC_USER_COLUMNS is
 * (see src/domain/user.ts): adding a column to the table should not silently
 * add it to the API. Here the stakes are lower than a password hash, but the
 * discipline is uniform so that nobody has to work out which tables are the
 * careful ones.
 *
 * Qualified with the `w` alias that warehouseService uses throughout.
 */
export const WAREHOUSE_COLUMNS = `
  w.id,
  w.code,
  w.name,
  w.address,
  w.is_active,
  w.created_at,
  w.updated_at
` as const;

/**
 * Columns a client may sort by, mapped to the SQL that implements each.
 *
 * The map is the whitelist. `sort` never reaches a query as itself -- it is a
 * key into this object, so an unmapped value cannot become SQL even if the
 * schema layer were bypassed. Sorting on `code` and `name` is
 * case-insensitive, because a list where 'Zavod' sorts before 'anbor' looks
 * broken to everyone who is not a database.
 */
export const WAREHOUSE_SORT = {
  code: 'lower(w.code)',
  name: 'lower(w.name)',
  is_active: 'w.is_active',
  created_at: 'w.created_at',
  updated_at: 'w.updated_at',
} as const satisfies Record<string, string>;

export type WarehouseSortKey = keyof typeof WAREHOUSE_SORT;

/** The literal tuple zod needs to build the `sort` enum. */
export const WAREHOUSE_SORT_KEYS = [
  'code',
  'name',
  'is_active',
  'created_at',
  'updated_at',
] as const satisfies readonly WarehouseSortKey[];
