import { Router } from 'express';

import {
  createClient,
  createIncome,
  createItem,
  createItemType,
  createPayment,
  createSale,
  getSnapshot,
  updateItemMinQty,
} from '../controllers/wholesaleController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { validate } from '../middleware/validate.ts';
import {
  createClientSchema,
  createIncomeSchema,
  createItemSchema,
  createItemTypeSchema,
  createPaymentSchema,
  createSaleSchema,
  itemIdParams,
  updateItemMinQtySchema,
} from '../schemas/wholesale.ts';

const router = Router();

/**
 * ---------------------------------------------------------------------------
 * Who may do what
 * ---------------------------------------------------------------------------
 *
 * Authentication is already guaranteed by the gate in src/app.ts. No role check
 * is added on top, and that is deliberate: this is the day job. An accountant
 * who could not record a delivery, ring up a sale or take a payment could not
 * do the work the role exists for.
 *
 * The administrative acts remain elsewhere and remain root_admin-only —
 * warehouses, users, and the catalogue's structural edits. What an accountant
 * can do here is add to the ledger, never rewrite it: there is no update and no
 * delete on any document below, because a posted receipt or shipment is an
 * accounting record. Correcting one is a new document, not an edit.
 */

router.get('/', wrap(getSnapshot));

router.post('/item-types', validate({ body: createItemTypeSchema }), wrap(createItemType));

router.post('/items', validate({ body: createItemSchema }), wrap(createItem));

/** The low-stock threshold is a judgement call, and the one editable field. */
router.patch(
  '/items/:id',
  validate({ params: itemIdParams, body: updateItemMinQtySchema }),
  wrap(updateItemMinQty),
);

router.post('/incomes', validate({ body: createIncomeSchema }), wrap(createIncome));

router.post('/clients', validate({ body: createClientSchema }), wrap(createClient));

router.post('/sales', validate({ body: createSaleSchema }), wrap(createSale));

router.post('/payments', validate({ body: createPaymentSchema }), wrap(createPayment));

export default router;
