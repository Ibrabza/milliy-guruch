/**
 * Importing a client list from a spreadsheet.
 *
 * The parsing rules are in src/domain/clientImport.ts; what is here is the part
 * that touches the database: matching a row against the clients that already
 * exist, and adding to them rather than duplicating them.
 */

import { Readable } from 'node:stream';

import type { PoolClient } from 'pg';
import readXlsxFile from 'read-excel-file/node';

import { withTransaction } from '../db/pool.ts';
import {
  isBlankRow,
  mapHeaders,
  nameKey,
  parseMoney,
  parsePhone,
  phoneKey,
  reconcile,
  type ClientImportReport,
  type ClientImportRow,
  type ImportedRowReport,
} from '../domain/clientImport.ts';
import { badRequest } from '../errors.ts';
import { importMeta, recordAudit } from './audit.ts';

/** Bigger than any client list a wholesaler will hand over, small enough to bound the work. */
const MAX_ROWS = 5000;

interface ExistingClient {
  id: string;
  name: string;
  phone: string | null;
}

/**
 * Read the workbook into rows.
 *
 * `read-excel-file` takes a stream, so the uploaded buffer is wrapped rather
 * than written to a temporary file -- there is no point putting somebody's
 * client list on disk to read it back a millisecond later.
 */
async function readSheet(file: Buffer): Promise<unknown[][]> {
  try {
    const parsed = await readXlsxFile(Readable.from([file]));

    // The library answers in one of two shapes: the rows of the only sheet, or
    // an array of `{ sheet, data }` when the workbook names its sheets -- which
    // a file exported from Excel generally does. Both are normalised to rows
    // here, and the *first* sheet wins.
    //
    // This is the shape the cast used to hide. TypeScript reported the return
    // as Sheet[] and was right; asserting it away turned a compile error into
    // an import that read the header row as an object and skipped every row in
    // the file.
    const first = parsed[0] as unknown;

    if (Array.isArray(first)) return parsed as unknown as unknown[][];

    const data = (first as { data?: unknown } | undefined)?.data;
    if (Array.isArray(data)) return data as unknown[][];

    return [];
  } catch (err) {
    // A .csv renamed to .xlsx, a corrupt upload, a password-protected file.
    // All the same to the caller, and none of them are a 500.
    throw badRequest(
      'Не удалось прочитать файл. Ожидается .xlsx (Excel). ' +
        (err instanceof Error ? err.message : ''),
    );
  }
}

/**
 * Turn the sheet into rows, reporting per-row problems rather than throwing.
 *
 * One bad row must not cost the other four hundred. The only failures that stop
 * the whole import are structural: an unreadable file, or a header row missing
 * a column, because both mean every row would be wrong in the same way.
 */
function extractRows(sheet: unknown[][]): {
  rows: { row: number; parsed: ClientImportRow; statedLoan: number | undefined }[];
  failures: ImportedRowReport[];
} {
  const header = sheet[0];
  if (header === undefined) throw badRequest('Файл пустой');

  const { columns, missing } = mapHeaders(header);
  if (missing.length > 0) {
    throw badRequest(
      `В файле не найдены столбцы: ${missing.join(', ')}. ` +
        'Ожидаются: Name, Phone number, load, paid, total amount.',
    );
  }

  const rows: { row: number; parsed: ClientImportRow; statedLoan: number | undefined }[] = [];
  const failures: ImportedRowReport[] = [];

  for (let i = 1; i < sheet.length; i += 1) {
    const cells = sheet[i] ?? [];
    // +1 because the array is 0-based and Excel's row numbers are not; the
    // report has to name a row the reader can actually go and look at.
    const rowNumber = i + 1;

    if (isBlankRow(cells)) continue;

    const name = String(cells[columns.name as number] ?? '').trim();
    const phone = parsePhone(cells[columns.phone as number]);

    if (name === '' && phone === '') {
      continue; // trailing junk rather than a row somebody meant to write
    }

    if (name === '') {
      failures.push({ row: rowNumber, name, phone, outcome: 'skipped', error: 'Нет имени' });
      continue;
    }

    const paid = parseMoney(cells[columns.paid as number]);
    const tradeTotal = parseMoney(cells[columns.tradeTotal as number]);
    const statedLoanRaw =
      columns.loan === undefined ? undefined : parseMoney(cells[columns.loan]);

    if (paid === null || tradeTotal === null || statedLoanRaw === null) {
      failures.push({
        row: rowNumber,
        name,
        phone,
        outcome: 'skipped',
        error: 'Сумма не распознана как число',
      });
      continue;
    }

    if (paid < 0 || tradeTotal < 0) {
      failures.push({
        row: rowNumber,
        name,
        phone,
        outcome: 'skipped',
        error: 'Отрицательная сумма',
      });
      continue;
    }

    rows.push({
      row: rowNumber,
      parsed: { name, phone, paid, tradeTotal, loan: statedLoanRaw ?? tradeTotal - paid },
      statedLoan: statedLoanRaw,
    });

    if (rows.length > MAX_ROWS) {
      throw badRequest(`Слишком много строк (более ${MAX_ROWS}).`);
    }
  }

  return { rows, failures };
}

