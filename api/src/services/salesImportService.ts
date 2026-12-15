/**
 * Importing a sales history from a spreadsheet.
 *
 * ============================================================================
 * The one thing to understand: imported sales do not move stock.
 * ============================================================================
 *
 * A sale at the counter writes two documents -- an order (what is owed) and a
 * shipment (what left the warehouse). This writes the first and not the second,
 * and migration 0021 explains why at length. The short version: the goods left
 * before this system existed, the shelves already reflect it, and decrementing
 * again would both double-count and -- on any real history -- fail outright
 * against the non-negative balance constraint.
 *
 * What the import adds is the money. An order with lines and no shipment shows
 * up in the sales list and raises what the client owes, which is exactly the
 * requirement: the total goes onto the client's debt.
 */

import { Readable } from 'node:stream';

import type { PoolClient } from 'pg';
import readXlsxFile from 'read-excel-file/node';

import { withTransaction } from '../db/pool.ts';
import { nameKey, parseMoney } from '../domain/clientImport.ts';
import {
  checkLineTotal,
  itemKey,
  mapClientPaymentHeaders,
  mapSalesHeaders,
  parseImportDate,
  parseQuantity,
  saleKey,
  type ClientPaymentImportReport,
  type SalesImportReport,
  type SalesImportRow,
  type SalesImportRowReport,
} from '../domain/salesImport.ts';
import { formatMoney } from '../domain/audit.ts';
import { badRequest } from '../errors.ts';
import { importMeta, recordAudit } from './audit.ts';

const MAX_ROWS = 20_000;

/** The phone a client invented by this import is given, per the requirement. */
export const PLACEHOLDER_PHONE = '00 000 00 00';

/** The category invented items are filed under, so they can be found later. */
const IMPORT_CATEGORY = 'Импорт';

/**
 * Read the workbook.
 *
 * Identical handling to the client import: the library answers either with the
 * rows of a single sheet or with `{ sheet, data }` objects, and the first sheet
 * wins.
 */
async function readSheet(file: Buffer): Promise<unknown[][]> {
  try {
    const parsed = await readXlsxFile(Readable.from([file]));
    const first = parsed[0] as unknown;

    if (Array.isArray(first)) return parsed as unknown as unknown[][];

    const data = (first as { data?: unknown } | undefined)?.data;
    return Array.isArray(data) ? (data as unknown[][]) : [];
  } catch (err) {
    throw badRequest(
      'Не удалось прочитать файл. Ожидается .xlsx (Excel). ' +
        (err instanceof Error ? err.message : ''),
    );
  }
}

function extractRows(sheet: unknown[][]): {
  rows: { row: number; parsed: SalesImportRow }[];
  failures: SalesImportRowReport[];
} {
  const header = sheet[0];
  if (header === undefined) throw badRequest('Файл пустой');

  const { columns, missing } = mapSalesHeaders(header);
  if (missing.length > 0) {
    throw badRequest(
      `В файле не найдены столбцы: ${missing.join(', ')}. ` +
        'Ожидаются: Date, Client name, Item, amount, price per unit, total price.',
    );
  }

  const rows: { row: number; parsed: SalesImportRow }[] = [];
  const failures: SalesImportRowReport[] = [];

  for (let i = 1; i < sheet.length; i += 1) {
    const cells = sheet[i] ?? [];
    const rowNumber = i + 1;

    const rawDate = cells[columns.date as number];
    const clientName = String(cells[columns.clientName as number] ?? '').trim();
    const itemName = String(cells[columns.itemName as number] ?? '').trim();

    // A row with nothing in any of the three identifying columns is the used
    // range running past the data, not a row somebody meant to write.
    if (
      (rawDate === null || rawDate === undefined || String(rawDate).trim() === '') &&
      clientName === '' &&
      itemName === ''
    ) {
      continue;
    }

    const fail = (error: string): void => {
      failures.push({
        row: rowNumber,
        date: typeof rawDate === 'string' ? rawDate : String(rawDate ?? ''),
        clientName,
        itemName,
        outcome: 'skipped',
        error,
      });
    };

    const date = parseImportDate(rawDate);
    if (date === null) {
      fail('Дата не распознана (ожидается ГГГГ-ММ-ДД или ДД.ММ.ГГГГ)');
      continue;
    }
    if (clientName === '') {
      fail('Нет имени клиента');
      continue;
    }
    if (itemName === '') {
      fail('Нет названия товара');
      continue;
    }

    const qty = parseQuantity(cells[columns.qty as number]);
    if (qty === null) {
      fail('Количество не распознано или не больше нуля');
      continue;
    }

    const price = parseMoney(cells[columns.price as number]);
    if (price === null) {
      fail('Цена не распознана как число');
      continue;
    }
    // Deliberately the same rule the counter enforces: a zero unit price means
    // goods changed hands and no debt was created, which is almost never what
    // anybody meant and is the bug the sale schema exists to catch.
    if (price <= 0) {
      fail('Цена должна быть больше нуля');
      continue;
    }

    const statedTotalRaw =
      columns.total === undefined ? undefined : parseMoney(cells[columns.total]);
    if (statedTotalRaw === null) {
      fail('Сумма не распознана как число');
      continue;
    }

    rows.push({
      row: rowNumber,
      parsed: { date, clientName, itemName, qty, price, statedTotal: statedTotalRaw },
    });

    if (rows.length > MAX_ROWS) throw badRequest(`Слишком много строк (более ${MAX_ROWS}).`);
  }

  return { rows, failures };
}

