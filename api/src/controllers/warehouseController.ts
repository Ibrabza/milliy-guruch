/**
 * HTTP for warehouses: read validated input, call the service, pick a status
 * code. No SQL, no business rules, no decisions the service could have made.
 */

import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import { notFound } from '../errors.ts';
import { currentUser } from '../middleware/auth.ts';
import type {
  CreateWarehouseInput,
  ListWarehousesQuery,
  UpdateWarehouseInput,
} from '../schemas/warehouses.ts';
import * as warehouseService from '../services/warehouseService.ts';

/**
 * Extends ParamsDictionary rather than standing alone so Express can reconcile
 * it with the other handlers on the same route, which are typed against the
 * default params shape.
 */
interface IdParams extends ParamsDictionary {
  id: string;
}

/**
 * GET /api/warehouses
 *
 * The response is `{ data, meta }` -- the same envelope every list endpoint in
 * this API returns, so a client's paging code is written once.
 */
export async function listWarehouses(
  req: Request<ParamsDictionary, unknown, unknown, ListWarehousesQuery>,
  res: Response,
): Promise<void> {
  res.json(await warehouseService.list(req.query));
}

/** GET /api/warehouses/:id */
export async function getWarehouse(req: Request<IdParams>, res: Response): Promise<void> {
  const warehouse = await warehouseService.findById(req.params.id);

  if (warehouse === null) {
    throw notFound('Warehouse not found');
  }

  res.json({ warehouse });
}

/** POST /api/warehouses */
export async function createWarehouse(
  req: Request<ParamsDictionary, unknown, CreateWarehouseInput>,
  res: Response,
): Promise<void> {
  const warehouse = await warehouseService.create(req.body, currentUser(req).id);
  res.status(201).json({ warehouse });
}

/** PATCH /api/warehouses/:id */
export async function updateWarehouse(
  req: Request<IdParams, unknown, UpdateWarehouseInput>,
  res: Response,
): Promise<void> {
  const warehouse = await warehouseService.update(req.params.id, req.body, currentUser(req).id);
  res.json({ warehouse });
}

/**
 * DELETE /api/warehouses/:id
 *
 * 204 on success. A warehouse any document has ever referenced comes back as
 * 409 from the service -- see the note on warehouseService.remove for why
 * warehouses hard delete while the other reference entities soft delete.
 */
export async function deleteWarehouse(req: Request<IdParams>, res: Response): Promise<void> {
  await warehouseService.remove(req.params.id, currentUser(req).id);
  res.status(204).end();
}
