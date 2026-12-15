import { z } from 'zod';

import { AUDIT_ACTIONS, AUDIT_ENTITIES } from '../domain/audit.ts';
import { idField, idParams, listQueryBase } from './common.ts';
import { isoDate } from './stats.ts';

/**
 * `GET /api/audit-logs`.
 *
 * The usual list query (page, pageSize, search) with the order fixed: a log is
 * read newest first, and there is no column anyone has asked to sort it by.
 * `order` from listQueryBase is still accepted so `?order=asc` can page through
 * history from the beginning.
 *
 * `from`/`to` are calendar dates, inclusive on both ends like every date filter
 * in this API, read on the server's calendar.
 */
export const listAuditLogsQuery = z
  .object({
    ...listQueryBase,
    order: z.enum(['asc', 'desc'], { message: 'order must be asc or desc' }).default('desc'),
    user_id: idField('User id').optional(),
    entity: z
      .enum(AUDIT_ENTITIES, { message: `entity must be one of: ${AUDIT_ENTITIES.join(', ')}` })
      .optional(),
    // Text, like the column: settings is '1', and nothing else needs it to be a
    // number to match.
    entity_id: z.string().trim().min(1).max(40).optional(),
    action: z
      .enum(AUDIT_ACTIONS, { message: `action must be one of: ${AUDIT_ACTIONS.join(', ')}` })
      .optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
  })
  .refine((q) => q.from === undefined || q.to === undefined || q.from <= q.to, {
    message: 'Дата начала не может быть позже даты окончания',
    path: ['from'],
  });

export const auditLogIdParams = idParams('Audit log id');

export type ListAuditLogsQuery = z.infer<typeof listAuditLogsQuery>;
