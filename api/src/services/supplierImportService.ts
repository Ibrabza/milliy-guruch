/**
 * The three supplier imports: opening balances, delivery history, payment
 * history.
 *
 * ============================================================================
 * Imported deliveries do not move stock.
 * ============================================================================
 *
 * The same rule the sales import follows, and it matters more here. An
 * over-large sales import fails loudly -- stock cannot go negative. An
 * over-large *purchase* import has no such backstop: writing movements for
 * goods that arrived last year would silently inflate every balance in the
 * warehouse, and nobody would find out until somebody counted the shelves.
 *
 * So a delivery imported from a spreadsheet is a `goods_receipts` row with
 * lines and no movements. It shows in the deliveries list, it raises what the
 * supplier is owed, and it leaves the shelves alone.
 */

import { Readable } from 'node:stream';

import type { PoolClient } from 'pg';
import readXlsxFile from 'read-excel-file/node';

import { withTransaction } from '../db/pool.ts';
import { nameKey, parseMoney, parsePhone, phoneKey } from '../domain/clientImport.ts';
import { checkLineTotal, itemKey, parseImportDate, parseQuantity } from '../domain/salesImport.ts';
import {
  mapBalanceHeaders,
  mapPaymentHeaders,
  mapSupplyHeaders,
  matchSupplier,
  renameNotice,
  type SupplierImportReport,
  type SupplierImportRowReport,
} from '../domain/supplierImport.ts';
import { formatMoney } from '../domain/audit.ts';
import { badRequest } from '../errors.ts';
import { importMeta, recordAudit } from './audit.ts';

const MAX_ROWS = 20_000;
const IMPORT_CATEGORY = 'Импорт';

/* ── shared plumbing ──────────────────────────────────────────────────── */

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

function requireHeader(sheet: unknown[][]): unknown[] {
  const header = sheet[0];
  if (header === undefined) throw badRequest('Файл пустой');
  return header;
}

function rejectMissing(missing: readonly string[], expected: string): void {
  if (missing.length > 0) {
    throw badRequest(`В файле не найдены столбцы: ${missing.join(', ')}. Ожидаются: ${expected}.`);
  }
}

/** Carries a finished dry run out through withTransaction's rollback. */
class DryRunComplete extends Error {
  readonly report: SupplierImportReport;

  constructor(report: SupplierImportReport) {
    super('dry run complete');
    this.name = 'DryRunComplete';
    this.report = report;
  }
}

function unwrapDryRun(err: unknown): SupplierImportReport {
  if (err instanceof DryRunComplete) return err.report;
  throw err;
}

/**
 * Every supplier, indexed both ways, locked for the transaction.
 *
 * Read once rather than per row: a five-hundred-row file would otherwise be a
 * thousand round trips. Locked so a concurrent import cannot land between the
 * read and the writes.
 */
interface SupplierIndex {
  byPhone: Map<string, string>;
  byName: Map<string, string>;
  names: Map<string, string>;
  created: string[];
  updated: Set<string>;
}

async function loadSuppliers(tx: PoolClient): Promise<SupplierIndex> {
  const { rows } = await tx.query<{ id: string; name: string; phone: string | null }>(
    `SELECT id, name, phone FROM suppliers WHERE deleted_at IS NULL FOR UPDATE`,
  );

  const index: SupplierIndex = {
    byPhone: new Map(),
    byName: new Map(),
    names: new Map(),
    created: [],
    updated: new Set(),
  };

  for (const row of rows) {
    const pkey = phoneKey(row.phone ?? '');
    // First writer wins, so a duplicate key resolves the same way on every run.
    if (pkey !== '' && !index.byPhone.has(pkey)) index.byPhone.set(pkey, row.id);
    const nkey = nameKey(row.name);
    if (!index.byName.has(nkey)) index.byName.set(nkey, row.id);
    index.names.set(row.id, row.name);
  }

  return index;
}