/* ── resolving the things a row names ─────────────────────────────────── */

interface Resolver<T> {
  byKey: Map<string, T>;
  created: string[];
}

/**
 * Find the client, or invent them.
 *
 * The requirement is explicit: a name that does not match an existing client
 * becomes a new one, with a placeholder phone. Matching is on the name alone,
 * because a name is all this file carries -- unlike the client import, there is
 * no phone column to match on first.
 *
 * That makes the same trade the client import makes and states there: two real
 * people with the same name become one client. A sales file identifying its
 * customers only by name cannot express the difference, so neither can this.
 */
async function resolveClient(
  tx: PoolClient,
  name: string,
  clients: Resolver<string>,
): Promise<string> {
  const key = nameKey(name);
  const existing = clients.byKey.get(key);
  if (existing !== undefined) return existing;

  const code = await tx.query<{ value: string }>(
    `SELECT to_char(nextval('wholesale_customer_code_seq'), 'FM000000') AS value`,
  );

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO customers (code, name, phone) VALUES ($1, $2, $3) RETURNING id`,
    [`CL-${code.rows[0]?.value ?? '000000'}`, name, PLACEHOLDER_PHONE],
  );

  const id = inserted.rows[0]?.id ?? '';
  clients.byKey.set(key, id);
  clients.created.push(name);
  return id;
}

/**
 * Find the item, or invent it.
 *
 * Inventing items is the difference between an import that runs and one that
 * skips most of its rows -- a historical sales file names goods that were sold
 * before anybody typed them into a catalogue. They are filed under a category
 * called "Импорт" and reported by name, so whoever ran the import can see
 * exactly what was created and merge or rename it.
 *
 * They start with no stock and no price, exactly as an item created at the
 * counter does. The sale carries its own price, so nothing is guessed.
 */
async function resolveItem(
  tx: PoolClient,
  name: string,
  items: Resolver<string>,
  categoryId: () => Promise<string>,
): Promise<string> {
  const key = itemKey(name);
  const existing = items.byKey.get(key);
  if (existing !== undefined) return existing;

  const sku = await tx.query<{ value: string }>(
    `SELECT to_char(nextval('wholesale_sku_seq'), 'FM000000') AS value`,
  );

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO products (sku, name, category_id, unit_of_measure, base_price, reorder_point)
     VALUES ($1, $2, $3, 'pcs', 0, 0)
     RETURNING id`,
    [`ART-${sku.rows[0]?.value ?? '000000'}`, name, await categoryId()],
  );

  const id = inserted.rows[0]?.id ?? '';
  items.byKey.set(key, id);
  items.created.push(name);
  return id;
}

/* ── the import ───────────────────────────────────────────────────────── */

class DryRunComplete extends Error {
  readonly report: SalesImportReport | ClientPaymentImportReport;

  constructor(report: SalesImportReport | ClientPaymentImportReport) {
    super('dry run complete');
    this.name = 'DryRunComplete';
    this.report = report;
  }
}

/**
 * Import the file.
 *
 * ## Grouping
 *
 * Rows sharing a client and a date become **one sale with several lines**. That
 * reconstructs what was almost certainly a single transaction, and it is what
 * makes the sales list readable afterwards -- a file of four hundred lines
 * becomes ninety sales rather than four hundred one-line ones. Two genuinely
 * separate sales to the same client on the same day merge into one; the money,
 * the debt and every total are identical either way, and only the count differs.
 *
 * ## Re-running
 *
 * Nothing here detects that a file has been imported before, exactly as with
 * the client import: a second file covering a later period is indistinguishable
 * from the same file uploaded twice. Running it twice creates a second set of
 * sales and doubles the debt. `dryRun` exists so that can be checked first, and
 * `sales_orders.imported_at` marks them so a bad batch can be found and deleted.
 */
