import { Router } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import {
  createStaff,
  deleteStaff,
  getStaff,
  listStaff,
  updateStaff,
} from '../controllers/staffController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { requireRole, requireRoot } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  createStaffSchema,
  listStaffQuery,
  staffIdParams,
  updateStaffSchema,
  type ListStaffQuery,
} from '../schemas/staff.ts';

const router = Router();

/**
 * ---------------------------------------------------------------------------
 * Who may do what
 * ---------------------------------------------------------------------------
 *
 * Reads: both roles. An accountant recording an expense has to be able to pick
 * who spent it, and who works here is not privileged information inside the
 * business.
 *
 * Create: root_admin. Staff is reference data -- every expense hangs off one of
 * these rows and a person's name appears on reports -- so adding one is an
 * administrative act rather than part of a day's paperwork. The same split
 * warehouses, products, suppliers and customers use.
 *
 * Edit and delete: the root permission on top of the role, like every other
 * change to a record that already exists. Renaming somebody re-labels every
 * expense ever attributed to them, and retiring them removes them from the list
 * an accountant picks from.
 */
const rootAdminOnly = requireRole('root_admin');
const rootOnly = requireRoot;

/**
 * The explicit generics are not decoration -- see the longer note in
 * warehouseRoutes.ts. `validate` is pass-through, so on a route with no other
 * typed handler to infer from, ReqQuery would default to Express's raw ParsedQs
 * and stop matching a controller that expects the *parsed* query.
 */
router.get(
  '/',
  validate<ParamsDictionary, unknown, unknown, ListStaffQuery>({ query: listStaffQuery }),
  wrap(listStaff),
);

router.get('/:id', validate({ params: staffIdParams }), wrap(getStaff));

router.post('/', rootAdminOnly, validate({ body: createStaffSchema }), wrap(createStaff));

router.patch(
  '/:id',
  rootOnly,
  validate({ params: staffIdParams, body: updateStaffSchema }),
  wrap(updateStaff),
);

router.delete('/:id', rootOnly, validate({ params: staffIdParams }), wrap(deleteStaff));

export default router;
