/**
 * HTTP for products: read validated input, call the service, pick a status
 * code. No SQL, no business rules.
 */

import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import { notFound } from '../errors.ts';
import { currentUser } from '../middleware/auth.ts';
import type {
  CreateProductInput,
  GetProductQuery,
  ListProductsQuery,
  UpdateProductInput,
} from '../schemas/products.ts';
import * as productService from '../services/productService.ts';

interface IdParams extends ParamsDictionary {
  id: string;
}

/**
 * GET /api/products
 *
 * `?include=balances` attaches per-warehouse stock. Whether that costs one
 * extra query or fifty is the service's problem, and it is settled there: see
 * the query-budget note on productService.list.
 */
export async function listProducts(
  req: Request<ParamsDictionary, unknown, unknown, ListProductsQuery>,
  res: Response,
): Promise<void> {
  res.json(await productService.list(req.query));
}

/** GET /api/products/:id -- honours `?include=balances` too. */
export async function getProduct(
  req: Request<IdParams, unknown, unknown, GetProductQuery>,
  res: Response,
): Promise<void> {
  const product = req.query.include.balances
    ? await productService.findByIdWithBalances(req.params.id)
    : await productService.findById(req.params.id);

  if (product === null) {
    throw notFound('Product not found');
  }

  res.json({ product });
}

/** POST /api/products */
export async function createProduct(
  req: Request<ParamsDictionary, unknown, CreateProductInput>,
  res: Response,
): Promise<void> {
  const product = await productService.create(req.body, currentUser(req).id);
  res.status(201).json({ product });
}

/** PATCH /api/products/:id */
export async function updateProduct(
  req: Request<IdParams, unknown, UpdateProductInput>,
  res: Response,
): Promise<void> {
  const product = await productService.update(req.params.id, req.body, currentUser(req).id);
  res.json({ product });
}

/**
 * DELETE /api/products/:id
 *
 * 204 whether the row was removed outright or retired with deleted_at. A
 * product that has ever moved stock is always the latter -- stock_movements is
 * append-only and its FK is ON DELETE RESTRICT.
 */
export async function deleteProduct(req: Request<IdParams>, res: Response): Promise<void> {
  await productService.remove(req.params.id, currentUser(req).id);
  res.status(204).end();
}
