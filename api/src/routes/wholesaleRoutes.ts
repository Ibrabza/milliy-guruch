import express, { Router } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import {
  createClient,
  createIncome,
  createItem,
  createItemType,
  createPayment,
  createSale,
  createSupplier,
  createSupplierPayment,
  deleteClient,
  deleteIncome,
  deleteItem,
  deleteItemType,
  deletePayment,
  deleteSale,
  deleteSupplier,
  deleteSupplierPayment,
  getClientBalances,
  getClientReport,
  getClientReportXlsx,
  getSnapshot,
  getSupplier,
  importClientPayments,
  importClients,
  importSales,
  importSupplierBalances,
  importSupplierPayments,
  importSupplies,
  listSuppliers,
  updateClient,
  updateIncome,
  updateItem,
  updateItemMinQty,
  updateItemType,
  updatePayment,
  updateSale,
  updateSupplier,
  updateSupplierPayment,
} from '../controllers/wholesaleController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { requireRoot } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import { clientImportQuery, type ClientImportQuery } from '../schemas/clientImport.ts';
import { salesReportQuery, type SalesReportQuery } from '../schemas/salesReport.ts';
import {
  clientIdParams,
  createClientSchema,
  createIncomeSchema,
  createItemSchema,
  createItemTypeSchema,
  createPaymentSchema,
  createSaleSchema,
  createSupplierPaymentSchema,
  createSupplierSchema,
  incomeIdParams,
  itemIdParams,
  itemTypeIdParams,
  paymentIdParams,
  saleIdParams,
  supplierIdParams,
  supplierPaymentIdParams,
  updateClientSchema,
  updateIncomeSchema,
  updateItemMinQtySchema,
  updateItemSchema,
  updateItemTypeSchema,
  updatePaymentSchema,
  updateSaleSchema,
  updateSupplierPaymentSchema,
  updateSupplierSchema,
} from '../schemas/wholesale.ts';

interface IdParams extends ParamsDictionary {
  id: string;
}

const router = Router();

/**
 * ---------------------------------------------------------------------------
 * Who may do what
 * ---------------------------------------------------------------------------
 *
 * Authentication is already guaranteed by the gate in src/app.ts. What is added
 * here is one line: *adding* to the ledger is the day job and open to everyone
 * who can log in; *changing or removing* something already recorded needs the
 * root permission.
 *
 * The first half is why no role check sits on the POSTs below. An accountant
 * who could not record a delivery, ring up a sale or take a payment could not
 * do the work the role exists for.
 *
 * The second half is `requireRoot`, and it is a narrower thing than
 * `requireRole('root_admin')` used elsewhere -- see
 * migrations/0016_root_permission.sql. Correcting a posted document is not a
 * smaller version of writing one: it moves stock in the opposite direction,
 * re-prices items, and changes what a client owes for a purchase they have
 * already taken away.
 *
 * What it does *not* do is rewrite history. Every edit and delete below leaves
 * the original document and its ledger rows exactly where they were and posts a
 * compensating inventory_adjustment; the record simply stops being listed. The
 * mechanics are documented at the head of the edits section in
 * src/services/wholesaleService.ts.
 */
const rootOnly = requireRoot;

router.get('/', wrap(getSnapshot));

/* ── item types ───────────────────────────────────────────────────────── */

router.post('/item-types', validate({ body: createItemTypeSchema }), wrap(createItemType));

router.patch(
  '/item-types/:id',
  rootOnly,
  validate({ params: itemTypeIdParams, body: updateItemTypeSchema }),
  wrap(updateItemType),
);

router.delete(
  '/item-types/:id',
  rootOnly,
  validate({ params: itemTypeIdParams }),
  wrap(deleteItemType),
);

/* ── items ────────────────────────────────────────────────────────────── */

router.post('/items', validate({ body: createItemSchema }), wrap(createItem));

/**
 * The full edit: name, type, threshold and price. Root only.
 *
 * The unit is deliberately absent -- see the note on updateItemSchema.
 */
router.patch(
  '/items/:id',
  rootOnly,
  validate({ params: itemIdParams, body: updateItemSchema }),
  wrap(updateItem),
);