async function createSupplier(
  tx: PoolClient,
  name: string,
  phone: string,
  index: SupplierIndex,
): Promise<string> {
  const code = await tx.query<{ value: string }>(
    `SELECT to_char(nextval('wholesale_supplier_code_seq'), 'FM000000') AS value`,
  );

  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO suppliers (code, name, phone) VALUES ($1, $2, $3) RETURNING id`,
    [`SUP-${code.rows[0]?.value ?? '000000'}`, name, phone],
  );

  const id = inserted.rows[0]?.id ?? '';
  const pkey = phoneKey(phone);
  // Registered immediately, so a file naming the same supplier twice adds to
  // the row the first occurrence created rather than inserting them again.
  if (pkey !== '') index.byPhone.set(pkey, id);
  index.byName.set(nameKey(name), id);
  index.names.set(id, name);
  index.created.push(name);
  return id;
}

/**
 * Resolve the supplier a row names, creating one if the phone is unknown.
 *
 * The whole of the matching rule lives in `matchSupplier`; this is the part
 * that writes. Note what it does with a phone that matched under a different
 * name: it adds to the existing supplier and *keeps the existing name*. The
 * system's name is newer than the spreadsheet's.
 */
async function resolveSupplier(
  tx: PoolClient,
  name: string,
  phone: string,
  index: SupplierIndex,
): Promise<{ id: string; notice: string | undefined }> {
  const match = matchSupplier(phoneKey(phone), nameKey(name), index.byPhone, index.byName);

  if (match.kind === 'none') {
    return { id: await createSupplier(tx, name, phone, index), notice: undefined };
  }

  index.updated.add(match.id);

  // Fill in a phone we did not have; never overwrite one we did.
  if (match.kind === 'name' && phone.trim() !== '') {
    await tx.query(
      `UPDATE suppliers SET phone = COALESCE(NULLIF(phone, ''), $2) WHERE id = $1`,
      [match.id, phone],
    );
    const pkey = phoneKey(phone);
    if (pkey !== '' && !index.byPhone.has(pkey)) index.byPhone.set(pkey, match.id);
  }

  return {
    id: match.id,
    notice:
      match.kind === 'phone'
        ? renameNotice(index.names.get(match.id) ?? '', name)
        : undefined,
  };
}

/** One line for the audit log, the same shape for all three supplier files. */
function importSummary(label: string, report: SupplierImportReport): string {
  return (
    `${label}: строк ${report.imported} на ${formatMoney(report.totalValue)}, ` +
    `новых поставщиков ${report.suppliersCreated.length}, пропущено ${report.skipped}`
  );
}

function emptyReport(dryRun: boolean): SupplierImportReport {
  return {
    dryRun,
    suppliersCreated: [],
    suppliersUpdated: 0,
    imported: 0,
    skipped: 0,
    documentsCreated: 0,
    itemsCreated: [],
    totalValue: 0,
    rows: [],
  };
}

/* ── 1. opening balances ──────────────────────────────────────────────── */

/**
 * | Name | phone number | loan of user | paid | total amount of trade |
 *
 * Adds to whatever the supplier already carries, exactly as the client import
 * does — so running it twice doubles the figures, and `dryRun` exists to check
 * before that happens.
 */
export async function importSupplierBalances(
  file: Buffer,
  userId: string,
  options: { dryRun: boolean },
): Promise<SupplierImportReport> {
  const sheet = await readSheet(file);
  const header = requireHeader(sheet);
  const { columns, missing } = mapBalanceHeaders(header);
  rejectMissing(missing, 'Name, phone number, loan, paid, total amount of trade');

  return withTransaction(async (tx) => {
    const index = await loadSuppliers(tx);
    const report = emptyReport(options.dryRun);

    for (let i = 1; i < sheet.length; i += 1) {
      const cells = sheet[i] ?? [];
      const row = i + 1;

      const name = String(cells[columns.name as number] ?? '').trim();
      const phone = parsePhone(cells[columns.phone as number]);

      if (name === '' && phone === '') continue;

      const fail = (error: string): void => {
        report.rows.push({ row, supplierName: name, detail: phone, outcome: 'skipped', error });
        report.skipped += 1;
      };

      if (name === '') {
        fail('Нет названия поставщика');
        continue;
      }

      const paid = parseMoney(cells[columns.paid as number]);
      const tradeTotal = parseMoney(cells[columns.tradeTotal as number]);
      const statedLoan =
        columns.loan === undefined ? undefined : parseMoney(cells[columns.loan]);

      if (paid === null || tradeTotal === null || statedLoan === null) {
        fail('Сумма не распознана как число');
        continue;
      }
      if (paid < 0 || tradeTotal < 0) {
        fail('Отрицательная сумма');
        continue;
      }

      const { id, notice } = await resolveSupplier(tx, name, phone, index);
      const wasCreated = index.created.includes(name) && !index.updated.has(id);

      await tx.query(
        `UPDATE suppliers
            SET opening_trade_total = opening_trade_total + $2,
                opening_paid        = opening_paid + $3
          WHERE id = $1`,
        [id, tradeTotal, paid],
      );

      // The stated debt is checked against the other two rather than stored --
      // the same reasoning as the client import: three numbers where two will
      // do is one number that can disagree.
      const derived = tradeTotal - paid;
      const mismatch =
        statedLoan !== undefined && Math.abs(derived - statedLoan) > 1
          ? `Долг в файле (${statedLoan}) не сходится с ${tradeTotal} − ${paid} = ${derived}.`
          : undefined;

      const warning = [notice, mismatch].filter(Boolean).join(' ') || undefined;

      report.imported += 1;
      report.totalValue += tradeTotal;
      report.rows.push({
        row,
        supplierName: name,
        detail: phone,
        outcome: wasCreated ? 'created' : 'updated',
        ...(warning !== undefined && { warning }),
      });

      if (report.imported > MAX_ROWS) throw badRequest(`Слишком много строк (более ${MAX_ROWS}).`);
    }

    report.suppliersCreated = index.created;
    report.suppliersUpdated = index.updated.size;

    if (options.dryRun) throw new DryRunComplete(report);

    await recordAudit(tx, {
      userId,
      action: 'import',
      entity: 'supplier',
      entityId: null,
      summary: importSummary('Импорт остатков поставщиков', report),
      meta: importMeta({ ...report }),
    });
    return report;
  }).catch(unwrapDryRun);
}

/* ── 2. delivery history ──────────────────────────────────────────────── */

/**
 * | Date | Supplier name | item | amount | price per unit | total price |
 *
 * Rows sharing a supplier and a date become one delivery document, the same
 * grouping the sales import uses. Writes no stock movements — see the head of
 * this file.
 */
export async function importSupplies(
  file: Buffer,
  userId: string,
  options: { dryRun: boolean },
): Promise<SupplierImportReport> {
  const sheet = await readSheet(file);
  const header = requireHeader(sheet);
  const { columns, missing } = mapSupplyHeaders(header);
  rejectMissing(missing, 'Date, Supplier name, item, amount, price per unit, total price');

  return withTransaction(async (tx) => {
    const index = await loadSuppliers(tx);
    const report = emptyReport(options.dryRun);

    const existingItems = await tx.query<{ id: string; name: string }>(
      `SELECT id, name FROM products WHERE deleted_at IS NULL FOR UPDATE`,
    );
    const itemsByKey = new Map<string, string>();
    for (const item of existingItems.rows) {
      if (!itemsByKey.has(itemKey(item.name))) itemsByKey.set(itemKey(item.name), item.id);
    }

    const warehouseId = await resolveWarehouseId(tx);
    const importCategory = lazyCategory(tx);

    const grouped = new Map<
      string,
      { supplierId: string; date: string; lines: { itemId: string; qty: number; price: number }[] }
    >();

    for (let i = 1; i < sheet.length; i += 1) {
      const cells = sheet[i] ?? [];
      const row = i + 1;

      const rawDate = cells[columns.date as number];
      const supplierName = String(cells[columns.supplierName as number] ?? '').trim();
      const itemName = String(cells[columns.itemName as number] ?? '').trim();

      if (
        (rawDate === null || rawDate === undefined || String(rawDate).trim() === '') &&
        supplierName === '' &&
        itemName === ''
      ) {
        continue;
      }

      const fail = (error: string): void => {
        report.rows.push({ row, supplierName, detail: itemName, outcome: 'skipped', error });
        report.skipped += 1;
      };

      const date = parseImportDate(rawDate);
      if (date === null) {
        fail('Дата не распознана (ожидается ГГГГ-ММ-ДД или ДД.ММ.ГГГГ)');
        continue;
      }
      if (supplierName === '') {
        fail('Нет названия поставщика');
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
      if (price === null || price < 0) {
        fail('Цена не распознана как число');
        continue;
      }

      const statedTotal =
        columns.total === undefined ? undefined : parseMoney(cells[columns.total]);
      if (statedTotal === null) {
        fail('Сумма не распознана как число');
        continue;
      }

      // A supply file carries no phone column, so every match here is by name.
      const { id: supplierId } = await resolveSupplier(tx, supplierName, '', index);
      const itemId = await resolveItem(tx, itemName, itemsByKey, report, importCategory);

      const key = `${supplierId}|${date}`;
      const group = grouped.get(key) ?? { supplierId, date, lines: [] };
      group.lines.push({ itemId, qty, price });
      grouped.set(key, group);

      const warning = checkLineTotal({
        date,
        clientName: supplierName,
        itemName,
        qty,
        price,
        statedTotal,
      });

      report.imported += 1;
      report.totalValue += qty * price;
      report.rows.push({
        row,
        supplierName,
        detail: itemName,
        outcome: 'imported',
        ...(warning !== undefined && { warning }),
      });

      if (report.imported > MAX_ROWS) throw badRequest(`Слишком много строк (более ${MAX_ROWS}).`);
    }

    for (const group of grouped.values()) {
      const receipt = await tx.query<{ id: string }>(
        // Posted, so it appears in the deliveries list, and `imported_at` so it
        // is identifiable. No stock movements are written for it.
        `INSERT INTO goods_receipts (supplier_id, warehouse_id, status, received_at,
                                     created_by, posted_by, posted_at, imported_at)
         VALUES ($1, $2, 'posted', $3, $4, $4, now(), now())
         RETURNING id`,
        [group.supplierId, warehouseId, group.date, userId],
      );
      const receiptId = receipt.rows[0]?.id ?? '';

      for (const [lineIndex, line] of group.lines.entries()) {
        await tx.query(
          `INSERT INTO goods_receipt_lines (goods_receipt_id, line_number, product_id, quantity, unit_cost)
           VALUES ($1, $2, $3, $4, $5)`,
          [receiptId, lineIndex + 1, line.itemId, line.qty, line.price],
        );
      }

      report.documentsCreated += 1;
    }

    report.suppliersCreated = index.created;
    report.suppliersUpdated = index.updated.size;

    if (options.dryRun) throw new DryRunComplete(report);

    await recordAudit(tx, {
      userId,
      action: 'import',
      entity: 'income',
      entityId: null,
      summary: importSummary('Импорт поступлений', report),
      meta: importMeta({ ...report }),
    });
    return report;
  }).catch(unwrapDryRun);
}

/* ── 3. payment history ───────────────────────────────────────────────── */

/**
 * | Date | Supplier name | amount |
 *
 * Standalone payments -- none is attached to a delivery, because the file does
 * not say which delivery any of them settled. They count towards the supplier's
 * paid total exactly as a payment recorded here does.
 */
export async function importSupplierPayments(
  file: Buffer,
  userId: string,
  options: { dryRun: boolean },
): Promise<SupplierImportReport> {
  const sheet = await readSheet(file);
  const header = requireHeader(sheet);
  const { columns, missing } = mapPaymentHeaders(header);
  rejectMissing(missing, 'Date, Supplier name, amount');

  return withTransaction(async (tx) => {
    const index = await loadSuppliers(tx);
    const report = emptyReport(options.dryRun);

    for (let i = 1; i < sheet.length; i += 1) {
      const cells = sheet[i] ?? [];
      const row = i + 1;

      const rawDate = cells[columns.date as number];
      const supplierName = String(cells[columns.supplierName as number] ?? '').trim();

      if (
        (rawDate === null || rawDate === undefined || String(rawDate).trim() === '') &&
        supplierName === ''
      ) {
        continue;
      }

      const fail = (error: string): void => {
        report.rows.push({ row, supplierName, detail: '', outcome: 'skipped', error });
        report.skipped += 1;
      };

      const date = parseImportDate(rawDate);
      if (date === null) {
        fail('Дата не распознана (ожидается ГГГГ-ММ-ДД или ДД.ММ.ГГГГ)');
        continue;
      }
      if (supplierName === '') {
        fail('Нет названия поставщика');
        continue;
      }

      const amount = parseMoney(cells[columns.amount as number]);
      if (amount === null) {
        fail('Сумма не распознана как число');
        continue;
      }
      // The column has CHECK (amount > 0): a zero payment is not an event, and
      // a negative one is a refund needing its own record rather than a sign.
      if (amount <= 0) {
        fail('Сумма должна быть больше нуля');
        continue;
      }

      const { id: supplierId } = await resolveSupplier(tx, supplierName, '', index);

      await tx.query(
        `INSERT INTO supplier_payments (supplier_id, amount, paid_on, created_by, imported_at)
         VALUES ($1, $2, $3, $4, now())`,
        [supplierId, amount, date, userId],
      );

      report.imported += 1;
      report.documentsCreated += 1;
      report.totalValue += amount;
      report.rows.push({ row, supplierName, detail: String(amount), outcome: 'imported' });

      if (report.imported > MAX_ROWS) throw badRequest(`Слишком много строк (более ${MAX_ROWS}).`);
    }

    report.suppliersCreated = index.created;
    report.suppliersUpdated = index.updated.size;

    if (options.dryRun) throw new DryRunComplete(report);

    await recordAudit(tx, {
      userId,
      action: 'import',
      entity: 'supplier_payment',
      entityId: null,
      summary: importSummary('Импорт оплат поставщикам', report),
      meta: importMeta({ ...report }),
    });
    return report;
  }).catch(unwrapDryRun);
}

/* ── helpers shared by the supply import ──────────────────────────────── */

function lazyCategory(tx: PoolClient): () => Promise<string> {
  let id: string | undefined;

  return async () => {
    if (id !== undefined) return id;

    const found = await tx.query<{ id: string }>(
      `SELECT id FROM product_categories WHERE lower(name) = lower($1) LIMIT 1`,
      [IMPORT_CATEGORY],
    );
    id =
      found.rows[0]?.id ??
      (
        await tx.query<{ id: string }>(
          `INSERT INTO product_categories (name) VALUES ($1) RETURNING id`,
          [IMPORT_CATEGORY],
        )
      ).rows[0]?.id ??
      '';
    return id;
  };
}

async function resolveItem(
  tx: PoolClient,
  name: string,
  byKey: Map<string, string>,
  report: SupplierImportReport,
  categoryId: () => Promise<string>,
): Promise<string> {
  const key = itemKey(name);
  const existing = byKey.get(key);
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
  byKey.set(key, id);
  report.itemsCreated.push(name);
  return id;
}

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
