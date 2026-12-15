/**
 * Reading the audit log. Writing it is src/services/audit.ts, from inside each
 * change's own transaction; nothing here can write.
 */

import { query } from '../db/pool.ts';
import {
  changedFields,
  type AuditAction,
  type AuditEntity,
  type AuditLogEntry,
  type AuditLogSummary,
} from '../domain/audit.ts';
import { notFound } from '../errors.ts';
import type { ListAuditLogsQuery } from '../schemas/auditLog.ts';
import { Bindings, paginate, type ListResult } from './listQuery.ts';

interface AuditRow {
  id: string;
  occurred_at: Date;
  user_id: string;
  user_full_name: string;
  user_email: string;
  action: AuditAction;
  entity: AuditEntity;
  entity_id: string | null;
  summary: string;
  meta: Record<string, unknown> | null;
}

// The user is joined on every read rather than copied into the log row. A
// renamed user then shows under their current name, which is what someone
// filtering "what did Dilnoza do" expects; the id never changes either way.
const SUMMARY_COLUMNS = `
  a.id, a.occurred_at, a.user_id,
  u.full_name AS user_full_name, u.email AS user_email,
  a.action, a.entity, a.entity_id, a.summary, a.meta`;

const FROM = 'audit_log a JOIN users u ON u.id = a.user_id';

function toSummary(row: AuditRow): AuditLogSummary {
  return {
    id: row.id,
    occurredAt: row.occurred_at.toISOString(),
    user: { id: row.user_id, fullName: row.user_full_name, email: row.user_email },
    action: row.action,
    entity: row.entity,
    entityId: row.entity_id,
    summary: row.summary,
    meta: row.meta,
  };
}

/**
 * A page of the log, newest first by default.
 *
 * Without before/after: a page of fifty sale edits would otherwise carry a
 * hundred copies of their line lists that the list screen never draws. The
 * detail endpoint has them.
 */
export async function list(params: ListAuditLogsQuery): Promise<ListResult<AuditLogSummary>> {
  const bindings = new Bindings();
  const where: string[] = [];

  if (params.user_id !== undefined) where.push(`a.user_id = ${bindings.bind(params.user_id)}`);
  if (params.entity !== undefined) where.push(`a.entity = ${bindings.bind(params.entity)}`);
  if (params.entity_id !== undefined) {
    where.push(`a.entity_id = ${bindings.bind(params.entity_id)}`);
  }
  if (params.action !== undefined) where.push(`a.action = ${bindings.bind(params.action)}`);

  // A half-open timestamp range rather than a cast to date, so the index on
  // occurred_at can serve it. The bounds are read in the session timezone --
  // the same calendar every other date in this API is on.
  if (params.from !== undefined) where.push(`a.occurred_at >= ${bindings.bind(params.from)}::date`);
  if (params.to !== undefined) where.push(`a.occurred_at < ${bindings.bind(params.to)}::date + 1`);

  if (params.search !== undefined) {
    where.push(`a.summary ILIKE ${bindings.bind(`%${params.search}%`)}`);
  }

  const result = await paginate<AuditRow>({
    select: SUMMARY_COLUMNS,
    from: FROM,
    where,
    sortExpression: 'a.occurred_at',
    order: params.order,
    // id rises with occurred_at except within one transaction's now(), where
    // it is the only thing that orders two entries at all.
    tiebreaker: 'a.id',
    page: params.page,
    pageSize: params.pageSize,
    bindings,
  });

  return { data: result.data.map(toSummary), meta: result.meta };
}

export async function findById(id: string): Promise<AuditLogEntry> {
  const { rows } = await query<AuditRow & { before: unknown; after: unknown }>(
    `SELECT ${SUMMARY_COLUMNS}, a.before, a.after FROM ${FROM} WHERE a.id = $1`,
    [id],
  );

  const row = rows[0];
  if (row === undefined) throw notFound('Запись журнала не найдена');

  return {
    ...toSummary(row),
    before: row.before,
    after: row.after,
    changedFields: changedFields(row.before, row.after),
  };
}
