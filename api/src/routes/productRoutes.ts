import { Router } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import {
  createProduct,
  deleteProduct,
  getProduct,
  listProducts,
  updateProduct,
} from '../controllers/productController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { requireRole, requireRoot } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  createProductSchema,
  getProductQuery,
  listProductsQuery,
  productIdParams,
  updateProductSchema,
  type GetProductQuery,
  type ListProductsQuery,
} from '../schemas/products.ts';

const router = Router();

/**
 * Reads: both roles. Writes: root_admin only.
 *
 * Products carry base_price and default_cost, which price every order line
 * written against them, and a SKU is permanent -- migration 0003 keeps the
 * unique constraint across soft-deleted rows precisely so one can never be
 * recycled. Minting and retiring them is administrative.
 *
 * Editing and deleting need the root permission on top of the role: a SKU
 * appears on documents that have already been printed, and a product with stock
 * movements against it is part of the ledger's history. See
 * migrations/0016_root_permission.sql.
 */
const rootAdminOnly = requireRole('root_admin');
const rootOnly = requireRoot;

/**
 * Explicit generics: see the note in warehouseRoutes.ts. Both GET routes carry
 * a parsed query (`include`), so both need them.
 */
router.get(
  '/',
  validate<ParamsDictionary, unknown, unknown, ListProductsQuery>({
    query: listProductsQuery,
  }),
  wrap(listProducts),
);

router.get(
  '/:id',
  validate<ParamsDictionary, unknown, unknown, GetProductQuery>({
    params: productIdParams,
    query: getProductQuery,
  }),
  wrap(getProduct),
);

router.post('/', rootAdminOnly, validate({ body: createProductSchema }), wrap(createProduct));

router.patch(
  '/:id',
  rootOnly,
  validate({ params: productIdParams, body: updateProductSchema }),
  wrap(updateProduct),
);

router.delete('/:id', rootOnly, validate({ params: productIdParams }), wrap(deleteProduct));

export default router;
