import { z } from 'zod';

import { SUPPLIER_SORT_KEYS } from '../domain/supplier.ts';
import {
  booleanQuery,
  idParams,
  listQueryBase,
  optionalBooleanQuery,
  sortField,
} from './common.ts';
import {
  addressField,
  emailField,
  partyCodeField,
  partyNameField,
  phoneField,
  taxIdField,
} from './party.ts';

export const supplierIdParams = idParams('Supplier id');

export const createSupplierSchema = z.object({
  code: partyCodeField,
  name: partyNameField,
  tax_id: taxIdField.optional(),
  phone: phoneField.optional(),
  email: emailField.optional(),
  address: addressField.optional(),
  is_active: z.boolean().default(true),
});

/**
 * Every field optional: an absent key means "leave it alone", an explicit
 * `null` on a nullable column means "clear it". The refine rejects `{}`, which
 * is almost always a misspelled field name -- unknown keys are stripped by zod
 * before this runs, so without it `{ nmae: 'x' }` would return 200 having
 * changed nothing.
 *
 * `deleted_at` is deliberately not patchable. Retiring a supplier goes through
 * DELETE and restoring one is not an operation this API offers; letting a PATCH
 * write that column would make the delete endpoint's guarantees meaningless.
 */
export const updateSupplierSchema = z
  .object({
    code: partyCodeField.optional(),
    name: partyNameField.optional(),
    tax_id: taxIdField.optional(),
    phone: phoneField.optional(),
    email: emailField.optional(),
    address: addressField.optional(),
    is_active: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Provide at least one field to update',
  });

/**
 * `search` matches code, name and tax_id -- the three things somebody has in
 * front of them when looking a supplier up from a delivery note.
 */
export const listSuppliersQuery = z.object({
  ...listQueryBase,
  sort: sortField(SUPPLIER_SORT_KEYS, 'code'),
  is_active: optionalBooleanQuery('is_active'),
  includeDeleted: booleanQuery('includeDeleted'),
});

export type CreateSupplierInput = z.infer<typeof createSupplierSchema>;
export type UpdateSupplierInput = z.infer<typeof updateSupplierSchema>;
export type ListSuppliersQuery = z.infer<typeof listSuppliersQuery>;
