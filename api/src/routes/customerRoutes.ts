import { Router } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import {
  createCustomer,
  deleteCustomer,
  getCustomer,
  listCustomers,
  updateCustomer,
} from '../controllers/customerController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { requireRole, requireRoot } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  createCustomerSchema,
  customerIdParams,
  listCustomersQuery,
  updateCustomerSchema,
  type ListCustomersQuery,
} from '../schemas/customers.ts';

const router = Router();

/**
 * Same split as the other reference data: both roles read, root_admin writes.
 *
 * Customers are the closest call of the four -- an accountant taking an order
 * from a new buyer has a real reason to want to create one, and credit_limit
 * and payment_terms_days are commercial terms rather than catalogue facts,
 * which is an argument for keeping them administrative. It stays restrictive
 * for now; loosening it is one word per route.
 *
 * Editing and deleting need the root permission on top of the role: a customer's
 * orders, payments and outstanding balance all hang off the row, so changing or
 * retiring one changes what the books say. See
 * migrations/0016_root_permission.sql.
 */
const rootAdminOnly = requireRole('root_admin');
const rootOnly = requireRoot;

router.get(
  '/',
  validate<ParamsDictionary, unknown, unknown, ListCustomersQuery>({
    query: listCustomersQuery,
  }),
  wrap(listCustomers),
);

router.get('/:id', validate({ params: customerIdParams }), wrap(getCustomer));

router.post('/', rootAdminOnly, validate({ body: createCustomerSchema }), wrap(createCustomer));

router.patch(
  '/:id',
  rootOnly,
  validate({ params: customerIdParams, body: updateCustomerSchema }),
  wrap(updateCustomer),
);

router.delete('/:id', rootOnly, validate({ params: customerIdParams }), wrap(deleteCustomer));

export default router;
