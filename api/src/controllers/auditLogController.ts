/**
 * HTTP for the audit log: read the validated query, call the service, return
 * its result. No SQL, no business rules.
 */

import type { Request, Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';

import type { ListAuditLogsQuery } from '../schemas/auditLog.ts';
import * as auditLogService from '../services/auditLogService.ts';

interface IdParams extends ParamsDictionary {
  id: string;
}

/** GET /api/audit-logs -- `{ data, meta }`, newest first. */
export async function listAuditLogs(
  req: Request<ParamsDictionary, unknown, unknown, ListAuditLogsQuery>,
  res: Response,
): Promise<void> {
  res.json(await auditLogService.list(req.query));
}

/** GET /api/audit-logs/:id -- one entry with before/after in full. */
export async function getAuditLog(req: Request<IdParams>, res: Response): Promise<void> {
  res.json({ entry: await auditLogService.findById(req.params.id) });
}
