import { z } from 'zod';

import { PRODUCT_SORT_KEYS, UNITS_OF_MEASURE } from '../domain/product.ts';
import {
  booleanQuery,
  decimalField,
  idField,
  idParams,
  listQueryBase,
  optionalBooleanQuery,
  sortField,
} from './common.ts';

export const productIdParams = idParams('Product id');

/**
 * Stock keeping unit. Uppercased so casing cannot mint a second product for the
 * same physical item, and unique across soft-deleted rows too (migration 0003):
 * a SKU is retired, never recycled.
 */
const skuField = z
  .string()
  .trim()
  .min(1, { message: 'SKU is required' })
  .max(64, { message: 'SKU must be 64 characters or fewer' })
  .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, {
    message: 'SKU may contain only letters, digits and . _ / -',
  })
  .transform((value) => value.toUpperCase());

/**
 * Nullable, because a great many wholesale lines have no barcode at all. That
 * nullability is what makes the UNIQUE constraint workable -- Postgres permits
 * many NULLs in a unique index, so "no barcode" never collides with "no
 * barcode", while two real barcodes still do.
 *
 * Blank normalises to null rather than '' so that an empty form field does not
 * become a barcode that the *next* empty form field then conflicts with.
 */
const barcodeField = z
  .string()
  .trim()
  .max(64, { message: 'Barcode must be 64 characters or fewer' })
  .transform((value) => (value.length === 0 ? null : value))
  .nullable();

const nameField = z
  .string()
  .trim()
  .min(1, { message: 'Name is required' })
  .max(200, { message: 'Name must be 200 characters or fewer' });

const descriptionField = z
  .string()
  .trim()
  .max(2000, { message: 'Description must be 2000 characters or fewer' })
  .transform((value) => (value.length === 0 ? null : value))
  .nullable();

export const createProductSchema = z.object({
  sku: skuField,
  barcode: barcodeField.optional(),
  name: nameField,
  description: descriptionField.optional(),
  category_id: idField('Category id'),
  primary_supplier_id: idField('Primary supplier id').nullable().optional(),
  // No default: a product stocked in the wrong unit is a stock error that
  // propagates into every movement, so the caller has to say which one.
  unit_of_measure: z.enum(UNITS_OF_MEASURE, {
    message: `unit_of_measure must be one of: ${UNITS_OF_MEASURE.join(', ')}`,
  }),
  base_price: decimalField('Base price').default('0'),
  default_cost: decimalField('Default cost').default('0'),
  reorder_point: decimalField('Reorder point').default('0'),
  is_active: z.boolean().default(true),
});

/**
 * See the note on updateSupplierSchema. `deleted_at` is not patchable, and
 * neither is any stock figure -- balances are derived from the ledger and the
 * only way to change one is to post a movement.
 */
export const updateProductSchema = z
  .object({
    sku: skuField.optional(),
    barcode: barcodeField.optional(),
    name: nameField.optional(),
    description: descriptionField.optional(),
    category_id: idField('Category id').optional(),
    primary_supplier_id: idField('Primary supplier id').nullable().optional(),
    unit_of_measure: z
      .enum(UNITS_OF_MEASURE, {
        message: `unit_of_measure must be one of: ${UNITS_OF_MEASURE.join(', ')}`,
      })
      .optional(),
    base_price: decimalField('Base price').optional(),
    default_cost: decimalField('Default cost').optional(),
    reorder_point: decimalField('Reorder point').optional(),
    is_active: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, {
    message: 'Provide at least one field to update',
  });

/**
 * `include` is a comma-separated list so it can grow (`include=balances,supplier`)
 * without a second query parameter appearing for every relation. Today there is
 * exactly one legal value; unknown ones are rejected rather than ignored, so a
 * typo'd `?include=balence` fails loudly instead of silently returning products
 * with no stock attached and leaving somebody to debug the frontend.
 */
const INCLUDABLE = ['balances'] as const;

const includeQuery = z
  .string()
  .transform((value) => value.split(',').map((part) => part.trim()).filter((part) => part.length > 0))
  .pipe(
    z.array(z.enum(INCLUDABLE, { message: `include must be one of: ${INCLUDABLE.join(', ')}` })),
  )
  .transform((parts) => ({ balances: parts.includes('balances') }))
  .default({ balances: false });

/**
 * `search` matches SKU, barcode and name -- the three things a person at a
 * sales desk might have: the code from a price list, a scanned barcode, or a
 * half-remembered description.
 */
export const listProductsQuery = z.object({
  ...listQueryBase,
  sort: sortField(PRODUCT_SORT_KEYS, 'sku'),
  category_id: idField('Category id').optional(),
  supplier_id: idField('Supplier id').optional(),
  is_active: optionalBooleanQuery('is_active'),
  includeDeleted: booleanQuery('includeDeleted'),
  include: includeQuery,
});

/** `?include=balances` is honoured on the single-product route too. */
export const getProductQuery = z.object({ include: includeQuery });

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type ListProductsQuery = z.infer<typeof listProductsQuery>;
export type GetProductQuery = z.infer<typeof getProductQuery>;
