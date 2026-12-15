/**
 * HTTP for staff: read validated input, call the service, pick a status code.
 * No SQL, no business rules.
 */

import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import { notFound } from '../errors.ts';
import { currentUser } from '../middleware/auth.ts';
import type { CreateStaffInput, ListStaffQuery, UpdateStaffInput } from '../schemas/staff.ts';
import * as staffService from '../services/staffService.ts';

interface IdParams extends ParamsDictionary {
  id: string;
}

/**
 * GET /api/staff -- `{ data, meta }`, the envelope every list returns.
 *
 * Each row carries `expenses_total` and `expenses_count`, so the list screen
 * answers "who spends what" without a request per person.
 */
export async function listStaff(
  req: Request<ParamsDictionary, unknown, unknown, ListStaffQuery>,
  res: Response,
): Promise<void> {
  res.json(await staffService.list(req.query));
}

/** GET /api/staff/:id */
export async function getStaff(req: Request<IdParams>, res: Response): Promise<void> {
  const staff = await staffService.findById(req.params.id);

  if (staff === null) {
    throw notFound('Сотрудник не найден');
  }

  res.json({ staff });
}

/** POST /api/staff */
export async function createStaff(
  req: Request<ParamsDictionary, unknown, CreateStaffInput>,
  res: Response,
): Promise<void> {
  res.status(201).json({ staff: await staffService.create(req.body, currentUser(req).id) });
}

/** PATCH /api/staff/:id */
export async function updateStaff(
  req: Request<IdParams, unknown, UpdateStaffInput>,
  res: Response,
): Promise<void> {
  res.json({ staff: await staffService.update(req.params.id, req.body, currentUser(req).id) });
}

/**
 * DELETE /api/staff/:id -- 204 for both hard and soft delete.
 *
 * Which one happened depends on whether they have ever recorded an expense,
 * which the caller did not ask about and cannot act on differently: either way
 * the person is gone from every list.
 */
export async function deleteStaff(req: Request<IdParams>, res: Response): Promise<void> {
  await staffService.remove(req.params.id, currentUser(req).id);
  res.status(204).end();
}
