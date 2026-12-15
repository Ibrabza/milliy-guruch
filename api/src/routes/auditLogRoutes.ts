import { Router } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import { getAuditLog, listAuditLogs } from '../controllers/auditLogController.ts';
import { wrap } from '../middleware/asyncHandler.ts';
import { requireRoot } from '../middleware/auth.ts';
import { validate } from '../middleware/validate.ts';
import {
  auditLogIdParams,
  listAuditLogsQuery,
  type ListAuditLogsQuery,
} from '../schemas/auditLog.ts';

const router = Router();

/**
 * ---------------------------------------------------------------------------
 * Who may read this
 * ---------------------------------------------------------------------------
 *
 * The root permission, and nobody else -- the owner's decision, and the right
 * one. The log is a record of what each person did, including corrections made
 * by the very people who can read it; an accountant browsing who deleted which
 * sale is a different thing from an accountant reading sales.
 *
 * `requireRoot` rather than `requireRole('root_admin')`: the same person who
 * may rewrite history may read the history of rewrites. An administrator with
 * the permission withheld cannot do either.
 *
 * Read-only. There is no route that writes here; entries are made by the
 * services, inside each change's own transaction (src/services/audit.ts).
 */
router.use(requireRoot);

/** Explicit generics for the parsed query -- see the note in staffRoutes.ts. */
router.get(
  '/',
  validate<ParamsDictionary, unknown, unknown, ListAuditLogsQuery>({ query: listAuditLogsQuery }),
  wrap(listAuditLogs),
);

router.get('/:id', validate({ params: auditLogIdParams }), wrap(getAuditLog));

export default router;
