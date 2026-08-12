/**
 * HTTP for the wholesale counter: read validated input, call the service, pick
 * a status code. No SQL, no business rules.
 */

import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import { unauthorized } from '../errors.ts';
import type {
  CreateClientInput,
  CreateIncomeInput,
  CreateItemInput,
  CreateItemTypeInput,
  CreatePaymentInput,
  CreateSaleInput,
  CreateSupplierInput,
  CreateSupplierPaymentInput,
  UpdateClientInput,
  UpdateIncomeInput,
  UpdateItemInput,
  UpdateItemMinQtyInput,
  UpdateItemTypeInput,
  UpdatePaymentInput,
  UpdateSaleInput,
  UpdateSupplierInput,
  UpdateSupplierPaymentInput,
} from '../schemas/wholesale.ts';
import type { SalesReportQuery } from '../schemas/salesReport.ts';
import * as salesReportService from '../services/salesReportService.ts';
import { salesReportFilename, salesReportToXlsx } from '../services/salesReportXlsx.ts';
import * as wholesaleService from '../services/wholesaleService.ts';

interface IdParams extends ParamsDictionary {
  id: string;
}

/**
 * Every document written here records who wrote it, under a NOT NULL
 * `created_by`. The gate in app.ts guarantees a resolved user, but the type
 * cannot know that, and defaulting to some system id would silently detach
 * documents from the person responsible for them.
 */
function actorId(req: Request): string {
  if (!req.user) throw unauthorized();
  return req.user.id;
}

/**
 * GET /api/wholesale
 *
 * The entire dataset in one response. These screens compute every derived
 * figure — stock value, sale totals, a client's balance — from the whole set at
 * once, so paging any one list would only make the client reassemble it.
 */
export async function getSnapshot(_req: Request, res: Response): Promise<void> {
  res.json(await wholesaleService.snapshot());
}

/** POST /api/wholesale/item-types */
export async function createItemType(
  req: Request<ParamsDictionary, unknown, CreateItemTypeInput>,
  res: Response,
): Promise<void> {
  res.status(201).json({ itemType: await wholesaleService.createItemType(req.body) });
}

/** POST /api/wholesale/items */
export async function createItem(
  req: Request<ParamsDictionary, unknown, CreateItemInput>,
  res: Response,
): Promise<void> {
  res.status(201).json({ item: await wholesaleService.createItem(req.body) });
}

/** PATCH /api/wholesale/items/:id */
export async function updateItem(
  req: Request<IdParams, unknown, UpdateItemInput>,
  res: Response,
): Promise<void> {
  res.json({ item: await wholesaleService.updateItem(req.params.id, req.body) });
}

/**
 * PATCH /api/wholesale/items/:id/min-qty
 *
 * The threshold alone, on its own route because it is the one field an
 * accountant may change. Same service call as the full edit -- the difference
 * is entirely in what the route lets through, which is where it belongs.
 */
export async function updateItemMinQty(
  req: Request<IdParams, unknown, UpdateItemMinQtyInput>,
  res: Response,
): Promise<void> {
  const item = await wholesaleService.updateItem(req.params.id, { minQty: req.body.minQty });
  res.json({ item });
}

/**
 * POST /api/wholesale/incomes
 *
 * Returns the item as well as the income: the delivery moved its stock and
 * repointed its price, and the client would otherwise have to guess at both or
 * re-read the whole snapshot.
 */
export async function createIncome(
  req: Request<ParamsDictionary, unknown, CreateIncomeInput>,
  res: Response,
): Promise<void> {
  res.status(201).json(await wholesaleService.createIncome(req.body, actorId(req)));
}

/** POST /api/wholesale/clients */
export async function createClient(
  req: Request<ParamsDictionary, unknown, CreateClientInput>,
  res: Response,
): Promise<void> {
  res.status(201).json({ client: await wholesaleService.createClient(req.body) });
}

/** POST /api/wholesale/sales — returns the sale and every item it decremented. */
export async function createSale(
  req: Request<ParamsDictionary, unknown, CreateSaleInput>,
  res: Response,
): Promise<void> {
  res.status(201).json(await wholesaleService.createSale(req.body, actorId(req)));
}