export async function importSales(
  file: Buffer,
  userId: string,
  options: { dryRun: boolean },
): Promise<SalesImportReport> {
  const sheet = await readSheet(file);
  const { rows, failures } = extractRows(sheet);

  return withTransaction(async (tx) => {
    // Locked: a concurrent import or a counter creating a client must not land
    // between the read and the writes below.
    const existingClients = await tx.query<{ id: string; name: string }>(
      `SELECT id, name FROM customers WHERE deleted_at IS NULL FOR UPDATE`,
    );
    const existingItems = await tx.query<{ id: string; name: string }>(
      `SELECT id, name FROM products WHERE deleted_at IS NULL FOR UPDATE`,
    );

    const clients: Resolver<string> = { byKey: new Map(), created: [] };
    for (const row of existingClients.rows) {
      if (!clients.byKey.has(nameKey(row.name))) clients.byKey.set(nameKey(row.name), row.id);
    }

    const items: Resolver<string> = { byKey: new Map(), created: [] };
    for (const row of existingItems.rows) {
      if (!items.byKey.has(itemKey(row.name))) items.byKey.set(itemKey(row.name), row.id);
    }

    // Resolved lazily: a file whose items all exist should not leave an empty
    // "Импорт" category behind.
    let categoryId: string | undefined;
    const importCategory = async (): Promise<string> => {
      if (categoryId !== undefined) return categoryId;

      const found = await tx.query<{ id: string }>(
        `SELECT id FROM product_categories WHERE lower(name) = lower($1) LIMIT 1`,
        [IMPORT_CATEGORY],
      );
      categoryId =
        found.rows[0]?.id ??
        (
          await tx.query<{ id: string }>(
            `INSERT INTO product_categories (name) VALUES ($1) RETURNING id`,
            [IMPORT_CATEGORY],
          )
        ).rows[0]?.id ??
        '';
      return categoryId;
    };

    const warehouseId = await resolveWarehouseId(tx);

    // Group first, write second: an order needs all its lines before it is
    // worth creating, and the line numbers have to be contiguous.
    const grouped = new Map<
      string,
      { clientId: string; date: string; lines: { itemId: string; qty: number; price: number }[] }
    >();
    const reports: SalesImportRowReport[] = [...failures];
    let totalValue = 0;

    for (const { row, parsed } of rows) {
      const clientId = await resolveClient(tx, parsed.clientName, clients);
      const itemId = await resolveItem(tx, parsed.itemName, items, importCategory);

      const key = saleKey(clientId, parsed.date);
      const group = grouped.get(key) ?? { clientId, date: parsed.date, lines: [] };
      group.lines.push({ itemId, qty: parsed.qty, price: parsed.price });
      grouped.set(key, group);

      totalValue += parsed.qty * parsed.price;

      const warning = checkLineTotal(parsed);
      reports.push({
        row,
        date: parsed.date,
        clientName: parsed.clientName,
        itemName: parsed.itemName,
        outcome: 'imported',
        ...(warning !== undefined && { warning }),
      });
    }

    let linesImported = 0;

    for (const group of grouped.values()) {
      const order = await tx.query<{ id: string }>(
        // `imported_at` is what marks this as a sale that moved no stock. No
        // shipment is written, deliberately -- see the head of this file.
        `INSERT INTO sales_orders (customer_id, warehouse_id, status, order_date,
                                   created_by, confirmed_at, imported_at)
         VALUES ($1, $2, 'confirmed', $3, $4, now(), now())
         RETURNING id`,
        [group.clientId, warehouseId, group.date, userId],
      );
      const orderId = order.rows[0]?.id ?? '';

      for (const [index, line] of group.lines.entries()) {
        await tx.query(
          `INSERT INTO sales_order_lines (sales_order_id, line_number, product_id, quantity, unit_price)
           VALUES ($1, $2, $3, $4, $5)`,
          [orderId, index + 1, line.itemId, line.qty, line.price],
        );
        linesImported += 1;
      }
    }

    const report: SalesImportReport = {
      dryRun: options.dryRun,
      salesCreated: grouped.size,
      linesImported,
      skipped: failures.length,
      clientsCreated: clients.created,
      itemsCreated: items.created,
      totalValue,
      rows: reports.sort((a, b) => a.row - b.row),
    };

    if (options.dryRun) throw new DryRunComplete(report);

    await recordAudit(tx, {
      userId,
      action: 'import',
      entity: 'sale',
      entityId: null,
      summary:
        `Импорт продаж: ${report.salesCreated} продаж на ${formatMoney(report.totalValue)}, ` +
        `пропущено строк ${report.skipped}`,
      meta: importMeta({ ...report }),
    });

    return report;
  }).catch((err: unknown) => {
    if (err instanceof DryRunComplete) return err.report as SalesImportReport;
    throw err;
  });
}

/**
 * The counter's single warehouse. Duplicated from wholesaleService rather than
 * exported from it, to keep this module from pulling the whole counter in.
 */
