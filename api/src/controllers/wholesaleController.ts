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
} from '../schemas/wholesale.ts';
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

/** PATCH /api/wholesale/items/:id — the threshold is the only editable field. */
export async function updateItemMinQty(
  req: Request<IdParams, unknown, { minQty: number }>,
  res: Response,
): Promise<void> {
  const item = await wholesaleService.updateItemMinQty({
    itemId: req.params.id,
    minQty: req.body.minQty,
  });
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