/** POST /api/wholesale/payments */
export async function createPayment(
  req: Request<ParamsDictionary, unknown, CreatePaymentInput>,
  res: Response,
): Promise<void> {
  const payment = await wholesaleService.createPayment(req.body, actorId(req));
  res.status(201).json({ payment });
}

/* ── edits and deletions ──────────────────────────────────────────────────
   All behind requireRoot. The services do the work; what is decided here is
   the status code and how much of the changed world to hand back.

   Which is more than the thing that changed. Reversing a sale moves stock,
   re-prices nothing, and settles differently — so these return the affected
   items alongside the record, exactly as createSale and createIncome do, and
   for the same reason: the alternative is a client that re-fetches the whole
   snapshot after every edit.
   ───────────────────────────────────────────────────────────────────────── */

/** PATCH /api/wholesale/item-types/:id */
export async function updateItemType(
  req: Request<IdParams, unknown, UpdateItemTypeInput>,
  res: Response,
): Promise<void> {
  res.json({ itemType: await wholesaleService.updateItemType(req.params.id, req.body) });
}

/** DELETE /api/wholesale/item-types/:id */
export async function deleteItemType(req: Request<IdParams>, res: Response): Promise<void> {
  await wholesaleService.deleteItemType(req.params.id);
  res.status(204).end();
}

/**
 * DELETE /api/wholesale/items/:id
 *
 * 204 whether the row was removed outright or retired: from the caller's side
 * both mean "it is no longer in the catalogue", and which one happened depends
 * on history they did not ask about.
 */
export async function deleteItem(req: Request<IdParams>, res: Response): Promise<void> {
  await wholesaleService.deleteItem(req.params.id);
  res.status(204).end();
}

/** PATCH /api/wholesale/clients/:id */
export async function updateClient(
  req: Request<IdParams, unknown, UpdateClientInput>,
  res: Response,
): Promise<void> {
  res.json({ client: await wholesaleService.updateClient(req.params.id, req.body) });
}

/** DELETE /api/wholesale/clients/:id */
export async function deleteClient(req: Request<IdParams>, res: Response): Promise<void> {
  await wholesaleService.deleteClient(req.params.id);
  res.status(204).end();
}

/** PATCH /api/wholesale/incomes/:id — returns the item, whose stock just moved. */
export async function updateIncome(
  req: Request<IdParams, unknown, UpdateIncomeInput>,
  res: Response,
): Promise<void> {
  res.json(await wholesaleService.updateIncome(req.params.id, req.body, actorId(req)));
}

/**
 * DELETE /api/wholesale/incomes/:id
 *
 * 200 with the item rather than 204: withdrawing a delivery takes its goods
 * back off the shelf and re-prices the item from whatever delivery is now the
 * most recent, and a client that only heard "204" would show both wrong.
 */
export async function deleteIncome(req: Request<IdParams>, res: Response): Promise<void> {
  res.json(await wholesaleService.deleteIncome(req.params.id, actorId(req)));
}

/** PATCH /api/wholesale/sales/:id — returns the sale and every item it moved. */
export async function updateSale(
  req: Request<IdParams, unknown, UpdateSaleInput>,
  res: Response,
): Promise<void> {
  res.json(await wholesaleService.updateSale(req.params.id, req.body, actorId(req)));
}

/** DELETE /api/wholesale/sales/:id — 200 with the items whose stock came back. */
export async function deleteSale(req: Request<IdParams>, res: Response): Promise<void> {
  res.json(await wholesaleService.deleteSale(req.params.id, actorId(req)));
}

/** PATCH /api/wholesale/payments/:id */
export async function updatePayment(
  req: Request<IdParams, unknown, UpdatePaymentInput>,
  res: Response,
): Promise<void> {
  res.json({ payment: await wholesaleService.updatePayment(req.params.id, req.body) });
}

/** DELETE /api/wholesale/payments/:id */
export async function deletePayment(req: Request<IdParams>, res: Response): Promise<void> {
  await wholesaleService.deletePayment(req.params.id);
  res.status(204).end();
}

/* ── suppliers ────────────────────────────────────────────────────────────
   The supplier page and the money behind it. Shapes mirror the client side
   throughout, so a frontend that has wired one can wire the other by
   substitution.
   ───────────────────────────────────────────────────────────────────────── */

