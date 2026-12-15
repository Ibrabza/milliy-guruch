/**
 * HTTP for company expenses: read validated input, call the service, pick a
 * status code. No SQL, no business rules.
 */

import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import { notFound, unauthorized } from '../errors.ts';
import type {
  CreateExpenseInput,
  ListExpensesQuery,
  UpdateExpenseInput,
} from '../schemas/expenses.ts';
import * as expenseService from '../services/expenseService.ts';

interface IdParams extends ParamsDictionary {
  id: string;
}

/**
 * Every expense records who entered it, under a NOT NULL `created_by`. The gate
 * in app.ts guarantees a resolved user; the type cannot know that, and
 * defaulting to some system id would silently detach the row from the person
 * responsible for it.
 */
function actorId(req: Request<any, any, any, any>): string {
  if (!req.user) throw unauthorized();
  return req.user.id;
}

/**
 * GET /api/expenses
 *
 * `{ data, meta, summary }` -- the standard list envelope plus one extra key.
 *
 * `summary` describes the whole filtered set, not the page: filter to one
 * person and one month and it answers "what did they spend that month", which
 * is the only reason anybody applies those filters. A client cannot compute it
 * from `data`, which holds at most one page.
 */
export async function listExpenses(
  req: Request<ParamsDictionary, unknown, unknown, ListExpensesQuery>,
  res: Response,
): Promise<void> {
  res.json(await expenseService.list(req.query));
}

/** GET /api/expenses/:id */
export async function getExpense(req: Request<IdParams>, res: Response): Promise<void> {
  const expense = await expenseService.findById(req.params.id);

  if (expense === null) {
    throw notFound('Расход не найден');
  }

  res.json({ expense });
}

/** POST /api/expenses */
export async function createExpense(
  req: Request<ParamsDictionary, unknown, CreateExpenseInput>,
  res: Response,
): Promise<void> {
  res.status(201).json({ expense: await expenseService.create(req.body, actorId(req)) });
}

/** PATCH /api/expenses/:id */
export async function updateExpense(
  req: Request<IdParams, unknown, UpdateExpenseInput>,
  res: Response,
): Promise<void> {
  res.json({ expense: await expenseService.update(req.params.id, req.body, actorId(req)) });
}

/** DELETE /api/expenses/:id */
export async function deleteExpense(req: Request<IdParams>, res: Response): Promise<void> {
  await expenseService.remove(req.params.id, actorId(req));
  res.status(204).end();
}
