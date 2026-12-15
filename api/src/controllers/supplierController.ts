/**
 * HTTP for suppliers: read validated input, call the service, pick a status
 * code. No SQL, no business rules.
 */

import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import { notFound } from '../errors.ts';
import { currentUser } from '../middleware/auth.ts';
import type {
  CreateSupplierInput,
  ListSuppliersQuery,
  UpdateSupplierInput,
} from '../schemas/suppliers.ts';
import * as supplierService from '../services/supplierService.ts';

interface IdParams extends ParamsDictionary {
  id: string;
}

/** GET /api/suppliers -- `{ data, meta }`, the envelope every list returns. */
export async function listSuppliers(
  req: Request<ParamsDictionary, unknown, unknown, ListSuppliersQuery>,
  res: Response,
): Promise<void> {
  res.json(await supplierService.list(req.query));
}

/** GET /api/suppliers/:id */
export async function getSupplier(req: Request<IdParams>, res: Response): Promise<void> {
  const supplier = await supplierService.findById(req.params.id);

  if (supplier === null) {
    throw notFound('Supplier not found');
  }

  res.json({ supplier });
}

/** POST /api/suppliers */
export async function createSupplier(
  req: Request<ParamsDictionary, unknown, CreateSupplierInput>,
  res: Response,
): Promise<void> {
  const supplier = await supplierService.create(req.body, currentUser(req).id);
  res.status(201).json({ supplier });
}

/** PATCH /api/suppliers/:id */
export async function updateSupplier(
  req: Request<IdParams, unknown, UpdateSupplierInput>,
  res: Response,
): Promise<void> {
  const supplier = await supplierService.update(req.params.id, req.body, currentUser(req).id);
  res.json({ supplier });
}

/**
 * DELETE /api/suppliers/:id
 *
 * 204 whether the row was removed outright or retired with deleted_at. The
 * distinction is the service's business and does not change what the caller
 * asked for or what is now true: the supplier no longer appears in listings.
 */
export async function deleteSupplier(req: Request<IdParams>, res: Response): Promise<void> {
  await supplierService.remove(req.params.id, currentUser(req).id);
  res.status(204).end();
}