async function resolveWarehouseId(tx: PoolClient): Promise<string> {
  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM warehouses WHERE is_active ORDER BY id LIMIT 1`,
  );
  if (existing.rows[0] !== undefined) return existing.rows[0].id;

  const created = await tx.query<{ id: string }>(
    `INSERT INTO warehouses (code, name) VALUES ('MAIN', 'Milliy Guruch MChJ') RETURNING id`,
  );
  return created.rows[0]?.id ?? '';
}

/* ── client payment history ───────────────────────────────────────────── */

/**
 * | Date | Client name | amount |
 *
 * The mirror of importSupplierPayments, with the money coming in instead of
 * going out. Creates **standalone** payments -- none is attached to a sale,
 * because the file does not say which sale any of them settled. They count
 * against the client's balance exactly as a payment taken at the counter does,
 * and the frontend's own allocation logic spreads them across the sales history
 * the same way.
 *
 * Clients are matched on name, and an unknown name becomes a new client with
 * the placeholder phone -- identical to the sales import, because a payment
 * file identifies its payers the same way a sales file does.
 */
export async function importClientPayments(
  file: Buffer,
  userId: string,
  options: { dryRun: boolean },
): Promise<ClientPaymentImportReport> {
  const sheet = await readSheet(file);
  const header = sheet[0];
  if (header === undefined) throw badRequest('Файл пустой');

  const { columns, missing } = mapClientPaymentHeaders(header);
  if (missing.length > 0) {
    throw badRequest(
      `В файле не найдены столбцы: ${missing.join(', ')}. Ожидаются: Date, Client name, amount.`,
    );
  }

  return withTransaction(async (tx) => {
    const existing = await tx.query<{ id: string; name: string }>(
      `SELECT id, name FROM customers WHERE deleted_at IS NULL FOR UPDATE`,
    );

    const clients: Resolver<string> = { byKey: new Map(), created: [] };
    for (const row of existing.rows) {
      if (!clients.byKey.has(nameKey(row.name))) clients.byKey.set(nameKey(row.name), row.id);
    }

    const report: ClientPaymentImportReport = {
      dryRun: options.dryRun,
      paymentsCreated: 0,
      imported: 0,
      skipped: 0,
      clientsCreated: [],
      totalValue: 0,
      rows: [],
    };

    for (let i = 1; i < sheet.length; i += 1) {
      const cells = sheet[i] ?? [];
      const row = i + 1;

      const rawDate = cells[columns.date as number];
      const clientName = String(cells[columns.clientName as number] ?? '').trim();

      if (
        (rawDate === null || rawDate === undefined || String(rawDate).trim() === '') &&
        clientName === ''
      ) {
        continue;
      }

      const fail = (error: string): void => {
        report.rows.push({
          row,
          date: typeof rawDate === 'string' ? rawDate : String(rawDate ?? ''),
          clientName,
          amount: 0,
          outcome: 'skipped',
          error,
        });
        report.skipped += 1;
      };

      const date = parseImportDate(rawDate);
      if (date === null) {
        fail('Дата не распознана (ожидается ГГГГ-ММ-ДД или ДД.ММ.ГГГГ)');
        continue;
      }
      if (clientName === '') {
        fail('Нет имени клиента');
        continue;
      }

      const amount = parseMoney(cells[columns.amount as number]);
      if (amount === null) {
        fail('Сумма не распознана как число');
        continue;
      }
      // customer_payments has CHECK (amount > 0). A zero payment is not an
      // event, and a negative one is a refund needing its own record.
      if (amount <= 0) {
        fail('Сумма должна быть больше нуля');
        continue;
      }

      const clientId = await resolveClient(tx, clientName, clients);

      await tx.query(
        `INSERT INTO customer_payments (customer_id, amount, paid_on, created_by, imported_at)
         VALUES ($1, $2, $3, $4, now())`,
        [clientId, amount, date, userId],
      );

      report.imported += 1;
      report.paymentsCreated += 1;
      report.totalValue += amount;
      report.rows.push({ row, date, clientName, amount, outcome: 'imported' });

      if (report.imported > MAX_ROWS) throw badRequest(`Слишком много строк (более ${MAX_ROWS}).`);
    }

    report.clientsCreated = clients.created;

    if (options.dryRun) throw new DryRunComplete(report);

    await recordAudit(tx, {
      userId,
      action: 'import',
      entity: 'client_payment',
      entityId: null,
      summary:
        `Импорт оплат клиентов: ${report.paymentsCreated} оплат на ${formatMoney(report.totalValue)}, ` +
        `пропущено строк ${report.skipped}`,
      meta: importMeta({ ...report }),
    });
    return report;
  }).catch((err: unknown) => {
    if (err instanceof DryRunComplete) return err.report as ClientPaymentImportReport;
    throw err;
  });
}
