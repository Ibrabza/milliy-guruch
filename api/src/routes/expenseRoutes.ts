import { Router } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import {
  createExpense,
  deleteExpense,
  getExpense,
  listExpenses,
  updateExpense,
} from '../controllers/expenseController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { requireRoot } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  createExpenseSchema,
  expenseIdParams,
  listExpensesQuery,
  updateExpenseSchema,
  type ListExpensesQuery,
} from '../schemas/expenses.ts';

const router = Router();

/**
 * ---------------------------------------------------------------------------
 * Who may do what
 * ---------------------------------------------------------------------------
 *
 * Recording an expense is the day job, so no role check sits on the POST: an
 * accountant who could not enter a fuel receipt could not do the work the role
 * exists for. This is the same call the wholesale counter's postings get, and
 * for the same reason.
 *
 * Changing or deleting one is not the day job. An expense is a statement about
 * money the company has spent, and rewriting it after the fact changes a figure
 * somebody may already have reported -- so it needs the root permission, like
 * every other edit in this API. See migrations/0016_root_permission.sql.
 *
 * Note the asymmetry with staff, where *creating* is also restricted. A staff
 * member is reference data that expenses hang off; an expense is an event.
 * Anybody may record an event, and only a root user may rewrite one.
 */
const rootOnly = requireRoot;

/** Explicit generics for the parsed query -- see the note in staffRoutes.ts. */
router.get(
  '/',
  validate<ParamsDictionary, unknown, unknown, ListExpensesQuery>({ query: listExpensesQuery }),
  wrap(listExpenses),
);

router.get('/:id', validate({ params: expenseIdParams }), wrap(getExpense));

router.post('/', validate({ body: createExpenseSchema }), wrap(createExpense));

router.patch(
  '/:id',
  rootOnly,
  validate({ params: expenseIdParams, body: updateExpenseSchema }),
  wrap(updateExpense),
);

router.delete('/:id', rootOnly, validate({ params: expenseIdParams }), wrap(deleteExpense));

export default router;