/**
 * Import the file.
 *
 * ## Matching
 *
 * A row matches an existing client by **phone first, name second**. Phone is
 * the better key -- it is nearly unique in practice and survives someone
 * writing "Джавлон Ака" one month and "Джавлон" the next -- so a row carrying
 * one is matched on it alone. Only a row with no phone falls back to the name.
 *
 * The consequence worth knowing: two different people who share a name and
 * neither of whom has a phone number will be merged. That is the same trade the
 * `staff` table refuses to make, and it goes the other way here because the
 * whole point of this endpoint is that re-running it must not duplicate
 * anybody. A file without phone numbers is one somebody should look at anyway.
 *
 * ## Accumulating
 *
 * A matched client has the row **added** to their opening balances rather than
 * replacing them, which is what "just add the extracted data to the existing
 * client" has to mean for a figure like "total traded". Note the implication:
 * importing the same file twice doubles the balances. The report says exactly
 * what was created and what was updated so that is visible, and `dryRun` exists
 * so it can be checked before it happens.
 *
 * ## Atomicity
 *
 * One transaction for the whole file. A half-applied import is the worst
 * possible outcome -- nobody can tell which half -- so either every row lands
 * or none does, and a dry run rolls back deliberately.
 */
export async function importClients(
  file: Buffer,
  userId: string,
  options: { dryRun: boolean },
): Promise<ClientImportReport> {
  const sheet = await readSheet(file);
  const { rows, failures } = extractRows(sheet);

  return withTransaction(async (tx) => {
    // Every client, once, rather than a lookup per row: five hundred rows would
    // otherwise be a thousand round trips. Locked so a concurrent import or a
    // counter creating a client cannot land between the read and the write.
    const existing = await tx.query<ExistingClient>(
      `SELECT id, name, phone FROM customers WHERE deleted_at IS NULL FOR UPDATE`,
    );

    const byPhone = new Map<string, ExistingClient>();
    const byName = new Map<string, ExistingClient>();

    for (const client of existing.rows) {
      const key = phoneKey(client.phone ?? '');
      // First writer wins on a duplicate key, so an import cannot silently
      // pick a different one of two identically-named clients on each run.
      if (key !== '' && !byPhone.has(key)) byPhone.set(key, client);
      const nkey = nameKey(client.name);
      if (!byName.has(nkey)) byName.set(nkey, client);
    }

    const reports: ImportedRowReport[] = [...failures];
    let created = 0;
    let updated = 0;

    for (const { row, parsed, statedLoan } of rows) {
      const pkey = phoneKey(parsed.phone);
      const match = (pkey !== '' ? byPhone.get(pkey) : undefined) ?? byName.get(nameKey(parsed.name));

      const warning = reconcile(parsed, statedLoan);

      if (match !== undefined) {
        await tx.query(
          `UPDATE customers
              SET opening_trade_total = opening_trade_total + $2,
                  opening_paid        = opening_paid + $3,
                  -- Fill in a phone we did not have; never overwrite one we did,
                  -- because the file is older than the system by definition.
                  phone               = COALESCE(NULLIF(phone, ''), NULLIF($4, ''))
            WHERE id = $1`,
          [match.id, parsed.tradeTotal, parsed.paid, parsed.phone],
        );

        updated += 1;
        reports.push({
          row,
          name: parsed.name,
          phone: parsed.phone,
          outcome: 'updated',
          ...(warning !== undefined && { warning }),
        });
        continue;
      }

      const code = await nextCustomerCode(tx);
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO customers (code, name, phone, opening_trade_total, opening_paid)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, phone`,
        [code, parsed.name, parsed.phone, parsed.tradeTotal, parsed.paid],
      );

      const newClient = { id: inserted.rows[0]?.id ?? '', name: parsed.name, phone: parsed.phone };
      // Registered immediately so a file listing the same client twice adds to
      // the row the first occurrence created rather than inserting them again.
      if (pkey !== '') byPhone.set(pkey, newClient);
      byName.set(nameKey(parsed.name), newClient);

      created += 1;
      reports.push({
        row,
        name: parsed.name,
        phone: parsed.phone,
        outcome: 'created',
        ...(warning !== undefined && { warning }),
      });
    }

    const report: ClientImportReport = {
      dryRun: options.dryRun,
      created,
      updated,
      skipped: failures.length,
      rows: reports.sort((a, b) => a.row - b.row),
    };

    // A dry run does all the work and then throws it away.
    //
    // Thrown rather than rolled back by hand: withTransaction issues its own
    // COMMIT on a normal return, so an inline `ROLLBACK` here would be followed
    // by a COMMIT with no transaction open. Raising a sentinel uses the helper
    // the way it is built to be used, and the report rides out on the error.
    if (options.dryRun) throw new DryRunComplete(report);

    // One row for the file, not one per client: the act was "imported this
    // list", and its counts are what somebody checking it later needs.
    await recordAudit(tx, {
      userId,
      action: 'import',
      entity: 'client',
      entityId: null,
      summary: `Импорт клиентов: создано ${created}, обновлено ${updated}, пропущено ${failures.length}`,
      meta: importMeta({ ...report }),
    });

    return report;
  }).catch((err: unknown) => {
    if (err instanceof DryRunComplete) return err.report;
    throw err;
  });
}

/** Carries a finished dry run out through withTransaction's rollback. */
class DryRunComplete extends Error {
  // Declared rather than a constructor parameter property: this project runs
  // TypeScript by stripping types, and a parameter property is syntax that has
  // to be *compiled*, not erased (erasableSyntaxOnly).
  readonly report: ClientImportReport;

  constructor(report: ClientImportReport) {
    super('dry run complete');
    this.name = 'DryRunComplete';
    this.report = report;
  }
}

/**
 * The same generated code the counter uses -- `CL-000042`. Duplicated from
 * wholesaleService rather than exported from it because importing that module
 * here would pull the whole counter's business logic in behind it.
 */
async function nextCustomerCode(tx: PoolClient): Promise<string> {
  const { rows } = await tx.query<{ value: string }>(
    `SELECT to_char(nextval('wholesale_customer_code_seq'), 'FM000000') AS value`,
  );
  return `CL-${rows[0]?.value ?? '000000'}`;
}