/**
 * The low-stock threshold on its own, open to anyone who can log in.
 *
 * The one carve-out from "editing needs the root permission", and it is a
 * carve-out on purpose. `reorder_point` is not a record of anything that
 * happened: it is a note to self about when to reorder, it appears on no
 * document, and it changes as the season and the shelf do. Making an accountant
 * find an administrator to say "warn me at 20 kg instead of 10" would be
 * bureaucracy with no accounting behind it.
 *
 * Note the shape of the exception. It is a *separate route with its own schema*,
 * not a conditional inside the route above -- "allow this if the body happens to
 * contain only minQty" is the kind of guard that quietly widens the day somebody
 * adds a field to updateItemSchema. Here, the set of things an accountant may
 * write is the set of keys in updateItemMinQtySchema, and nothing else can
 * reach this handler. Widening it means editing that schema, in a diff that
 * says so.
 */
router.patch(
  '/items/:id/min-qty',
  validate({ params: itemIdParams, body: updateItemMinQtySchema }),
  wrap(updateItemMinQty),
);

router.delete('/items/:id', rootOnly, validate({ params: itemIdParams }), wrap(deleteItem));

/* ── incomes ──────────────────────────────────────────────────────────── */

router.post('/incomes', validate({ body: createIncomeSchema }), wrap(createIncome));

router.patch(
  '/incomes/:id',
  rootOnly,
  validate({ params: incomeIdParams, body: updateIncomeSchema }),
  wrap(updateIncome),
);

router.delete('/incomes/:id', rootOnly, validate({ params: incomeIdParams }), wrap(deleteIncome));

/* ── clients ──────────────────────────────────────────────────────────── */

router.post('/clients', validate({ body: createClientSchema }), wrap(createClient));

/**
 * What every client owes, or has paid in advance. Open to anyone signed in --
 * knowing who owes what is the counter's day job.
 *
 * Registered before `/clients/:id/...` so the literal segment is unambiguous.
 */
router.get('/clients/balances', wrap(getClientBalances));

router.patch(
  '/clients/:id',
  rootOnly,
  validate({ params: clientIdParams, body: updateClientSchema }),
  wrap(updateClient),
);

router.delete('/clients/:id', rootOnly, validate({ params: clientIdParams }), wrap(deleteClient));

/**
 * Bulk import of a client list from a spreadsheet. Root permission only.
 *
 * The strictest gate in the file, and it earns it. This writes what clients owe
 * from a file nobody has reviewed, against records that already exist, and it
 * accumulates -- so running it twice doubles every balance in it. That is the
 * same class of act as editing a posted sale, and it gets the same permission.
 *
 * `express.raw` rather than a multipart parser: the browser posts the file as
 * the request body directly, which needs no dependency here and one line there.
 * The 10 MB ceiling is generous for a client list and far below what would let
 * somebody exhaust memory by uploading a film -- and it is enforced before the
 * body is buffered, not after.
 */
router.post(
  '/clients/import',
  rootOnly,
  express.raw({
    limit: '10mb',
    // `type: () => true` accepts whatever Content-Type the browser guessed.
    // Being strict here would reject a correct .xlsx sent as
    // application/octet-stream, which is what several browsers do, and the file
    // is validated by *parsing* it a moment later regardless.
    type: () => true,
  }),
  validate<ParamsDictionary, unknown, unknown, ClientImportQuery>({ query: clientImportQuery }),
  wrap(importClients),
);

/**
 * The client statement: what they bought between two dates, and what it came to.
 *
 * Open to anyone signed in. It is a read of the client's own purchase history,
 * the same data the sales screen already shows, assembled into the shape a
 * customer asks for -- and the person at the counter who fields "can you send
 * me August?" is exactly who should be able to answer it.
 *
 * Two routes over one query. The JSON one renders the preview; the .xlsx one is
 * the document. Sharing the service is what stops the file and the screen from
 * ever disagreeing, which is the whole reason this is generated server-side.
 */
router.get(
  '/clients/:id/report',
  validate<IdParams, unknown, unknown, SalesReportQuery>({
    params: clientIdParams,
    query: salesReportQuery,
  }),
  wrap(getClientReport),
);

router.get(
  '/clients/:id/report.xlsx',
  validate<IdParams, unknown, unknown, SalesReportQuery>({
    params: clientIdParams,
    query: salesReportQuery,
  }),
  wrap(getClientReportXlsx),
);

/* ── sales ────────────────────────────────────────────────────────────── */

router.post('/sales', validate({ body: createSaleSchema }), wrap(createSale));

