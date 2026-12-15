/**
 * Writing the audit log. Every service that changes data calls `recordAudit`
 * with the transaction it made the change in.
 *
 * ---------------------------------------------------------------------------
 * Why it takes a transaction and nothing else
 * ---------------------------------------------------------------------------
 *
 * The signature is the guarantee. There is no overload that writes through the
 * pool, so a log row cannot be committed apart from the change it describes:
 *
 *   - a change that fails (a 409, a constraint, a crash) rolls the log row back
 *     with it, so the log never claims something happened that did not;
 *   - a change that commits commits its log row in the same breath, so nothing
 *     that happened can be missing from the log.
 *
 * Writing the row after the commit -- the way the Telegram notification is --
 * would give up the second half, and a log with gaps is one nobody can rely on
 * for the question it exists to answer.
 *
 * ---------------------------------------------------------------------------
 * What goes in before/after
 * ---------------------------------------------------------------------------
 *
 * The record as the API returns it -- the domain object, not the table row.
 * That is the shape the screen editing it already renders, it survives a column
 * rename, and it hides nothing the person reading the log could not already see
 * on the record's own screen. A compact diff was the alternative; it was
 * rejected because a diff of a sale whose lines were replaced is unreadable,
 * and because `changedFields` can always be derived from two snapshots while
 * the snapshots cannot be recovered from a diff.
 */

import type { PoolClient } from 'pg';

import type { AuditAction, AuditEntity } from '../domain/audit.ts';

export interface AuditRecord {
  userId: string;
  action: AuditAction;
  entity: AuditEntity;
  /** null for an import, which touches many records at once. */
  entityId: string | null;
  summary: string;
  before?: unknown;
  after?: unknown;
  meta?: Record<string, unknown>;
}

/**
 * Serialise for a jsonb parameter.
 *
 * node-postgres would JSON.stringify an object itself, but an *array* it turns
 * into a Postgres array literal, which jsonb then refuses. Stringifying here
 * makes every shape go in the same way. `undefined` becomes SQL NULL rather
 * than the JSON literal `null`, so "no before" and "before was null" cannot be
 * confused.
 */
function json(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value);
}

export async function recordAudit(tx: PoolClient, record: AuditRecord): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (user_id, action, entity, entity_id, summary, before, after, meta)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb)`,
    [
      record.userId,
      record.action,
      record.entity,
      record.entityId,
      record.summary,
      json(record.before),
      json(record.after),
      json(record.meta),
    ],
  );
}

/**
 * The counts an import report carries, without the file.
 *
 * Every import returns a report with a per-row `rows` array -- names, phones,
 * amounts straight out of the spreadsheet -- and some lists of what was created
 * by name. The log keeps the counts and drops the contents: arrays become their
 * length, and `rows` becomes `fileRows`. Generic over the report so the five
 * import shapes need no five mappers, and a field added to a report later is
 * logged without anyone remembering to.
 */
export function importMeta(report: Record<string, unknown>): Record<string, unknown> {
  const meta: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(report)) {
    if (key === 'rows') {
      meta.fileRows = Array.isArray(value) ? value.length : 0;
    } else if (key === 'dryRun') {
      continue;
    } else if (Array.isArray(value)) {
      meta[key] = value.length;
    } else {
      meta[key] = value;
    }
  }
  return meta;
}

/**
 * A name for the summary line, read in the same transaction.
 *
 * `table` comes from a constant at the call site, never from input -- it is
 * interpolated. Falls back to "#id" rather than failing: a summary that names a
 * record by number is still a summary, and the change itself must not fail
 * because a label could not be found.
 */
export async function nameOf(
  tx: PoolClient,
  table: 'customers' | 'suppliers' | 'products' | 'staff' | 'product_categories',
  id: string,
): Promise<string> {
  const column = table === 'staff' ? 'full_name' : 'name';
  const { rows } = await tx.query<{ name: string }>(
    `SELECT ${column} AS name FROM ${table} WHERE id = $1`,
    [id],
  );
  return rows[0]?.name ?? `#${id}`;
}

/**
 * The verb for a delete that may have been a retirement (src/services/deletion.ts).
 * The difference matters to whoever reads the log: a retired record still
 * exists and its documents still name it.
 */
export function deletedVerb(outcome: string): string {
  return outcome === 'soft_deleted' ? 'удалён (в архив)' : 'удалён';
}
