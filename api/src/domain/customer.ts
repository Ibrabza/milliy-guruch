/**
 * Customers. Ids are strings -- see the note in ./warehouse.ts.
 *
 * credit_limit is `numeric(18, 2)` and arrives from node-postgres as an exact
 * decimal *string*. It stays a string all the way out to JSON: turning a credit
 * limit into a float to render it is how 15000.00 becomes 14999.999999999998 in
 * somebody's ledger.
 */
export interface Customer {
  id: string;
  code: string;
  name: string;
  tax_id: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  credit_limit: string;
  payment_terms_days: number;
  price_list_id: string | null;
  is_active: boolean;
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** Qualified with the `c` alias used throughout customerService. */
export const CUSTOMER_COLUMNS = `
  c.id,
  c.code,
  c.name,
  c.tax_id,
  c.phone,
  c.email,
  c.address,
  c.credit_limit,
  c.payment_terms_days,
  c.price_list_id,
  c.is_active,
  c.deleted_at,
  c.created_at,
  c.updated_at
` as const;

export const CUSTOMER_SORT = {
  code: 'lower(c.code)',
  name: 'lower(c.name)',
  credit_limit: 'c.credit_limit',
  payment_terms_days: 'c.payment_terms_days',
  is_active: 'c.is_active',
  created_at: 'c.created_at',
  updated_at: 'c.updated_at',
} as const satisfies Record<string, string>;

export type CustomerSortKey = keyof typeof CUSTOMER_SORT;

export const CUSTOMER_SORT_KEYS = [
  'code',
  'name',
  'credit_limit',
  'payment_terms_days',
  'is_active',
  'created_at',
  'updated_at',
] as const satisfies readonly CustomerSortKey[];