/**
 * GET /api/wholesale/suppliers
 *
 * The supplier page in one response: every supplier with what they are owed and
 * what they have been paid, plus the same three figures summed across all of
 * them.
 *
 * The totals are computed here rather than left to the client. Two
 * implementations of the same arithmetic is one too many, and the alternative —
 * shipping the whole receipt history so the browser can add it up — is a lot of
 * payload for two numbers.
 */
export async function listSuppliers(_req: Request, res: Response): Promise<void> {
  res.json(await wholesaleService.supplierBalances());
}

/**
 * GET /api/wholesale/suppliers/:id
 *
 * One supplier with the two lists their page is built from: the deliveries that
 * created the debt, and the payments that settled it.
 */
export async function getSupplier(req: Request<IdParams>, res: Response): Promise<void> {
  res.json(await wholesaleService.supplierDetail(req.params.id));
}

/** POST /api/wholesale/suppliers */
export async function createSupplier(
  req: Request<ParamsDictionary, unknown, CreateSupplierInput>,
  res: Response,
): Promise<void> {
  res.status(201).json({ supplier: await wholesaleService.createSupplier(req.body) });
}

/** PATCH /api/wholesale/suppliers/:id */
export async function updateSupplier(
  req: Request<IdParams, unknown, UpdateSupplierInput>,
  res: Response,
): Promise<void> {
  res.json({ supplier: await wholesaleService.updateSupplier(req.params.id, req.body) });
}

/** DELETE /api/wholesale/suppliers/:id */
export async function deleteSupplier(req: Request<IdParams>, res: Response): Promise<void> {
  await wholesaleService.deleteSupplier(req.params.id);
  res.status(204).end();
}

/** POST /api/wholesale/supplier-payments */
export async function createSupplierPayment(
  req: Request<ParamsDictionary, unknown, CreateSupplierPaymentInput>,
  res: Response,
): Promise<void> {
  const payment = await wholesaleService.createSupplierPayment(req.body, actorId(req));
  res.status(201).json({ payment });
}

/** PATCH /api/wholesale/supplier-payments/:id */
export async function updateSupplierPayment(
  req: Request<IdParams, unknown, UpdateSupplierPaymentInput>,
  res: Response,
): Promise<void> {
  res.json({ payment: await wholesaleService.updateSupplierPayment(req.params.id, req.body) });
}

/** DELETE /api/wholesale/supplier-payments/:id */
export async function deleteSupplierPayment(req: Request<IdParams>, res: Response): Promise<void> {
  await wholesaleService.deleteSupplierPayment(req.params.id);
  res.status(204).end();
}

/* ── the client statement ─────────────────────────────────────────────────
   A client's purchases over a date range, as JSON for the screen and as an
   .xlsx for the customer. Both come from the same query, so the file and the
   preview can never disagree.
   ───────────────────────────────────────────────────────────────────────── */

/**
 * GET /api/wholesale/clients/:id/report?from=&to=
 *
 * The rows and the total, for rendering on screen before anybody downloads
 * anything. Same shape the spreadsheet is built from.
 */
export async function getClientReport(
  req: Request<IdParams, unknown, unknown, SalesReportQuery>,
  res: Response,
): Promise<void> {
  res.json(await salesReportService.salesReport(req.params.id, req.query));
}

/**
 * GET /api/wholesale/clients/:id/report.xlsx?from=&to=
 *
 * The document itself.
 *
 * A plain authenticated GET, deliberately: the browser can download it with an
 * ordinary link or `window.open`, which carries the session cookie without the
 * client having to fetch a blob and synthesise an anchor. A POST returning a
 * body would need exactly that dance for no gain.
 *
 * The filename is UTF-8 and reaches the browser through `filename*`, the RFC
 * 5987 form. The plain `filename` beside it is ASCII-only and exists for
 * clients that ignore the starred parameter -- without it they invent something
 * from the URL, and every client's file would be called `report.xlsx`.
 */
export async function getClientReportXlsx(
  req: Request<IdParams, unknown, unknown, SalesReportQuery>,
  res: Response,
): Promise<void> {
  const report = await salesReportService.salesReport(req.params.id, req.query);
  const buffer = await salesReportToXlsx(report);
  const filename = salesReportFilename(report);

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="report.xlsx"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  );
  // Set explicitly so the browser can show a progress bar rather than a spinner
  // of unknown length.
  res.setHeader('Content-Length', String(buffer.length));
  res.end(buffer);
}
