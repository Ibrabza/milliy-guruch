/**
 * HTTP for customers: read validated input, call the service, pick a status
 * code. No SQL, no business rules.
 */

import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import { notFound } from '../errors.ts';
import { currentUser } from '../middleware/auth.ts';
import type {
  CreateCustomerInput,
  ListCustomersQuery,
  UpdateCustomerInput,
} from '../schemas/customers.ts';
import * as customerService from '../services/customerService.ts';

interface IdParams extends ParamsDictionary {
  id: string;
}

/** GET /api/customers -- `{ data, meta }`, the envelope every list returns. */
export async function listCustomers(
  req: Request<ParamsDictionary, unknown, unknown, ListCustomersQuery>,
  res: Response,
): Promise<void> {
  res.json(await customerService.list(req.query));
}

/** GET /api/customers/:id */
export async function getCustomer(req: Request<IdParams>, res: Response): Promise<void> {
  const customer = await customerService.findById(req.params.id);

  if (customer === null) {
    throw notFound('Customer not found');
  }

  res.json({ customer });
}

/** POST /api/customers */
export async function createCustomer(
  req: Request<ParamsDictionary, unknown, CreateCustomerInput>,
  res: Response,
): Promise<void> {
  const customer = await customerService.create(req.body, currentUser(req).id);
  res.status(201).json({ customer });
}

/** PATCH /api/customers/:id */
export async function updateCustomer(
  req: Request<IdParams, unknown, UpdateCustomerInput>,
  res: Response,
): Promise<void> {
  const customer = await customerService.update(req.params.id, req.body, currentUser(req).id);
  res.json({ customer });
}

/** DELETE /api/customers/:id -- 204 for both hard and soft delete. */
export async function deleteCustomer(req: Request<IdParams>, res: Response): Promise<void> {
  await customerService.remove(req.params.id, currentUser(req).id);
  res.status(204).end();
}