/**
 * Bulk import of a sales history. Root permission only, like the client import
 * and for the same reason: it writes what clients owe, from a file nobody has
 * reviewed, and running it twice doubles the debt.
 *
 * Worth knowing before wiring a button to it: the sales this creates have no
 * shipment and move no stock. See the head of src/services/salesImportService.ts.
 */
router.post(
  '/sales/import',
  rootOnly,
  express.raw({ limit: '10mb', type: () => true }),
  validate<ParamsDictionary, unknown, unknown, ClientImportQuery>({ query: clientImportQuery }),
  wrap(importSales),
);

router.patch(
  '/sales/:id',
  rootOnly,
  validate({ params: saleIdParams, body: updateSaleSchema }),
  wrap(updateSale),
);

router.delete('/sales/:id', rootOnly, validate({ params: saleIdParams }), wrap(deleteSale));

/* ── suppliers ────────────────────────────────────────────────────────────
   The supplier page. Reads are open to everyone who can log in -- an accountant
   recording a delivery has to be able to pick who it came from, and knowing
   what the business owes is not privileged information inside the business.

   Creating a supplier and recording a payment to one are postings, so they sit
   with the other postings. Changing or removing either is an edit, so it sits
   behind the root permission with every other edit.
   ───────────────────────────────────────────────────────────────────────── */

/**
 * The three supplier imports. Root permission, like every other import: each
 * writes what the business owes from a file nobody has reviewed, and each
 * doubles its figures if run twice.
 *
 * Separate endpoints rather than one with a `type` parameter -- three different
 * file shapes, three different sets of rules, and a caller that sends the wrong
 * file to the wrong endpoint gets a clear "columns not found" rather than a
 * plausible-looking import of the wrong thing.
 */
const importUpload = express.raw({ limit: '10mb', type: () => true });
const importQuery = validate<ParamsDictionary, unknown, unknown, ClientImportQuery>({
  query: clientImportQuery,
});

router.post('/suppliers/import', rootOnly, importUpload, importQuery, wrap(importSupplierBalances));

router.post('/incomes/import', rootOnly, importUpload, importQuery, wrap(importSupplies));

router.post(
  '/supplier-payments/import',
  rootOnly,
  importUpload,
  importQuery,
  wrap(importSupplierPayments),
);

router.get('/suppliers', wrap(listSuppliers));

router.get('/suppliers/:id', validate({ params: supplierIdParams }), wrap(getSupplier));

router.post('/suppliers', validate({ body: createSupplierSchema }), wrap(createSupplier));

router.patch(
  '/suppliers/:id',
  rootOnly,
  validate({ params: supplierIdParams, body: updateSupplierSchema }),
  wrap(updateSupplier),
);

router.delete(
  '/suppliers/:id',
  rootOnly,
  validate({ params: supplierIdParams }),
  wrap(deleteSupplier),
);

router.post(
  '/supplier-payments',
  validate({ body: createSupplierPaymentSchema }),
  wrap(createSupplierPayment),
);

router.patch(
  '/supplier-payments/:id',
  rootOnly,
  validate({ params: supplierPaymentIdParams, body: updateSupplierPaymentSchema }),
  wrap(updateSupplierPayment),
);

router.delete(
  '/supplier-payments/:id',
  rootOnly,
  validate({ params: supplierPaymentIdParams }),
  wrap(deleteSupplierPayment),
);

/* ── payments ─────────────────────────────────────────────────────────── */

router.post('/payments', validate({ body: createPaymentSchema }), wrap(createPayment));

/**
 * Client payment history from a spreadsheet. Root permission, like every import.
 *
 * The counterpart of /supplier-payments/import, and the fifth of five: clients
 * and suppliers now each have balances, history and payments.
 */
router.post(
  '/payments/import',
  rootOnly,
  express.raw({ limit: '10mb', type: () => true }),
  validate<ParamsDictionary, unknown, unknown, ClientImportQuery>({ query: clientImportQuery }),
  wrap(importClientPayments),
);

router.patch(
  '/payments/:id',
  rootOnly,
  validate({ params: paymentIdParams, body: updatePaymentSchema }),
  wrap(updatePayment),
);

router.delete(
  '/payments/:id',
  rootOnly,
  validate({ params: paymentIdParams }),
  wrap(deletePayment),
);

export default router;
