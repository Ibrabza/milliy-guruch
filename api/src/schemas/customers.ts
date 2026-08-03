import { z } from 'zod';

import { CUSTOMER_SORT_KEYS } from '../domain/customer.ts';
import {
  booleanQuery,
  decimalField,
  idField,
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

export const customerIdParams = idParams('Customer id');

/**
 * Money, carried as a string end to end -- see decimalField. The column is
 * numeric(18, 2) with CHECK (credit_limit >= 0); the schema rejects negatives
 * here so the failure is a field-level 400 rather than a constraint name.
 */
const creditLimitField = decimalField('Credit limit');

/**
 * Net payment terms in days. The column is CHECK (payment_terms_days >= 0), and
 * an upper bound is imposed here because a five-digit value is a typo rather
 * than a trade agreement.
 */
const paymentTermsField = z
  .number()
  .int({ message: 'Payment terms must be a whole number of days' })
  .min(0, { message: 'Payment terms cannot be negative' })
  .max(365, { message: 'Payment terms must be 365 days or fewer' });

export const createCustomerSchema = z.object({
  code: partyCodeField,
  name: partyNameField,
  tax_id: taxIdField.optional(),
  phone: phoneField.optional(),
  email: emailField.optional(),
  address: addressField.optional(),
  credit_limit: creditLimitField.default('0'),
  payment_terms_days: paymentTermsField.default(0),
  price_list_id: idField('Price list id').nullable().optional(),
  is_active: z.boolean().default(true),
});

/** See the note on updateSupplierSchema; `deleted_at` is not patchable here either. */
export const updateCustomerSchema = z
  .object({
    code: partyCodeField.optional(),
    name: partyNameField.optional(),
    tax_id: taxIdField.optional(),
    phone: phoneField.optional(),
    email: emailField.optional(),
    address: addressField.optional(),
    credit_limit: creditLimitField.optional(),
    payment_terms_days: paymentTermsField.optional(),
    price_list_id: idField('Price list id').nullable().optional(),
    is_active: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Provide at least one field to update',
  });

/** `search` matches code, name and tax_id. */
export const listCustomersQuery = z.object({
  ...listQueryBase,
  sort: sortField(CUSTOMER_SORT_KEYS, 'code'),
  is_active: optionalBooleanQuery('is_active'),
  includeDeleted: booleanQuery('includeDeleted'),
});

export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
export type ListCustomersQuery = z.infer<typeof listCustomersQuery>;
