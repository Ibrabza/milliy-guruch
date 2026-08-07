import { Router } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import {
  createWarehouse,
  deleteWarehouse,
  getWarehouse,
  listWarehouses,
  updateWarehouse,
} from '../controllers/warehouseController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { requireRole, requireRoot } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  createWarehouseSchema,
  listWarehousesQuery,
  updateWarehouseSchema,
  warehouseIdParams,
  type ListWarehousesQuery,
} from '../schemas/warehouses.ts';

const router = Router();

/**
 * ---------------------------------------------------------------------------
 * Who may do what
 * ---------------------------------------------------------------------------
 *
 * Authentication is already guaranteed by the gate in src/app.ts -- this router
 * is never reached without a resolved req.user. What is decided here is
 * *authorisation*.
 *
 * Reads: both roles. An accountant cannot post a receipt or a shipment without
 * being able to look warehouses up, so gating reads would break the day job.
 *
 * Writes: root_admin only. Warehouses are reference data -- every stock
 * movement, receipt, order and transfer hangs off one, and codes appear on
 * printed documents. Creating or renaming one is an administrative act with
 * consequences across the whole ledger, not part of processing a day's
 * paperwork. Deletion doubly so.
 *
 * This is the more restrictive of the two defensible choices; loosening it is
 * one word per route if the business wants accountants maintaining the
 * catalogue. Applied per-route rather than as `router.use(requireRole(...))`
 * so that the read/write split is visible on the line it applies to, and so a
 * future exception is added as an exception rather than as a bypass.
 *
 * Editing and deleting are a step above creating and need the root permission
 * on top of the role -- a warehouse that already has stock movements against it
 * is history, and renaming or retiring one changes what every past document
 * appears to say. See migrations/0016_root_permission.sql.
 */
const rootAdminOnly = requireRole('root_admin');
const rootOnly = requireRoot;

/**
 * The explicit generics are not decoration. Express requires every handler on a
 * route to agree on <P, ResBody, ReqBody, ReqQuery>, and `validate` is
 * deliberately pass-through (see its own note), so on a route with no other
 * typed handler to infer from it defaults `ReqQuery` to Express's raw ParsedQs
 * and no longer matches the controller, which expects the *parsed* query. Naming
 * the type here is what keeps `req.query.pageSize` a number rather than a
 * string on both sides of the middleware.
 */
router.get(
  '/',
  validate<ParamsDictionary, unknown, unknown, ListWarehousesQuery>({
    query: listWarehousesQuery,
  }),
  wrap(listWarehouses),
);

router.get('/:id', validate({ params: warehouseIdParams }), wrap(getWarehouse));

router.post('/', rootAdminOnly, validate({ body: createWarehouseSchema }), wrap(createWarehouse));

router.patch(
  '/:id',
  rootOnly,
  validate({ params: warehouseIdParams, body: updateWarehouseSchema }),
  wrap(updateWarehouse),
);

router.delete(
  '/:id',
  rootOnly,
  validate({ params: warehouseIdParams }),
  wrap(deleteWarehouse),
);

export default router;
