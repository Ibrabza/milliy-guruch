/**
 * Reading and writing the one row of `app_settings`.
 *
 * No transaction anywhere in here: every operation is a single statement
 * against a single row that the migration guarantees exists.
 */

import { query, withTransaction } from '../db/pool.ts';
import { formatMoney } from '../domain/audit.ts';
import { toNumber } from '../domain/wholesale.ts';
import type { AppSettings } from '../domain/settings.ts';
import type { UpdateSettingsInput } from '../schemas/settings.ts';
import { recordAudit } from './audit.ts';

interface SettingsRow {
  client_loan_cutline: string;
  updated_at: Date;
  updated_by: string | null;
}

const SETTINGS_COLUMNS = 'client_loan_cutline, updated_at, updated_by';

function toSettings(row: SettingsRow): AppSettings {
  return {
    // numeric(18, 4) arrives as a string from node-postgres; the counter speaks
    // numbers, exactly as it does for every price and quantity.
    clientLoanCutline: toNumber(row.client_loan_cutline),
    updatedAt: row.updated_at.toISOString(),
    updatedBy: row.updated_by,
  };
}

/**
 * The settings, always.
 *
 * There is no "not found" case to handle and no lazy creation: id = 1 is
 * inserted by migration 0018 and pinned there by a CHECK. If this ever came
 * back empty the database would not be migrated, which is a startup problem
 * rather than something for a caller to branch on.
 */
export async function getSettings(): Promise<AppSettings> {
  const { rows } = await query<SettingsRow>(
    `SELECT ${SETTINGS_COLUMNS} FROM app_settings WHERE id = 1`,
  );

  const row = rows[0];
  if (row === undefined) {
    throw new Error('app_settings row is missing — the database is not migrated');
  }

  return toSettings(row);
}

/**
 * Writes whichever settings the body named, and records who did it.
 *
 * A plain UPDATE rather than an upsert, for the same reason there is no lazy
 * create above. The `COALESCE` keeps this a patch: a field the caller left out
 * keeps the value it had, so adding a second setting later does not make every
 * client that only knows about the first one silently reset it.
 *
 * In a transaction, with the row locked, only so the audit log's `before` is
 * the value this write replaced.
 */
export async function updateSettings(
  input: UpdateSettingsInput,
  userId: string,
): Promise<AppSettings> {
  return withTransaction(async (tx) => {
    const current = await tx.query<SettingsRow>(
      `SELECT ${SETTINGS_COLUMNS} FROM app_settings WHERE id = 1 FOR UPDATE`,
    );
    const old = current.rows[0];
    if (old === undefined) {
      throw new Error('app_settings row is missing — the database is not migrated');
    }

    const { rows } = await tx.query<SettingsRow>(
      `UPDATE app_settings
          SET client_loan_cutline = COALESCE($1, client_loan_cutline),
              updated_at = now(),
              updated_by = $2
        WHERE id = 1
    RETURNING ${SETTINGS_COLUMNS}`,
      [input.clientLoanCutline ?? null, userId],
    );

    const row = rows[0];
    if (row === undefined) {
      throw new Error('app_settings row is missing — the database is not migrated');
    }

    const before = toSettings(old);
    const after = toSettings(row);
    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'settings',
      entityId: '1',
      summary:
        `Настройки: порог долга клиента ${formatMoney(before.clientLoanCutline)} → ` +
        formatMoney(after.clientLoanCutline),
      before,
      after,
    });
    return after;
  });
}
