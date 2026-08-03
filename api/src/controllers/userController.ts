import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import { notFound } from '../errors.ts';
import { currentUser } from '../middleware/auth.ts';
import type { ChangePasswordInput, CreateUserInput, UpdateUserInput } from '../schemas/users.ts';
import * as userService from '../services/userService.ts';

/**
 * Extends ParamsDictionary rather than standing alone so Express can reconcile
 * it with the other handlers on the same route, which are typed against the
 * default params shape.
 */
interface IdParams extends ParamsDictionary {
  id: string;
}

/**
 * GET /api/users  (root_admin)
 *
 * Active users by default. Deactivated accounts are never deleted -- every
 * document's created_by points at them forever -- so without the default
 * filter this list grows monotonically with every ex-employee.
 */
export async function listUsers(
  req: Request<ParamsDictionary, unknown, unknown, { include_inactive: boolean }>,
  res: Response,
): Promise<void> {
  const users = await userService.listUsers(req.query.include_inactive);
  res.json({ users });
}

/**
 * GET /api/users/:id  (root_admin)
 */
export async function getUser(req: Request<IdParams>, res: Response): Promise<void> {
  const user = await userService.findUserById(req.params.id);

  if (user === null) {
    throw notFound('User not found');
  }

  res.json({ user });
}

/**
 * POST /api/users  (root_admin)
 *
 * The only way an account comes into existence over HTTP. There is deliberately
 * no public registration endpoint -- this is an internal tool, and every
 * operator is onboarded by an administrator.
 */
export async function createUser(
  req: Request<ParamsDictionary, unknown, CreateUserInput>,
  res: Response,
): Promise<void> {
  const user = await userService.createUser(req.body);
  res.status(201).json({ user });
}

/**
 * PATCH /api/users/:id  (root_admin)
 *
 * Role changes and deactivation. There is no DELETE: users are referenced by
 * created_by on historical documents under ON DELETE RESTRICT, so a hard delete
 * would either fail or destroy an audit trail.
 */
export async function updateUser(
  req: Request<IdParams, unknown, UpdateUserInput>,
  res: Response,
): Promise<void> {
  const user = await userService.updateUser(req.params.id, req.body, currentUser(req));
  res.json({ user });
}

/**
 * POST /api/users/:id/password
 *
 * Not restricted to root_admin at the route, because any user may change their
 * own password. The service decides which of the two rules applies from the
 * relationship between actor and target -- see userService.changePassword.
 */
export async function changePassword(
  req: Request<IdParams, unknown, ChangePasswordInput>,
  res: Response,
): Promise<void> {
  await userService.changePassword(
    req.params.id,
    currentUser(req),
    req.body,
    // Lets the service spare the caller's own session when they are changing
    // their own password, while still evicting every other one.
    req.sessionID,
  );

  res.status(204).end();
}
