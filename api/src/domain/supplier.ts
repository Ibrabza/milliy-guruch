/**
 * Suppliers. Ids are strings -- see the note in ./warehouse.ts.
 *
 * `deleted_at` arrived in migration 0014; 0003 created this table without it,
 * which made "retire a supplier" impossible to express except by overloading
 * is_active. The two now mean different things: is_active is "not currently
 * buying from them", deleted_at is "this record should no longer appear".
 */
export interface Supplier {
  id: string;
  code: string;
  name: string;
  tax_id: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  is_active: boolean;
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** Qualified with the `s` alias used throughout supplierService. */
export const SUPPLIER_COLUMNS = `
  s.id,
  s.code,
  s.name,
  s.tax_id,
  s.phone,
  s.email,
  s.address,
  s.is_active,
  s.deleted_at,
  s.created_at,
  s.updated_at
` as const;

/**
 * Sortable columns mapped to the SQL that implements each. The map is the
 * whitelist -- `sort` is a key into it, never a fragment of SQL itself.
 */
export const SUPPLIER_SORT = {
  code: 'lower(s.code)',
  name: 'lower(s.name)',
  is_active: 's.is_active',
  created_at: 's.created_at',
  updated_at: 's.updated_at',
} as const satisfies Record<string, string>;

export type SupplierSortKey = keyof typeof SUPPLIER_SORT;

export const SUPPLIER_SORT_KEYS = [
  'code',
  'name',
  'is_active',
  'created_at',
  'updated_at',
] as const satisfies readonly SupplierSortKey[];
