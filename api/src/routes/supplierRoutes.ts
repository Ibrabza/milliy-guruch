import { Router } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import {
  createSupplier,
  deleteSupplier,
  getSupplier,
  listSuppliers,
  updateSupplier,
} from '../controllers/supplierController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { requireRole, requireRoot } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  createSupplierSchema,
  listSuppliersQuery,
  supplierIdParams,
  updateSupplierSchema,
  type ListSuppliersQuery,
} from '../schemas/suppliers.ts';

const router = Router();

/**
 * Reads: both roles -- an accountant cannot post a goods receipt without
 * looking the supplier up. Writes: root_admin only, on the same reasoning as
 * warehouses (see warehouseRoutes.ts): reference data is named by documents
 * across the whole ledger, so creating and retiring it is an administrative
 * act rather than part of a day's paperwork.
 *
 * Editing and deleting need the root permission on top of the role -- a supplier
 * is named by every receipt ever posted against them. See
 * migrations/0016_root_permission.sql.
 */
const rootAdminOnly = requireRole('root_admin');
const rootOnly = requireRoot;

/**
 * Explicit generics on the list route: `validate` is pass-through, and with no
 * other typed handler on the route to infer from it would default ReqQuery to
 * Express's raw ParsedQs and stop matching the controller. See the longer note
 * in warehouseRoutes.ts.
 */
router.get(
  '/',
  validate<ParamsDictionary, unknown, unknown, ListSuppliersQuery>({
    query: listSuppliersQuery,
  }),
  wrap(listSuppliers),
);

router.get('/:id', validate({ params: supplierIdParams }), wrap(getSupplier));

router.post('/', rootAdminOnly, validate({ body: createSupplierSchema }), wrap(createSupplier));

router.patch(
  '/:id',
  rootOnly,
  validate({ params: supplierIdParams, body: updateSupplierSchema }),
  wrap(updateSupplier),
);

router.delete('/:id', rootOnly, validate({ params: supplierIdParams }), wrap(deleteSupplier));

export default router;
