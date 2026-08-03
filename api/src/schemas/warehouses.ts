import { z } from 'zod';

import { WAREHOUSE_SORT_KEYS } from '../domain/warehouse.ts';
import { idParams, listQueryBase, optionalBooleanQuery, sortField } from './common.ts';

export const warehouseIdParams = idParams('Warehouse id');

/**
 * A short, human-typed identifier: "TASH-01". Uppercased on the way in so that
 * `tash-01` and `TASH-01` collide on the unique index instead of quietly
 * becoming two warehouses that every operator will read as the same place.
 *
 * Normalising in the schema rather than the service means it happens once, at
 * the boundary, and applies to create and update alike -- the validate()
 * middleware substitutes the parsed output back onto the request, so the
 * service only ever sees the normalised form.
 */
const codeField = z
  .string()
  .trim()
  .min(1, { message: 'Code is required' })
  .max(32, { message: 'Code must be 32 characters or fewer' })
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, {
    message: 'Code may contain only letters, digits, hyphens and underscores',
  })
  .transform((value) => value.toUpperCase());

const nameField = z
  .string()
  .trim()
  .min(1, { message: 'Name is required' })
  .max(200, { message: 'Name must be 200 characters or fewer' });

/**
 * Nullable text. `null` clears the column; an empty string is treated as `null`
 * rather than stored, because a column holding '' and a column holding NULL
 * mean the same thing to a reader and having both guarantees some query
 * eventually checks for only one of them.
 */
const addressField = z
  .string()
  .trim()
  .max(500, { message: 'Address must be 500 characters or fewer' })
  .transform((value) => (value.length === 0 ? null : value))
  .nullable();

export const createWarehouseSchema = z.object({
  code: codeField,
  name: nameField,
  address: addressField.optional(),
  // Defaults to true at the column; repeated here so the created row's shape is
  // decided by the schema a reader is already looking at.
  is_active: z.boolean().default(true),
});

/**
 * Every field optional -- this is a PATCH, and an absent key means "leave it
 * alone" while an explicit `null` on a nullable column means "clear it".
 *
 * The refine rejects `{}`. An empty patch is almost always a misspelled field
 * name, and unknown keys are stripped by zod before this runs, so without the
 * check `{ nmae: "x" }` would return 200 having changed nothing at all.
 */
export const updateWarehouseSchema = z
  .object({
    code: codeField.optional(),
    name: nameField.optional(),
    address: addressField.optional(),
    is_active: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Provide at least one of: code, name, address, is_active',
  });

/**
 * `search` matches code and name. `is_active` is tri-state: absent lists both
 * active and inactive warehouses, which is what a reference-data screen wants
 * by default.
 *
 * There is no `includeDeleted` here, and that is not an omission: `warehouses`
 * has no deleted_at column. Migration 0003 says why -- a warehouse referenced
 * by stock is protected by ON DELETE RESTRICT, and a closed one is simply
 * is_active = false. See the note in warehouseService.remove.
 */
export const listWarehousesQuery = z.object({
  ...listQueryBase,
  sort: sortField(WAREHOUSE_SORT_KEYS, 'code'),
  is_active: optionalBooleanQuery('is_active'),
});

export type CreateWarehouseInput = z.infer<typeof createWarehouseSchema>;
export type UpdateWarehouseInput = z.infer<typeof updateWarehouseSchema>;
export type ListWarehousesQuery = z.infer<typeof listWarehousesQuery>;
