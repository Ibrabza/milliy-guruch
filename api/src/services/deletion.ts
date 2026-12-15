/**
 * The delete rule shared by products, suppliers and customers.
 *
 * Three entities, one policy: remove the row outright if nothing has ever
 * referenced it, and retire it with `deleted_at` if something has. Written once
 * here because "which of the two happened" must not be decided differently in
 * three places -- the day they disagree is the day a customer with orders
 * against them vanishes from one endpoint and not another.
 */

import type { PoolClient } from 'pg';

import { withTransaction } from '../db/pool.ts';
import { notFound } from '../errors.ts';
import { FOREIGN_KEY_VIOLATION, isPgError } from './pgErrors.ts';

export type DeleteOutcome = 'hard_deleted' | 'soft_deleted' | 'already_deleted';

/**
 * Delete a row if it is unreferenced, otherwise soft delete it.
 *
 * ## Why attempt the delete rather than look before leaping
 *
 * The obvious implementation asks "is this referenced?" with a list of EXISTS
 * probes and branches on the answer. That version is wrong twice over: the list
 * goes stale the moment a migration adds another table pointing here, and even
 * when the list is complete it is a race -- an order can be posted between the
 * probe and the DELETE, and the row is destroyed anyway.
 *
 * Every FK into these tables is ON DELETE RESTRICT, so *attempting the delete*
 * asks the complete, current question under the database's own locks. The
 * failure is the answer.
 *
 * ## Why the savepoint
 *
 * A statement that raises in Postgres aborts the whole transaction: every
 * subsequent statement fails with "current transaction is aborted" until a
 * rollback. So the speculative DELETE runs inside a SAVEPOINT, and the FK
 * violation rolls back to it rather than taking the soft delete down with it.
 * The two outcomes stay in one transaction, which is what makes "exactly one of
 * these two things happened" true even if the connection dies midway.
 *
 * @param table   A table name from a constant in the calling service, never
 *                from request input -- it is interpolated, not bound. Postgres
 *                has no placeholder for an identifier.
 */
export async function deleteOrSoftDelete(table: string, id: string): Promise<DeleteOutcome> {
  return withTransaction((tx) => deleteOrSoftDeleteIn(tx, table, id));
}

/**
 * The same, inside a transaction the caller already holds -- so the audit row
 * for the delete commits or rolls back with it (src/services/audit.ts). The
 * savepoint below nests inside the caller's transaction unchanged.
 */
export async function deleteOrSoftDeleteIn(
  tx: PoolClient,
  table: string,
  id: string,
): Promise<DeleteOutcome> {
  // Locked for the length of the transaction so a concurrent PATCH cannot
  // resurrect or re-delete the row between the check and the write.
  const { rows } = await tx.query<{ deleted_at: Date | null }>(
    `SELECT deleted_at FROM ${table} WHERE id = $1 FOR UPDATE`,
    [id],
  );

  const existing = rows[0];
  if (existing === undefined) {
    throw notFound('Not found');
  }

  // Idempotent: deleting an already-retired row is a no-op, not a 404. The
  // caller asked for it to be gone and it is gone.
  if (existing.deleted_at !== null) {
    return 'already_deleted';
  }

  await tx.query('SAVEPOINT try_hard_delete');

  try {
    await tx.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
    await tx.query('RELEASE SAVEPOINT try_hard_delete');
    return 'hard_deleted';
  } catch (err) {
    if (!isPgError(err, FOREIGN_KEY_VIOLATION)) {
      throw err;
    }

    await tx.query('ROLLBACK TO SAVEPOINT try_hard_delete');

    // updated_at is left to the touch trigger, as everywhere else.
    await tx.query(`UPDATE ${table} SET deleted_at = now() WHERE id = $1`, [id]);
    return 'soft_deleted';
  }
}
