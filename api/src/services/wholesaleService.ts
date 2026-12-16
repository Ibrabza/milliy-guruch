/**
 * The wholesale counter's business logic.
 *
 * Every screen in the app is served from here. The mapping onto the full schema
 * is documented in src/domain/wholesale.ts; what matters in this file is the
 * rule it never breaks: quantities move only by posting a document and calling
 * stockService inside a transaction. Nothing here writes stock_movements or
 * stock_balances itself.
 */

import { Decimal } from 'decimal.js';
import type { PoolClient } from 'pg';

import { query, withTransaction } from '../db/pool.ts';
import {
  toDisplayUnit,
  toIsoDate,
  toNumber,
  UNIT_TO_DB,
  type Client,
  type Income,
  type Item,
  type ItemType,
  type Payment,
  type Sale,
  type Snapshot,
  type Supplier,
  type SupplierBalance,
  type SupplierPayment,
} from '../domain/wholesale.ts';
import { formatMoney } from '../domain/audit.ts';
import { clientBalanceOf, type ClientBalance } from '../domain/clientBalance.ts';
import { formatSaleMessage } from '../domain/saleNotification.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { getSettings } from './settingsService.ts';
import type {
  CreateClientInput,
  CreateIncomeInput,
  CreateItemInput,
  CreateItemTypeInput,
  CreatePaymentInput,
  CreateSaleInput,
  CreateSupplierInput,
  CreateSupplierPaymentInput,
  UpdateClientInput,
  UpdateIncomeInput,
  UpdateItemInput,
  UpdateItemTypeInput,
  UpdatePaymentInput,
  UpdateSaleInput,
  UpdateSupplierInput,
  UpdateSupplierPaymentInput,
} from '../schemas/wholesale.ts';
import { deletedVerb, nameOf, recordAudit } from './audit.ts';
import { deleteOrSoftDeleteIn, type DeleteOutcome } from './deletion.ts';
import { sendMessage } from './telegram.ts';
import { isPgError, translateDeleteRestriction, UNIQUE_VIOLATION } from './pgErrors.ts';
import { InsufficientStockError, UnknownProductError } from './stockErrors.ts';
import {
  getStockLevel,
  recordAdjustment,
  recordReceipt,
  recordShipment,
} from './stockService.ts';

/**
 * The stock service raises typed domain errors rather than HTTP ones, on the
 * grounds that whatever exposes it decides the status. This is that decision.
 *
 * Insufficient stock is a 409: the request was well formed and the caller is
 * allowed to make it — the world simply is not in a state where it can succeed,
 * and it may well succeed after the next delivery.
 */
function translateStockError(cause: unknown): never {
  if (cause instanceof InsufficientStockError) {
    throw conflict(
      `Недостаточно товара на складе: запрошено ${cause.requested}, доступно ${cause.available}`,
      'items',
    );
  }
  if (cause instanceof UnknownProductError) {
    throw notFound('Товар не найден');
  }
  throw cause;
}

/**
 * The single row a RETURNING clause is guaranteed to produce.
 *
 * `noUncheckedIndexedAccess` types `rows[0]` as possibly undefined, which for
 * an INSERT ... RETURNING it never is. This says so once, and fails loudly
 * rather than silently if a query is ever changed to return nothing.
 */
function first<T>(rows: T[], what: string): T {
  const row = rows[0];
  if (row === undefined) throw new Error(`Ожидалась строка результата: ${what}`);
  return row;
}

/**
 * What a sale comes to, for the audit summary. Decimal rather than a float sum:
 * 0.1 kg at 3 сум ten times must say 3, not 2.9999999999999996.
 */
function saleTotal(items: { qty: number; price: number }[]): string {
  return items
    .reduce((sum, line) => sum.plus(new Decimal(line.qty).times(line.price)), new Decimal(0))
    .toString();
}

/* ── defaults ─────────────────────────────────────────────────────────────
   The counter's screens capture no warehouse and no supplier: there is one
   base and goods simply arrive. The schema requires both on every document, so
   they are resolved once and reused. Created on first use rather than seeded by
   a migration, so an installation that already has real warehouses keeps them.
   ───────────────────────────────────────────────────────────────────────── */

async function resolveWarehouseId(tx: PoolClient): Promise<string> {
  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM warehouses WHERE is_active ORDER BY id LIMIT 1`,
  );
  if (existing.rows.length > 0) return first(existing.rows, 'warehouse').id;

  const created = await tx.query<{ id: string }>(
    `INSERT INTO warehouses (code, name) VALUES ('MAIN', 'Milliy Guruch MChJ') RETURNING id`,
  );
  return first(created.rows, 'warehouse').id;
}

async function resolveSupplierId(tx: PoolClient): Promise<string> {
  const existing = await tx.query<{ id: string }>(
    `SELECT id FROM suppliers WHERE is_active ORDER BY id LIMIT 1`,
  );
  if (existing.rows.length > 0) return first(existing.rows, 'supplier').id;

  const created = await tx.query<{ id: string }>(
    `INSERT INTO suppliers (code, name) VALUES ('DEFAULT', 'Поставщик') RETURNING id`,
  );
  return first(created.rows, 'supplier').id;
}

/**
 * `products.sku` and `customers.code` are NOT NULL and unique, and neither
 * screen asks for one. Derived from the identity the row just got, which is
 * unique by construction and readable on a printed document.
 */
async function nextSku(tx: PoolClient): Promise<string> {
  const { rows } = await tx.query<{ value: string }>(
    `SELECT to_char(nextval('wholesale_sku_seq'), 'FM000000') AS value`,
  );
  return `ART-${first(rows, 'sku').value}`;
}

async function nextCustomerCode(tx: PoolClient): Promise<string> {
  const { rows } = await tx.query<{ value: string }>(
    `SELECT to_char(nextval('wholesale_customer_code_seq'), 'FM000000') AS value`,
  );
  return `CL-${first(rows, 'customer code').value}`;
}

async function nextSupplierCode(tx: PoolClient): Promise<string> {
  const { rows } = await tx.query<{ value: string }>(
    `SELECT to_char(nextval('wholesale_supplier_code_seq'), 'FM000000') AS value`,
  );
  return `SUP-${first(rows, 'supplier code').value}`;
}

/**
 * Resolve the supplier a delivery names, or fall back to the default one.
 *
 * The fallback is what every delivery got before these screens captured a
 * supplier, and it stays so that a caller which sends nothing keeps working.
 * A supplier that was named and does not exist is a 400, not a silent fallback:
 * quietly booking someone else's delivery against the default supplier is the
 * kind of wrong answer nobody notices until the balances are reconciled.
 */
async function resolveIncomeSupplier(
  tx: PoolClient,
  supplierId: string | undefined,
): Promise<string> {
  if (supplierId === undefined) return resolveSupplierId(tx);

  const { rowCount } = await tx.query(
    `SELECT 1 FROM suppliers WHERE id = $1 AND deleted_at IS NULL`,
    [supplierId],
  );
  if (rowCount === 0) throw badRequest('Поставщик не найден');

  return supplierId;
}

/* ── reads ────────────────────────────────────────────────────────────── */

const ITEM_SELECT = `
  SELECT p.id,
         p.name,
         p.category_id,
         p.unit_of_measure,
         p.base_price,
         p.reorder_point,
         COALESCE(SUM(b.quantity), 0) AS quantity
    FROM products p
    LEFT JOIN stock_balances b ON b.product_id = p.id
   WHERE p.deleted_at IS NULL
   GROUP BY p.id
   ORDER BY lower(p.name)
`;

interface ItemRow {
  id: string;
  name: string;
  category_id: string;
  unit_of_measure: string;
  base_price: string;
  reorder_point: string;
  quantity: string;
}

function toItem(row: ItemRow): Item {
  return {
    id: row.id,
    name: row.name,
    typeId: row.category_id,
    unit: toDisplayUnit(row.unit_of_measure),
    quantity: toNumber(row.quantity),
    minQty: toNumber(row.reorder_point),
    price: toNumber(row.base_price),
  };
}

/**
 * The whole dataset in one read.
 *
 * Six queries rather than one join: the client wants six independent lists, and
 * joining them would multiply rows out only for the caller to unpick again. At
 * this scale — one wholesaler's catalogue — the round trips cost less than the
 * fan-out would.
 */
export async function snapshot(): Promise<Snapshot> {
  const [types, items, incomes, clients, sales, payments, suppliers, supplierPayments, settings] =
    await Promise.all([
      listItemTypes(),
      listItems(),
      listIncomes(),
      listClients(),
      listSales(),
      listPayments(),
      listSuppliers(),
      listSupplierPayments(),
      // The same call `GET /api/settings` makes, so the two cannot disagree.
      getSettings(),
    ]);
  return {
    itemTypes: types,
    items,
    incomes,
    clients,
    sales,
    payments,
    suppliers,
    supplierPayments,
    settings,
  };
}

export async function listItemTypes(): Promise<ItemType[]> {
  const { rows } = await query<{ id: string; name: string }>(
    `SELECT id, name FROM product_categories ORDER BY lower(name)`,
  );
  return rows;
}

export async function listItems(): Promise<Item[]> {
  const { rows } = await query<ItemRow>(ITEM_SELECT);
  return rows.map(toItem);
}

/**
 * Deliveries, newest first. Only posted receipts count — a draft has not put
 * anything on the shelf, so showing it in the history would explain a stock
 * level that does not exist.
 */
export async function listIncomes(): Promise<Income[]> {
  const { rows } = await query<{
    id: string;
    product_id: string;
    supplier_id: string;
    quantity: string;
    unit_cost: string;
    paid_at_income: string;
    received_at: Date;
  }>(
    // voided_at IS NULL: a delivery a root user withdrew has had its stock
    // reversed by a compensating adjustment, so listing it would explain a
    // stock level that no longer exists. The row and its movements stay --
    // see migrations/0016_root_permission.sql.
    //
    // paid_at_income attributes the receipt's payment to its *first surviving
    // line*. The counter writes one line per receipt, so in practice that line
    // is the delivery and the figure is simply what was paid for it. The
    // attribution matters only for a multi-line receipt raised elsewhere, where
    // repeating the receipt total on every line would make a client that sums
    // this column overstate what has been paid. Nothing computes a balance from
    // it either way -- supplierBalances sums supplier_payments directly.
    `SELECT l.id, l.product_id, r.supplier_id, l.quantity, l.unit_cost,
            COALESCE(r.received_at, r.posted_at, r.created_at) AS received_at,
            CASE WHEN l.id = (SELECT MIN(l2.id)
                                FROM goods_receipt_lines l2
                               WHERE l2.goods_receipt_id = r.id AND l2.voided_at IS NULL)
                 THEN COALESCE((SELECT SUM(p.amount) FROM supplier_payments p
                                 WHERE p.goods_receipt_id = r.id), 0)
                 ELSE 0
            END AS paid_at_income
       FROM goods_receipt_lines l
       JOIN goods_receipts r ON r.id = l.goods_receipt_id
      WHERE r.status = 'posted' AND l.voided_at IS NULL
      ORDER BY received_at DESC, l.id DESC`,
  );

  return rows.map((row) => ({
    id: row.id,
    itemId: row.product_id,
    qty: toNumber(row.quantity),
    price: toNumber(row.unit_cost),
    date: toIsoDate(row.received_at),
    supplierId: row.supplier_id,
    paidAtIncome: toNumber(row.paid_at_income),
  }));
}

export async function listSuppliers(): Promise<Supplier[]> {
  const { rows } = await query<{ id: string; name: string; phone: string | null }>(
    `SELECT id, name, phone
       FROM suppliers
      WHERE deleted_at IS NULL
      ORDER BY lower(name)`,
  );
  return rows.map((row) => ({ id: row.id, name: row.name, phone: row.phone ?? '' }));
}

/**
 * Standalone payments to suppliers only.
 *
 * A payment carrying a `goods_receipt_id` was handed over when the goods
 * arrived and is already reported as that delivery's `paidAtIncome`; listing it
 * here as well would double it in every total a client computes. Exactly the
 * rule listPayments follows on the customer side.
 */
export async function listSupplierPayments(): Promise<SupplierPayment[]> {
  const { rows } = await query<{
    id: string;
    supplier_id: string;
    amount: string;
    paid_on: Date;
  }>(
    `SELECT id, supplier_id, amount, paid_on
       FROM supplier_payments
      WHERE goods_receipt_id IS NULL
      ORDER BY paid_on DESC, id DESC`,
  );

  return rows.map((row) => ({
    id: row.id,
    supplierId: row.supplier_id,
    amount: toNumber(row.amount),
    date: toIsoDate(row.paid_on),
  }));
}

export async function listClients(): Promise<Client[]> {
  const { rows } = await query<{
    id: string;
    name: string;
    phone: string | null;
    opening_trade_total: string;
    opening_paid: string;
  }>(
    `SELECT id, name, phone, opening_trade_total, opening_paid
       FROM customers
      WHERE deleted_at IS NULL
      ORDER BY lower(name)`,
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    phone: row.phone ?? '',
    openingTradeTotal: toNumber(row.opening_trade_total),
    openingPaid: toNumber(row.opening_paid),
  }));
}

/**
 * Sales with their lines and what was paid at the till.
 *
 * The lines are aggregated into JSON in the database rather than fetched per
 * order, so a hundred sales is one query and not a hundred and one.
 */
export async function listSales(): Promise<Sale[]> {
  const { rows } = await query<{
    id: string;
    customer_id: string;
    order_date: Date;
    paid_at_sale: string;
    items: { itemId: string; qty: string; price: string }[] | null;
  }>(
    `SELECT o.id,
            o.customer_id,
            o.order_date,
            COALESCE((SELECT SUM(p.amount)
                        FROM customer_payments p
                       WHERE p.sales_order_id = o.id), 0) AS paid_at_sale,
            -- product_id is cast to text explicitly: json_build_object would
            -- otherwise emit a bigint as a JSON *number*, which is the one
            -- place an id could silently lose precision on its way out.
            (SELECT json_agg(json_build_object(
                      'itemId', l.product_id::text,
                      'qty',    l.quantity,
                      'price',  l.unit_price)
                    ORDER BY l.line_number)
               FROM sales_order_lines l
              WHERE l.sales_order_id = o.id) AS items
       FROM sales_orders o
      WHERE o.status <> 'cancelled'
      ORDER BY o.order_date DESC, o.id DESC`,
  );

  return rows.map((row) => ({
    id: row.id,
    clientId: row.customer_id,
    date: toIsoDate(row.order_date),
    paidAtSale: toNumber(row.paid_at_sale),
    items: (row.items ?? []).map((line) => ({
      itemId: line.itemId,
      qty: toNumber(line.qty),
      price: toNumber(line.price),
    })),
  }));
}

/**
 * Standalone payments only.
 *
 * A payment carrying a `sales_order_id` was taken at the till and is already
 * reported as that sale's `paidAtSale`; listing it here as well would double it
 * in every total the client computes.
 */
export async function listPayments(): Promise<Payment[]> {
  const { rows } = await query<{
    id: string;
    customer_id: string;
    amount: string;
    paid_on: Date;
  }>(
    `SELECT id, customer_id, amount, paid_on
       FROM customer_payments
      WHERE sales_order_id IS NULL
      ORDER BY paid_on DESC, id DESC`,
  );

  return rows.map((row) => ({
    id: row.id,
    clientId: row.customer_id,
    amount: toNumber(row.amount),
    date: toIsoDate(row.paid_on),
  }));
}

/* ── writes ───────────────────────────────────────────────────────────── */

export async function createItemType(
  input: CreateItemTypeInput,
  userId: string,
): Promise<ItemType> {
  return withTransaction(async (tx) => {
    const { rows } = await tx.query<ItemType>(
      `INSERT INTO product_categories (name) VALUES ($1) RETURNING id, name`,
      [input.name],
    );
    const created = first(rows, 'item type');
    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'item_type',
      entityId: created.id,
      summary: `Тип товара «${created.name}» создан`,
      after: created,
    });
    return created;
  });
}

/**
 * A new item starts empty: no stock, no threshold, no price. All three are
 * consequences of what happens to it later, so there is nothing to type in
 * here that would not immediately be a guess.
 */
export async function createItem(input: CreateItemInput, userId: string): Promise<Item> {
  return withTransaction(async (tx) => {
    const category = await tx.query(`SELECT 1 FROM product_categories WHERE id = $1`, [
      input.typeId,
    ]);
    if (category.rowCount === 0) {
      throw badRequest('Указанный тип товара не найден');
    }

    const sku = await nextSku(tx);
    const { rows } = await tx.query<ItemRow>(
      `INSERT INTO products (sku, name, category_id, unit_of_measure, base_price, reorder_point)
       VALUES ($1, $2, $3, $4, 0, 0)
       RETURNING id, name, category_id, unit_of_measure, base_price, reorder_point, 0 AS quantity`,
      [sku, input.name, input.typeId, UNIT_TO_DB[input.unit]],
    );
    const created = toItem(first(rows, 'item'));
    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'item',
      entityId: created.id,
      summary: `Товар «${created.name}» создан`,
      after: created,
    });
    return created;
  });
}

/**
 * A delivery: one goods receipt, created and posted in a single transaction.
 *
 * The counter has no draft stage — goods are entered when they are already on
 * the floor — so the document is written and posted together rather than left
 * open. Posting is what calls the ledger; the item's stock is never touched
 * directly, and its price is repointed at what this delivery cost.
 */
export async function createIncome(
  input: CreateIncomeInput,
  userId: string,
): Promise<{ income: Income; item: Item }> {
  return withTransaction(async (tx) => {
    const product = await tx.query<{ id: string }>(
      `SELECT id FROM products WHERE id = $1 AND deleted_at IS NULL`,
      [input.itemId],
    );
    if (product.rowCount === 0) throw notFound('Товар не найден');

    const warehouseId = await resolveWarehouseId(tx);
    const supplierId = await resolveIncomeSupplier(tx, input.supplierId);

    const receipt = await tx.query<{ id: string }>(
      `INSERT INTO goods_receipts (supplier_id, warehouse_id, status, received_at,
                                   created_by, posted_by, posted_at)
       VALUES ($1, $2, 'posted', $3, $4, $4, now())
       RETURNING id`,
      [supplierId, warehouseId, input.date, userId],
    );
    const receiptId = first(receipt.rows, 'goods receipt').id;

    const line = await tx.query<{ id: string }>(
      `INSERT INTO goods_receipt_lines (goods_receipt_id, line_number, product_id, quantity, unit_cost)
       VALUES ($1, 1, $2, $3, $4)
       RETURNING id`,
      [receiptId, input.itemId, input.qty, input.price],
    );
    const lineId = first(line.rows, 'receipt line').id;

    // The one path stock is allowed to move by.
    await recordReceipt(tx, {
      items: [
        { productId: input.itemId, quantity: input.qty, lineId, unitCost: input.price },
      ],
      warehouseId,
      userId,
      ref: { type: 'goods_receipt', id: receiptId },
    });

    // Money handed over on arrival points at the receipt it settles, so it
    // counts towards the supplier's balance and towards this delivery at once.
    // The mirror of what createSale does with paidAtSale.
    const paidAtIncome = input.paidAtIncome ?? 0;

    if (paidAtIncome > 0) {
      await tx.query(
        `INSERT INTO supplier_payments (supplier_id, goods_receipt_id, amount, paid_on, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [supplierId, receiptId, paidAtIncome, input.date, userId],
      );
    }

    // The newest delivery sets what the item is now worth per unit, which is
    // also what the next sale will be pre-filled with.
    const updated = await tx.query<ItemRow>(
      `UPDATE products p
          SET base_price = $2, default_cost = $2
        WHERE p.id = $1
        RETURNING p.id, p.name, p.category_id, p.unit_of_measure, p.base_price, p.reorder_point,
                  COALESCE((SELECT SUM(b.quantity) FROM stock_balances b
                             WHERE b.product_id = p.id), 0) AS quantity`,
      [input.itemId, input.price],
    );

    const income: Income = {
      id: lineId,
      itemId: input.itemId,
      qty: input.qty,
      price: input.price,
      date: input.date,
      supplierId,
      paidAtIncome,
    };
    const item = toItem(first(updated.rows, 'item'));

    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'income',
      entityId: lineId,
      summary: await incomeSummary(tx, `Поступление #${lineId}`, income, item.name),
      after: income,
    });

    return { income, item };
  });
}

/**
 * "Поступление #5: «Рис» 100 × 10 000 = 1 000 000 от «Рисовый двор»". The
 * supplier is read here rather than passed in because every caller has only
 * its id.
 */
async function incomeSummary(
  tx: PoolClient,
  head: string,
  income: Income,
  itemName: string,
): Promise<string> {
  const total = new Decimal(income.qty).times(income.price).toString();
  const supplier = await nameOf(tx, 'suppliers', income.supplierId);
  return (
    `${head}: «${itemName}» ${formatMoney(income.qty)} × ${formatMoney(income.price)} = ` +
    `${formatMoney(total)} от «${supplier}»`
  );
}

interface ClientRow {
  id: string;
  name: string;
  phone: string | null;
  opening_trade_total: string;
  opening_paid: string;
}

const CLIENT_RETURNING = 'id, name, phone, opening_trade_total, opening_paid';

function toClient(row: ClientRow): Client {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone ?? '',
    // Read back rather than hardcoded to 0. They are 0 by column default, and
    // a literal here would be a second statement of that fact -- one that
    // would quietly start lying if the default ever changed.
    openingTradeTotal: toNumber(row.opening_trade_total),
    openingPaid: toNumber(row.opening_paid),
  };
}

export async function createClient(input: CreateClientInput, userId: string): Promise<Client> {
  return withTransaction(async (tx) => {
    const code = await nextCustomerCode(tx);
    const { rows } = await tx.query<ClientRow>(
      `INSERT INTO customers (code, name, phone) VALUES ($1, $2, $3)
       RETURNING ${CLIENT_RETURNING}`,
      [code, input.name, input.phone],
    );
    const created = toClient(first(rows, 'client'));
    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'client',
      entityId: created.id,
      summary: `Клиент «${created.name}» создан`,
      after: created,
    });
    return created;
  });
}

/**
 * A sale: an order, a shipment against it, and whatever was handed over.
 *
 * All three in one transaction, so a sale either happened completely or not at
 * all. `recordShipment` validates against available stock, which is what makes
 * overselling a failed request rather than a negative balance — the constraint
 * on `stock_balances` would refuse it anyway.
 */
export async function createSale(
  input: CreateSaleInput,
  userId: string,
): Promise<{ sale: Sale; items: Item[] }> {
  const result = await withTransaction(async (tx) => {
    const customer = await tx.query<{ name: string }>(
      `SELECT name FROM customers WHERE id = $1 AND deleted_at IS NULL`,
      [input.clientId],
    );
    if (customer.rowCount === 0) throw notFound('Клиент не найден');

    const warehouseId = await resolveWarehouseId(tx);

    const order = await tx.query<{ id: string }>(
      `INSERT INTO sales_orders (customer_id, warehouse_id, status, order_date,
                                 created_by, confirmed_at)
       VALUES ($1, $2, 'confirmed', $3, $4, now())
       RETURNING id`,
      [input.clientId, warehouseId, input.date, userId],
    );
    const orderId = first(order.rows, 'sales order').id;

    const lineIds: string[] = [];
    for (const [index, line] of input.items.entries()) {
      const inserted = await tx.query<{ id: string }>(
        `INSERT INTO sales_order_lines (sales_order_id, line_number, product_id, quantity, unit_price)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [orderId, index + 1, line.itemId, line.qty, line.price],
      );
      lineIds.push(first(inserted.rows, 'order line').id);
    }

    const shipment = await tx.query<{ id: string }>(
      `INSERT INTO shipments (sales_order_id, warehouse_id, status, shipped_at,
                              created_by, posted_by, posted_at)
       VALUES ($1, $2, 'posted', $3, $4, $4, now())
       RETURNING id`,
      [orderId, warehouseId, input.date, userId],
    );
    const shipmentId = first(shipment.rows, 'shipment').id;

    for (const [index, line] of input.items.entries()) {
      await tx.query(
        // sales_order_id is denormalised onto the line and NOT NULL: the
        // composite foreign keys use it to prove the line, its order line and
        // its shipment all belong to the same order.
        `INSERT INTO shipment_lines (shipment_id, sales_order_id, sales_order_line_id,
                                     line_number, product_id, quantity, unit_price)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [shipmentId, orderId, lineIds[index], index + 1, line.itemId, line.qty, line.price],
      );
    }

    try {
      await recordShipment(tx, {
        items: input.items.map((line) => ({
          productId: line.itemId,
          quantity: line.qty,
          unitCost: line.price,
        })),
        warehouseId,
        userId,
        ref: { type: 'shipment', id: shipmentId },
      });
    } catch (cause) {
      translateStockError(cause);
    }

    // Money handed over at the till points at the order it settles, so it
    // counts towards the client's balance and towards this sale at once.
    if (input.paidAtSale > 0) {
      await tx.query(
        `INSERT INTO customer_payments (customer_id, sales_order_id, amount, paid_on, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [input.clientId, orderId, input.paidAtSale, input.date, userId],
      );
    }

    const touched = await tx.query<ItemRow>(
      `SELECT p.id, p.name, p.category_id, p.unit_of_measure, p.base_price, p.reorder_point,
              COALESCE(SUM(b.quantity), 0) AS quantity
         FROM products p
         LEFT JOIN stock_balances b ON b.product_id = p.id
        WHERE p.id = ANY($1::bigint[])
        GROUP BY p.id`,
      [input.items.map((line) => line.itemId)],
    );

    const sale: Sale = {
      id: orderId,
      clientId: input.clientId,
      date: input.date,
      paidAtSale: input.paidAtSale,
      items: input.items.map((line) => ({
        itemId: line.itemId,
        qty: line.qty,
        price: line.price,
      })),
    };
    const clientName = first(customer.rows, 'client').name;

    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'sale',
      entityId: orderId,
      summary: `Продажа #${orderId} клиенту «${clientName}» на ${formatMoney(saleTotal(sale.items))}`,
      after: sale,
    });

    return { sale, items: touched.rows.map(toItem), clientName };
  });

  /**
   * Notify *after* the commit, and never before it.
   *
   * Inside the transaction this would announce sales that then rolled back --
   * an oversell caught by the stock service is a failed request, and a group
   * chat that had already been told about it would be reporting goods that
   * never left the building. Out here the sale is a fact, so the message is
   * true when it is sent.
   *
   * Awaited rather than left floating. A fire-and-forget promise would return
   * the response a few milliseconds sooner and in exchange would lose every
   * rejection to an unhandled-rejection warning, and -- under the test runner --
   * would let the process exit mid-request. The cost is bounded: the transport
   * cannot throw and cannot take longer than its own timeout.
   */
  await notifySaleCreated(result.sale, result.items, result.clientName);

  return { sale: result.sale, items: result.items };
}

/**
 * What the client still owes across every sale, after this one.
 *
 * Derived here rather than taken from the frontend's calc.ts, which computes
 * the same figure for the screens. Two implementations is a real risk of
 * disagreement, and the one that matters is this one -- a number in a group
 * chat is read by people who are not looking at the app and cannot check it.
 *
 * Returns null rather than 0 on failure. The message omits the line entirely in
 * that case: "owes nothing" is a claim somebody might act on, and it must never
 * be something the notifier says because a query failed.
 */
async function clientOutstanding(clientId: string): Promise<ClientBalance | null> {
  try {
    const { rows } = await query<{
      opening_trade_total: string;
      opening_paid: string;
      sold: string;
      paid: string;
    }>(
      `SELECT c.opening_trade_total,
              c.opening_paid,
              COALESCE((SELECT SUM(l.line_total)
                          FROM sales_orders o
                          JOIN sales_order_lines l ON l.sales_order_id = o.id
                         WHERE o.customer_id = c.id AND o.status <> 'cancelled'), 0) AS sold,
              COALESCE((SELECT SUM(p.amount)
                          FROM customer_payments p
                         WHERE p.customer_id = c.id), 0) AS paid
         FROM customers c
        WHERE c.id = $1`,
      [clientId],
    );

    const row = rows[0];
    if (row === undefined) return null;

    return clientBalanceOf({
      openingTradeTotal: toNumber(row.opening_trade_total),
      openingPaid: toNumber(row.opening_paid),
      sold: toNumber(row.sold),
      paid: toNumber(row.paid),
    });
  } catch (err) {
    console.error('[telegram] could not compute client balance:', err);
    return null;
  }
}

/**
 * Announce a completed sale to the Telegram group.
 *
 * Wrapped in its own try/catch on top of the transport's. The transport
 * promises not to throw on a network failure; this guards the rest -- a lookup
 * that fails, an item id that resolves to nothing. The sale is committed and
 * the caller is owed their response either way.
 */
async function notifySaleCreated(sale: Sale, items: Item[], clientName: string): Promise<void> {
  try {
    const byId = new Map(items.map((item) => [item.id, item]));

    await sendMessage(
      formatSaleMessage({
        clientName,
        date: sale.date,
        lines: sale.items.map((line) => {
          const item = byId.get(line.itemId);
          return {
            // The item is always in `items` -- it was just read back in the
            // same transaction -- but a message naming "товар #7" is a better
            // outcome than a crash if that ever stops being true.
            name: item?.name ?? `товар #${line.itemId}`,
            unit: item?.unit ?? '',
            qty: line.qty,
            price: line.price,
          };
        }),
        paidAtSale: sale.paidAtSale,
        clientBalance: await clientOutstanding(sale.clientId),
      }),
    );
  } catch (err) {
    console.error('[telegram] sale notification failed:', err);
  }
}

export async function createPayment(
  input: CreatePaymentInput,
  userId: string,
): Promise<Payment> {
  return withTransaction(async (tx) => {
    const customer = await tx.query<{ name: string }>(
      `SELECT name FROM customers WHERE id = $1 AND deleted_at IS NULL`,
      [input.clientId],
    );
    if (customer.rowCount === 0) throw notFound('Клиент не найден');

    const { rows } = await tx.query<PaymentRow>(
      `INSERT INTO customer_payments (customer_id, amount, paid_on, created_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, customer_id, amount, paid_on`,
      [input.clientId, input.amount, input.date, userId],
    );

    const created = toPayment(first(rows, 'payment'));
    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'client_payment',
      entityId: created.id,
      summary: paymentSummary(created, first(customer.rows, 'client').name),
      after: created,
    });
    return created;
  });
}

interface PaymentRow {
  id: string;
  customer_id: string;
  amount: string;
  paid_on: Date;
}

function toPayment(row: PaymentRow): Payment {
  return {
    id: row.id,
    clientId: row.customer_id,
    amount: toNumber(row.amount),
    date: toIsoDate(row.paid_on),
  };
}

function paymentSummary(payment: Payment, clientName: string, verb = ''): string {
  return `Оплата #${payment.id} от клиента «${clientName}» на ${formatMoney(payment.amount)}${verb}`;
}

/* ── edits and deletions ──────────────────────────────────────────────────
   Everything below is reachable only with the root permission (requireRoot in
   src/routes/wholesaleRoutes.ts). That gate is the whole reason this section
   exists as a section: the counter's day job is to *add* to the ledger, and
   changing or removing something already recorded is a different act with
   different consequences, done by a different person.

   ## The one rule these all obey

   Stock never moves by editing history. `stock_movements` is append-only and
   defends itself with a trigger (0005), documents that have produced movements
   refuse to be deleted (0011), and both of those are correct: the goods really
   did move and the ledger really did say so.

   So a correction is a *new, opposing movement* on an inventory_adjustment --
   the document the schema provides for exactly this ("the sanctioned way to fix
   a bad posting in an append-only ledger", 0010). What changes about the
   original is only whether the counter still lists it:

     income  -> goods_receipt_lines.voided_at is set; the receipt stays posted
     sale    -> sales_orders.status becomes 'cancelled'; the shipment stays posted

   A reversal can therefore fail, and failing is right: withdrawing a delivery
   whose goods have already been sold would drive the balance negative, so it
   comes back as a 409 naming what is actually on the shelf.
   ───────────────────────────────────────────────────────────────────────── */

/**
 * Post one inventory_adjustment carrying the difference between what the ledger
 * says and what it should have said.
 *
 * `deltas` is signed and keyed by product: positive puts stock back (a sale was
 * removed), negative takes it away (a delivery was withdrawn). Zero entries are
 * dropped rather than written -- `inventory_adjustment_lines` has
 * CHECK (counted_quantity <> system_quantity) precisely because a line that
 * corrects nothing is noise in the audit trail.
 *
 * Both directions may appear in one call, and both then hang off the same
 * document: editing a sale from 10 kg of rice to 8 kg of rice and 3 of sugar is
 * one correction, not two, and the two movements should be readable as such.
 */
async function postCorrection(
  tx: PoolClient,
  args: {
    warehouseId: string;
    userId: string;
    reason: string;
    deltas: Map<string, Decimal>;
  },
): Promise<void> {
  let changes = [...args.deltas]
    .map(([productId, delta]) => ({ productId, delta }))
    .filter(({ delta }) => !delta.isZero());

  if (changes.length === 0) return;

  // A product deleted from the catalogue (deletion.ts retires it) is out of the
  // stock ledger: assertProductsExist refuses to move it. Stock coming *back*
  // to one -- deleting or shrinking a sale of an item that has since been
  // deleted -- has nowhere to go, and refusing would make the sale impossible
  // to delete at all (a bare 500 before this). So those lines are skipped: the
  // goods stay written off with the retired product, and the money side of the
  // correction (the client's debt) goes ahead. Stock *leaving* a retired
  // product is a different matter -- it would mean selling or withdrawing
  // something that no longer exists -- and is refused with a readable error.
  const retired = await tx.query<{ id: string; name: string }>(
    `SELECT id, name FROM products WHERE id = ANY($1::bigint[]) AND deleted_at IS NOT NULL`,
    [changes.map(({ productId }) => productId)],
  );
  if (retired.rows.length > 0) {
    const names = new Map(retired.rows.map((row) => [String(row.id), row.name]));
    for (const { productId, delta } of changes) {
      const name = names.get(productId);
      if (name !== undefined && delta.isNegative()) {
        throw conflict(`Товар «${name}» удалён, его остаток нельзя изменить`, 'items');
      }
    }
    changes = changes.filter(({ productId }) => !names.has(productId));
    if (changes.length === 0) return;
  }

  // The balance as it stands *now*, captured before anything moves: it is what
  // inventory_adjustment_lines.system_quantity means, and what makes the
  // variance on the document reproducible after later movements.
  const systems = new Map<string, Decimal>();
  for (const { productId } of changes) {
    const level = await getStockLevel(tx, { productId, warehouseId: args.warehouseId });
    systems.set(productId, new Decimal(level.quantity));
  }

  // Checked here rather than left to the outbound path so the message names the
  // shelf rather than a constraint. recordAdjustment re-checks under the row
  // lock regardless -- this is the readable error, not the safe one.
  for (const { productId, delta } of changes) {
    const system = systems.get(productId) ?? new Decimal(0);
    if (system.plus(delta).isNegative()) {
      throw conflict(
        `Недостаточно товара на складе для отмены: требуется ${delta.abs().toString()}, ` +
          `доступно ${system.toString()}`,
        'items',
      );
    }
  }

  const document = await tx.query<{ id: string }>(
    `INSERT INTO inventory_adjustments (warehouse_id, status, reason, counted_at,
                                        created_by, approved_by, posted_by, posted_at)
     VALUES ($1, 'posted', $2, now(), $3, $3, $3, now())
     RETURNING id`,
    [args.warehouseId, args.reason, args.userId],
  );
  const adjustmentId = first(document.rows, 'inventory adjustment').id;

  for (const [index, { productId, delta }] of changes.entries()) {
    const system = systems.get(productId) ?? new Decimal(0);
    await tx.query(
      `INSERT INTO inventory_adjustment_lines (inventory_adjustment_id, line_number,
                                               product_id, counted_quantity, system_quantity)
       VALUES ($1, $2, $3, $4, $5)`,
      [adjustmentId, index + 1, productId, system.plus(delta).toString(), system.toString()],
    );
  }

  const ref = { type: 'adjustment' as const, id: adjustmentId };

  for (const direction of ['increase', 'decrease'] as const) {
    const items = changes
      .filter(({ delta }) => (direction === 'increase' ? delta.isPositive() : delta.isNegative()))
      .map(({ productId, delta }) => ({ productId, quantity: delta.abs().toString() }));

    if (items.length === 0) continue;

    try {
      await recordAdjustment(tx, {
        items,
        warehouseId: args.warehouseId,
        userId: args.userId,
        ref,
        direction,
      });
    } catch (cause) {
      translateStockError(cause);
    }
  }
}

/**
 * Re-point an item's price at the most recent delivery that still stands.
 *
 * `createIncome` sets base_price from the delivery being recorded, so editing
 * or withdrawing one leaves the price describing something that no longer
 * exists. Recomputing from the surviving deliveries keeps the rule the counter
 * was built on -- "the price is what the last delivery cost" -- true after a
 * correction as well as after a posting.
 *
 * An item whose every delivery has been withdrawn goes back to zero, which is
 * where createItem starts it: nothing has ever been bought, so nothing is known
 * about what it costs. Note that this overwrites a price set by hand through
 * PATCH /items/:id, which is the price of having one field mean two things.
 */
async function repriceFromLatestIncome(tx: PoolClient, productId: string): Promise<void> {
  await tx.query(
    `UPDATE products p
        SET base_price   = COALESCE($2::numeric, 0),
            default_cost = COALESCE($2::numeric, 0)
      WHERE p.id = $1`,
    [
      productId,
      (
        await tx.query<{ unit_cost: string }>(
          `SELECT l.unit_cost
             FROM goods_receipt_lines l
             JOIN goods_receipts r ON r.id = l.goods_receipt_id
            WHERE l.product_id = $1 AND l.voided_at IS NULL AND r.status = 'posted'
            ORDER BY COALESCE(r.received_at, r.posted_at, r.created_at) DESC, l.id DESC
            LIMIT 1`,
          [productId],
        )
      ).rows[0]?.unit_cost ?? null,
    ],
  );
}

/** One item, re-read after a correction moved its stock or changed its price. */
async function readItem(tx: PoolClient, productId: string): Promise<Item> {
  const { rows } = await tx.query<ItemRow>(
    `SELECT p.id, p.name, p.category_id, p.unit_of_measure, p.base_price, p.reorder_point,
            COALESCE((SELECT SUM(b.quantity) FROM stock_balances b
                       WHERE b.product_id = p.id), 0) AS quantity
       FROM products p
      WHERE p.id = $1`,
    [productId],
  );

  if (rows.length === 0) throw notFound('Товар не найден');
  return toItem(first(rows, 'item'));
}

/** Several of them, in the order the caller asked for. */
async function readItems(tx: PoolClient, productIds: string[]): Promise<Item[]> {
  const unique = [...new Set(productIds)];
  const items: Item[] = [];
  for (const id of unique) {
    items.push(await readItem(tx, id));
  }
  return items;
}

/* ── item types ───────────────────────────────────────────────────────── */

export async function updateItemType(
  id: string,
  input: UpdateItemTypeInput,
  userId: string,
): Promise<ItemType> {
  return withTransaction(async (tx) => {
    const existing = await tx.query<ItemType>(
      `SELECT id, name FROM product_categories WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const before = existing.rows[0];
    if (before === undefined) throw notFound('Тип товара не найден');

    let updated: ItemType;
    try {
      const { rows } = await tx.query<ItemType>(
        `UPDATE product_categories SET name = $2 WHERE id = $1 RETURNING id, name`,
        [id, input.name],
      );
      updated = first(rows, 'item type');
    } catch (err) {
      if (isPgError(err, UNIQUE_VIOLATION)) {
        throw conflict('Тип товара с таким названием уже существует', 'name');
      }
      throw err;
    }

    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'item_type',
      entityId: id,
      summary: `Тип товара «${before.name}» переименован в «${updated.name}»`,
      before,
      after: updated,
    });
    return updated;
  });
}

/**
 * Types are reference data with no soft-delete column, so this is a real
 * DELETE. Products point at them ON DELETE RESTRICT, which is what turns
 * "delete a type that is in use" into a 409 rather than a cascade that would
 * take the catalogue with it.
 */
export async function deleteItemType(id: string, userId: string): Promise<void> {
  await withTransaction(async (tx) => {
    try {
      const { rows } = await tx.query<ItemType>(
        `DELETE FROM product_categories WHERE id = $1 RETURNING id, name`,
        [id],
      );
      const before = rows[0];
      if (before === undefined) throw notFound('Тип товара не найден');

      await recordAudit(tx, {
        userId,
        action: 'delete',
        entity: 'item_type',
        entityId: id,
        summary: `Тип товара «${before.name}» удалён`,
        before,
      });
    } catch (err) {
      translateDeleteRestriction(err, 'Этот тип используется товарами и не может быть удалён');
    }
  });
}

/* ── items ────────────────────────────────────────────────────────────── */

/**
 * Rename an item, re-file it under another type, move its low-stock threshold,
 * or set its price by hand.
 *
 * The threshold used to be the only editable field and was open to everyone.
 * It is behind the root permission now along with the rest -- one rule for
 * "changing a record that exists" is easier to reason about, and to explain to
 * whoever is being told they cannot do it, than a per-field carve-out.
 */
export async function updateItem(
  id: string,
  input: UpdateItemInput,
  userId: string,
): Promise<Item> {
  return withTransaction(async (tx) => {
    // Locked so the `before` the log records is the state this edit replaced,
    // not one a concurrent edit had already moved on from.
    const locked = await tx.query(
      `SELECT 1 FROM products WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [id],
    );
    if (locked.rowCount === 0) throw notFound('Товар не найден');
    const before = await readItem(tx, id);

    if (input.typeId !== undefined) {
      const category = await tx.query(`SELECT 1 FROM product_categories WHERE id = $1`, [
        input.typeId,
      ]);
      if (category.rowCount === 0) {
        throw badRequest('Указанный тип товара не найден');
      }
    }

    const sets: string[] = [];
    const values: unknown[] = [id];

    const push = (column: string, value: unknown): void => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };

    if (input.name !== undefined) push('name', input.name);
    if (input.typeId !== undefined) push('category_id', input.typeId);
    if (input.minQty !== undefined) push('reorder_point', input.minQty);
    // Both, as createIncome does: base_price is what a sale is pre-filled with
    // and default_cost is what valuation reads, and letting them drift apart
    // through this endpoint would be a silent second meaning for one input.
    if (input.price !== undefined) {
      push('base_price', input.price);
      push('default_cost', input.price);
    }

    // Guaranteed non-empty by the schema's refine(), but an empty SET is a
    // syntax error rather than a no-op, so it is not left to chance.
    if (sets.length === 0) throw badRequest('Нечего обновлять');

    const { rowCount } = await tx.query(
      `UPDATE products SET ${sets.join(', ')} WHERE id = $1 AND deleted_at IS NULL`,
      values,
    );

    if (rowCount === 0) throw notFound('Товар не найден');
    const after = await readItem(tx, id);

    // The threshold-only edit is the one an accountant makes (PATCH
    // /items/:id/min-qty) and the commonest entry in the log, so it gets a line
    // that says what moved rather than a generic "изменён".
    const onlyMinQty = Object.keys(input).every((key) => key === 'minQty');
    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'item',
      entityId: id,
      summary: onlyMinQty
        ? `Порог остатка товара «${after.name}»: ` +
          `${formatMoney(before.minQty)} → ${formatMoney(after.minQty)}`
        : `Товар «${before.name}» изменён`,
      before,
      after,
    });
    return after;
  });
}

/**
 * Delete an item, or retire it if anything ever referenced it.
 *
 * The same rule the rest of the catalogue uses (see src/services/deletion.ts):
 * an item nobody has ever bought or sold is removed outright, and one that
 * appears on a document keeps existing so the document stays readable -- it
 * simply stops being listed. Its stock is not written off; that is a write-off,
 * which is a different statement about the world.
 */
export async function deleteItem(id: string, userId: string): Promise<DeleteOutcome> {
  return withTransaction(async (tx) => {
    // Read before the delete: after a hard delete there is nothing left to read.
    // A missing row is left for deleteOrSoftDeleteIn to 404 on, in its words.
    const exists = await tx.query(`SELECT 1 FROM products WHERE id = $1`, [id]);
    const before = exists.rowCount === 0 ? null : await readItem(tx, id);

    const outcome = await deleteOrSoftDeleteIn(tx, 'products', id);
    await auditDelete(tx, userId, 'item', id, outcome, before, (verb) =>
      `Товар «${before?.name ?? `#${id}`}» ${verb}`,
    );
    return outcome;
  });
}

/**
 * The log row for a delete that went through deleteOrSoftDeleteIn.
 *
 * An `already_deleted` outcome changed nothing -- the row was retired by an
 * earlier request, which logged it then -- so it is not logged again.
 */
async function auditDelete(
  tx: PoolClient,
  userId: string,
  entity: 'item' | 'client' | 'supplier',
  id: string,
  outcome: DeleteOutcome,
  before: unknown,
  summary: (verb: string) => string,
): Promise<void> {
  if (outcome === 'already_deleted') return;
  await recordAudit(tx, {
    userId,
    action: 'delete',
    entity,
    entityId: id,
    summary: summary(deletedVerb(outcome)),
    before,
    meta: { outcome },
  });
}

/* ── clients ──────────────────────────────────────────────────────────── */

export async function updateClient(
  id: string,
  input: UpdateClientInput,
  userId: string,
): Promise<Client> {
  const sets: string[] = [];
  const values: unknown[] = [id];

  if (input.name !== undefined) {
    values.push(input.name);
    sets.push(`name = $${values.length}`);
  }
  if (input.phone !== undefined) {
    values.push(input.phone);
    sets.push(`phone = $${values.length}`);
  }

  if (sets.length === 0) throw badRequest('Нечего обновлять');

  return withTransaction(async (tx) => {
    const existing = await tx.query<ClientRow>(
      `SELECT ${CLIENT_RETURNING} FROM customers
        WHERE id = $1 AND deleted_at IS NULL
          FOR UPDATE`,
      [id],
    );
    const row = existing.rows[0];
    if (row === undefined) throw notFound('Клиент не найден');
    const before = toClient(row);

    const { rows } = await tx.query<ClientRow>(
      `UPDATE customers SET ${sets.join(', ')}
        WHERE id = $1
        RETURNING ${CLIENT_RETURNING}`,
      values,
    );
    const updated = toClient(first(rows, 'client'));

    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'client',
      entityId: id,
      summary: `Клиент «${before.name}» изменён`,
      before,
      after: updated,
    });
    return updated;
  });
}

/**
 * Delete a client, or retire one that has history.
 *
 * A client with sales or payments against them is soft deleted, which is the
 * only defensible answer: their orders name them, their debt is computed from
 * those orders, and a hard delete would either fail on the foreign key or take
 * the accounting with it.
 */
export async function deleteClient(id: string, userId: string): Promise<DeleteOutcome> {
  return withTransaction(async (tx) => {
    const existing = await tx.query<ClientRow>(
      `SELECT ${CLIENT_RETURNING} FROM customers WHERE id = $1`,
      [id],
    );
    const row = existing.rows[0];
    const before = row === undefined ? null : toClient(row);

    const outcome = await deleteOrSoftDeleteIn(tx, 'customers', id);
    await auditDelete(tx, userId, 'client', id, outcome, before, (verb) =>
      `Клиент «${before?.name ?? `#${id}`}» ${verb}`,
    );
    return outcome;
  });
}

/* ── incomes ──────────────────────────────────────────────────────────── */

interface IncomeRow {
  line_id: string;
  receipt_id: string;
  product_id: string;
  warehouse_id: string;
  supplier_id: string;
  quantity: string;
  unit_cost: string;
  paid_at_income: string;
  received_at: Date;
}

/**
 * An income is one line of one posted receipt. Locked FOR UPDATE on the line so
 * two concurrent corrections cannot both reverse the same delivery.
 */
async function loadIncome(tx: PoolClient, id: string): Promise<IncomeRow> {
  const { rows } = await tx.query<IncomeRow>(
    `SELECT l.id AS line_id, r.id AS receipt_id, l.product_id, r.warehouse_id,
            r.supplier_id, l.quantity, l.unit_cost,
            COALESCE((SELECT SUM(p.amount) FROM supplier_payments p
                       WHERE p.goods_receipt_id = r.id), 0) AS paid_at_income,
            COALESCE(r.received_at, r.posted_at, r.created_at) AS received_at
       FROM goods_receipt_lines l
       JOIN goods_receipts r ON r.id = l.goods_receipt_id
      WHERE l.id = $1 AND l.voided_at IS NULL AND r.status = 'posted'
        FOR UPDATE OF l`,
    [id],
  );

  if (rows.length === 0) throw notFound('Поступление не найдено');
  return first(rows, 'income');
}

/** The income as listIncomes would have reported it, for the audit log. */
function incomeOf(row: IncomeRow): Income {
  return {
    id: row.line_id,
    itemId: row.product_id,
    qty: toNumber(row.quantity),
    price: toNumber(row.unit_cost),
    date: toIsoDate(row.received_at),
    supplierId: row.supplier_id,
    paidAtIncome: toNumber(row.paid_at_income),
  };
}

/**
 * Change what a delivery says.
 *
 * A changed quantity is a stock correction and goes through an adjustment; a
 * changed price or date is not, and rewrites the line and its receipt directly.
 * The receipt itself stays posted throughout -- `document_protect_posted` (0011)
 * freezes its warehouse and its status, not its date, and un-posting it is
 * exactly the thing that must not happen.
 */
export async function updateIncome(
  id: string,
  input: UpdateIncomeInput,
  userId: string,
): Promise<{ income: Income; item: Item }> {
  return withTransaction(async (tx) => {
    const existing = await loadIncome(tx, id);

    const oldQty = new Decimal(existing.quantity);
    const newQty = input.qty === undefined ? oldQty : new Decimal(input.qty);
    const newPrice = input.price === undefined ? new Decimal(existing.unit_cost) : new Decimal(input.price);
    const newDate = input.date ?? toIsoDate(existing.received_at);

    // Same rule as deleteIncome: correct stock only for a delivery that moved
    // it. Editing an imported delivery changes what is owed and nothing else.
    const moved = await tx.query(
      `SELECT 1 FROM stock_movements
        WHERE ref_type = 'goods_receipt' AND ref_line_id = $1 LIMIT 1`,
      [existing.line_id],
    );

    if ((moved.rowCount ?? 0) > 0) {
      await postCorrection(tx, {
        warehouseId: existing.warehouse_id,
        userId,
        reason: `Коррекция поступления №${existing.receipt_id}`,
        deltas: new Map([[existing.product_id, newQty.minus(oldQty)]]),
      });
    }

    await tx.query(
      `UPDATE goods_receipt_lines SET quantity = $2, unit_cost = $3 WHERE id = $1`,
      [existing.line_id, newQty.toString(), newPrice.toString()],
    );

    // The supplier may be corrected: a delivery booked against the wrong one
    // overstates their balance and understates somebody else's. `supplier_id`
    // is not among the columns 0011 freezes on a posted receipt -- only the
    // warehouse and the status are -- so this is a plain update.
    const supplierId = await resolveIncomeSupplier(tx, input.supplierId ?? existing.supplier_id);

    if (input.date !== undefined || input.supplierId !== undefined) {
      await tx.query(
        `UPDATE goods_receipts SET received_at = $2, supplier_id = $3 WHERE id = $1`,
        [existing.receipt_id, newDate, supplierId],
      );
    }

    // Money paid on arrival belongs to the delivery, so it moves with it -- a
    // re-pointed supplier or a corrected date that left the payment behind
    // would put the cash on the wrong balance. Same treatment updateSale gives
    // the till payment.
    const paidAtIncome = input.paidAtIncome ?? toNumber(existing.paid_at_income);

    await tx.query(`DELETE FROM supplier_payments WHERE goods_receipt_id = $1`, [
      existing.receipt_id,
    ]);

    if (paidAtIncome > 0) {
      await tx.query(
        `INSERT INTO supplier_payments (supplier_id, goods_receipt_id, amount, paid_on, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [supplierId, existing.receipt_id, paidAtIncome, newDate, userId],
      );
    }

    await repriceFromLatestIncome(tx, existing.product_id);

    const income: Income = {
      id: existing.line_id,
      itemId: existing.product_id,
      qty: newQty.toNumber(),
      price: newPrice.toNumber(),
      date: newDate,
      supplierId,
      paidAtIncome,
    };
    const item = await readItem(tx, existing.product_id);

    // One row for the edit, however many statements it took: the compensating
    // adjustment, the moved till payment and the re-price are consequences of
    // "the delivery now says this", and the ledger records them on its own.
    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'income',
      entityId: existing.line_id,
      summary: await incomeSummary(tx, `Поступление #${existing.line_id} изменено`, income, item.name),
      before: incomeOf(existing),
      after: income,
    });

    return { income, item };
  });
}

/**
 * Withdraw a delivery: reverse its stock and stop listing it.
 *
 * Fails with a 409 if the goods have since been sold -- there is nothing to
 * take back off the shelf, and the honest answer is that this delivery cannot
 * be un-recorded without first undoing what consumed it.
 */
export async function deleteIncome(id: string, userId: string): Promise<{ item: Item }> {
  return withTransaction(async (tx) => {
    const existing = await loadIncome(tx, id);

    // Only take goods back off the shelf if this delivery ever put them there.
    //
    // An imported delivery (0022) has no stock movements: the goods arrived
    // before this system existed and the shelves already count them. Reversing
    // it unconditionally would remove inventory that is physically present --
    // the mirror of the bug deleteSale had, and worse here, because nothing
    // stops a stock level being wrong in this direction until somebody counts.
    const moved = await tx.query(
      `SELECT 1 FROM stock_movements
        WHERE ref_type = 'goods_receipt' AND ref_line_id = $1 LIMIT 1`,
      [existing.line_id],
    );

    if ((moved.rowCount ?? 0) > 0) {
      await postCorrection(tx, {
        warehouseId: existing.warehouse_id,
        userId,
        reason: `Удаление поступления №${existing.receipt_id}`,
        deltas: new Map([[existing.product_id, new Decimal(existing.quantity).negated()]]),
      });
    }

    await tx.query(
      `UPDATE goods_receipt_lines SET voided_at = now(), voided_by = $2 WHERE id = $1`,
      [existing.line_id, userId],
    );

    // Money paid on arrival goes with the delivery it paid for -- but only once
    // the whole receipt is gone. A receipt raised outside these screens can
    // carry several lines, and withdrawing one of them does not un-pay the
    // others. The counter writes one line per receipt, so in practice this
    // condition is always met on the first void.
    const remaining = await tx.query(
      `SELECT 1 FROM goods_receipt_lines
        WHERE goods_receipt_id = $1 AND voided_at IS NULL LIMIT 1`,
      [existing.receipt_id],
    );

    if (remaining.rowCount === 0) {
      await tx.query(`DELETE FROM supplier_payments WHERE goods_receipt_id = $1`, [
        existing.receipt_id,
      ]);
    }

    await repriceFromLatestIncome(tx, existing.product_id);

    const item = await readItem(tx, existing.product_id);
    const before = incomeOf(existing);

    await recordAudit(tx, {
      userId,
      action: 'delete',
      entity: 'income',
      entityId: existing.line_id,
      summary: await incomeSummary(tx, `Поступление #${existing.line_id} удалено`, before, item.name),
      before,
    });

    return { item };
  });
}

/* ── sales ────────────────────────────────────────────────────────────── */

interface SaleRow {
  id: string;
  customer_id: string;
  warehouse_id: string;
  order_date: Date;
}

interface SaleLineRow {
  product_id: string;
  quantity: string;
  unit_price: string;
}

async function loadSale(
  tx: PoolClient,
  id: string,
): Promise<{ order: SaleRow; lines: SaleLineRow[]; shipmentId: string | null }> {
  const { rows } = await tx.query<SaleRow>(
    `SELECT id, customer_id, warehouse_id, order_date
       FROM sales_orders
      WHERE id = $1 AND status <> 'cancelled'
        FOR UPDATE`,
    [id],
  );

  if (rows.length === 0) throw notFound('Продажа не найдена');
  const order = first(rows, 'sale');

  const lines = await tx.query<SaleLineRow>(
    `SELECT product_id, quantity, unit_price
       FROM sales_order_lines
      WHERE sales_order_id = $1
      ORDER BY line_number`,
    [id],
  );

  // The counter writes exactly one shipment per sale, in the same transaction
  // as the order. Anything else came from outside these screens.
  const shipment = await tx.query<{ id: string }>(
    `SELECT id FROM shipments WHERE sales_order_id = $1 ORDER BY id LIMIT 1`,
    [id],
  );

  return { order, lines: lines.rows, shipmentId: shipment.rows[0]?.id ?? null };
}

/**
 * The sale as listSales would have reported it before a correction, for the
 * audit log. Reads the till payment itself, because both callers go on to
 * delete it.
 */
async function saleOf(tx: PoolClient, order: SaleRow, lines: SaleLineRow[]): Promise<Sale> {
  const paid = await tx.query<{ total: string }>(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM customer_payments WHERE sales_order_id = $1`,
    [order.id],
  );
  return {
    id: order.id,
    clientId: order.customer_id,
    date: toIsoDate(order.order_date),
    paidAtSale: toNumber(paid.rows[0]?.total),
    items: lines.map((line) => ({
      itemId: line.product_id,
      qty: toNumber(line.quantity),
      price: toNumber(line.unit_price),
    })),
  };
}

/** Quantity per product, summed -- a sale may name the same item on two lines. */
function quantitiesByProduct(lines: { productId: string; qty: Decimal }[]): Map<string, Decimal> {
  const totals = new Map<string, Decimal>();
  for (const line of lines) {
    totals.set(line.productId, (totals.get(line.productId) ?? new Decimal(0)).plus(line.qty));
  }
  return totals;
}

/**
 * Edit a sale.
 *
 * The lines are replaced wholesale rather than merged (see the note on
 * updateSaleSchema), and the stock difference between the old set and the new
 * one is posted as a single correction. What that means concretely: reducing
 * 10 kg to 8 puts 2 back on the shelf, adding a second item takes it off, and
 * swapping one item for another does both at once, under one document.
 *
 * The order and shipment lines are then rewritten in place. The shipment
 * *header* is not touched: it has movements against it and 0011 freezes it,
 * which is why the correction had to be an adjustment in the first place.
 */
export async function updateSale(
  id: string,
  input: UpdateSaleInput,
  userId: string,
): Promise<{ sale: Sale; items: Item[] }> {
  return withTransaction(async (tx) => {
    const { order, lines, shipmentId } = await loadSale(tx, id);
    const before = await saleOf(tx, order, lines);

    if (input.clientId !== undefined) {
      const customer = await tx.query(
        `SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`,
        [input.clientId],
      );
      if (customer.rowCount === 0) throw notFound('Клиент не найден');
    }

    const clientId = input.clientId ?? order.customer_id;
    const date = input.date ?? toIsoDate(order.order_date);
    const newLines =
      input.items ??
      lines.map((line) => ({
        itemId: line.product_id,
        qty: toNumber(line.quantity),
        price: toNumber(line.unit_price),
      }));

    if (input.items !== undefined) {
      const before = quantitiesByProduct(
        lines.map((line) => ({ productId: line.product_id, qty: new Decimal(line.quantity) })),
      );
      const after = quantitiesByProduct(
        input.items.map((line) => ({ productId: line.itemId, qty: new Decimal(line.qty) })),
      );

      // Positive delta = the sale no longer takes this much, so it comes back.
      const deltas = new Map<string, Decimal>();
      for (const productId of new Set([...before.keys(), ...after.keys()])) {
        const sold = before.get(productId) ?? new Decimal(0);
        const nowSold = after.get(productId) ?? new Decimal(0);
        deltas.set(productId, sold.minus(nowSold));
      }

      // Same rule as deleteSale: correct stock only for a sale that moved it.
      // An imported sale (0021) has no shipment and took nothing off the shelf,
      // so editing its quantities is a change to what is owed and nothing else.
      if (shipmentId !== null) {
        await postCorrection(tx, {
          warehouseId: order.warehouse_id,
          userId,
          reason: `Коррекция продажи №${order.id}`,
          deltas,
        });
      }

      // Children first: shipment_lines point at sales_order_lines ON DELETE
      // RESTRICT, and the trigger on them is what keeps shipped_quantity in
      // step as they go.
      if (shipmentId !== null) {
        await tx.query(`DELETE FROM shipment_lines WHERE shipment_id = $1`, [shipmentId]);
      }
      await tx.query(`DELETE FROM sales_order_lines WHERE sales_order_id = $1`, [order.id]);

      for (const [index, line] of input.items.entries()) {
        const inserted = await tx.query<{ id: string }>(
          `INSERT INTO sales_order_lines (sales_order_id, line_number, product_id, quantity, unit_price)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id`,
          [order.id, index + 1, line.itemId, line.qty, line.price],
        );

        if (shipmentId !== null) {
          await tx.query(
            `INSERT INTO shipment_lines (shipment_id, sales_order_id, sales_order_line_id,
                                         line_number, product_id, quantity, unit_price)
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              shipmentId,
              order.id,
              first(inserted.rows, 'order line').id,
              index + 1,
              line.itemId,
              line.qty,
              line.price,
            ],
          );
        }
      }
    }

    if (input.clientId !== undefined || input.date !== undefined) {
      await tx.query(`UPDATE sales_orders SET customer_id = $2, order_date = $3 WHERE id = $1`, [
        order.id,
        clientId,
        date,
      ]);

      if (shipmentId !== null && input.date !== undefined) {
        await tx.query(`UPDATE shipments SET shipped_at = $2 WHERE id = $1`, [shipmentId, date]);
      }
    }

    // Money taken at the till belongs to the sale, so it moves with it: a
    // re-pointed client or a corrected date that left the payment behind would
    // put the cash on the wrong customer's balance.
    const paidAtSale =
      input.paidAtSale ??
      toNumber(
        (
          await tx.query<{ total: string }>(
            `SELECT COALESCE(SUM(amount), 0) AS total FROM customer_payments
              WHERE sales_order_id = $1`,
            [order.id],
          )
        ).rows[0]?.total,
      );

    await tx.query(`DELETE FROM customer_payments WHERE sales_order_id = $1`, [order.id]);

    if (paidAtSale > 0) {
      await tx.query(
        `INSERT INTO customer_payments (customer_id, sales_order_id, amount, paid_on, created_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [clientId, order.id, paidAtSale, date, userId],
      );
    }

    const touched = [...lines.map((line) => line.product_id), ...newLines.map((l) => l.itemId)];

    const sale: Sale = {
      id: order.id,
      clientId,
      date,
      paidAtSale,
      items: newLines.map((line) => ({
        itemId: line.itemId,
        qty: line.qty,
        price: line.price,
      })),
    };

    // The business action, once -- not the adjustment, the rewritten lines and
    // the re-posted till payment it took to carry it out.
    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'sale',
      entityId: order.id,
      summary:
        `Продажа #${order.id} клиенту «${await nameOf(tx, 'customers', clientId)}» изменена: ` +
        `${formatMoney(saleTotal(before.items))} → ${formatMoney(saleTotal(sale.items))}`,
      before,
      after: sale,
    });

    return { sale, items: await readItems(tx, touched) };
  });
}

/**
 * Delete a sale: put the goods back, drop what was paid at the till, and stop
 * listing it.
 *
 * "Stop listing it" is `status = 'cancelled'`, which is what listSales already
 * filters on. The order and its posted shipment both survive -- they are what
 * the reversed movements are explained by, and 0011 would refuse to delete the
 * shipment anyway.
 *
 * The till payment is deleted rather than kept: it was recorded as part of this
 * sale, and leaving it behind would credit the client for a purchase that no
 * longer exists. A payment the client made against their balance generally is
 * a separate record and is untouched.
 */
export async function deleteSale(id: string, userId: string): Promise<{ items: Item[] }> {
  return withTransaction(async (tx) => {
    const { order, lines, shipmentId } = await loadSale(tx, id);
    const before = await saleOf(tx, order, lines);

    // Only put goods back if goods ever came off the shelf.
    //
    // A sale imported from a spreadsheet (0021) has no shipment: it records
    // money owed for goods that left before this system existed, and it moved
    // no stock when it was created. Reversing it unconditionally would credit
    // the warehouse with inventory that never left it -- inventing stock, which
    // is the one direction of error the whole ledger design exists to prevent.
    //
    // The test is the shipment rather than `imported_at`, because a shipment is
    // the thing that actually moves stock; anything without one moved none,
    // whatever the reason.
    if (shipmentId !== null) {
      await postCorrection(tx, {
        warehouseId: order.warehouse_id,
        userId,
        reason: `Удаление продажи №${order.id}`,
        deltas: quantitiesByProduct(
          lines.map((line) => ({ productId: line.product_id, qty: new Decimal(line.quantity) })),
        ),
      });
    }

    await tx.query(`DELETE FROM customer_payments WHERE sales_order_id = $1`, [order.id]);

    await tx.query(
      `UPDATE sales_orders SET status = 'cancelled', cancelled_at = now() WHERE id = $1`,
      [order.id],
    );

    await recordAudit(tx, {
      userId,
      action: 'delete',
      entity: 'sale',
      entityId: order.id,
      summary:
        `Продажа #${order.id} клиенту «${await nameOf(tx, 'customers', order.customer_id)}» ` +
        `на ${formatMoney(saleTotal(before.items))} удалена`,
      before,
    });

    return { items: await readItems(tx, lines.map((line) => line.product_id)) };
  });
}

/* ── payments ─────────────────────────────────────────────────────────── */

/**
 * Edit a payment made against a client's balance.
 *
 * Only standalone payments. Money handed over at the till carries a
 * sales_order_id and is reported as that sale's `paidAtSale`; editing it here
 * would change a sale from the wrong end, so it is refused with a 409 that says
 * where to go instead.
 */
export async function updatePayment(
  id: string,
  input: UpdatePaymentInput,
  userId: string,
): Promise<Payment> {
  return withTransaction(async (tx) => {
    const existing = await tx.query<PaymentRow & { sales_order_id: string | null }>(
      `SELECT id, customer_id, amount, paid_on, sales_order_id
         FROM customer_payments WHERE id = $1 FOR UPDATE`,
      [id],
    );

    const row = existing.rows[0];
    if (row === undefined) throw notFound('Платёж не найден');
    if (row.sales_order_id !== null) {
      throw conflict(
        'Это оплата при продаже. Измените её через саму продажу',
        'paidAtSale',
      );
    }

    if (input.clientId !== undefined) {
      const customer = await tx.query(
        `SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`,
        [input.clientId],
      );
      if (customer.rowCount === 0) throw notFound('Клиент не найден');
    }

    const sets: string[] = [];
    const values: unknown[] = [id];

    const push = (column: string, value: unknown): void => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };

    if (input.clientId !== undefined) push('customer_id', input.clientId);
    if (input.amount !== undefined) push('amount', input.amount);
    if (input.date !== undefined) push('paid_on', input.date);

    if (sets.length === 0) throw badRequest('Нечего обновлять');

    const { rows } = await tx.query<PaymentRow>(
      `UPDATE customer_payments SET ${sets.join(', ')}
        WHERE id = $1
        RETURNING id, customer_id, amount, paid_on`,
      values,
    );

    const updated = toPayment(first(rows, 'payment'));
    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'client_payment',
      entityId: id,
      summary: paymentSummary(updated, await nameOf(tx, 'customers', updated.clientId), ' изменена'),
      before: toPayment(row),
      after: updated,
    });
    return updated;
  });
}

/**
 * Delete a payment made against a client's balance.
 *
 * A real DELETE: unlike the stock ledger, customer_payments has no document
 * hanging off it and nothing references a payment row, so there is no history
 * to preserve by keeping it. The client's balance is a sum over these rows, so
 * removing one is exactly "this payment never happened", which is what somebody
 * correcting a mis-keyed entry means.
 */
export async function deletePayment(id: string, userId: string): Promise<void> {
  await withTransaction(async (tx) => {
    const { rows } = await tx.query<PaymentRow & { sales_order_id: string | null }>(
      `SELECT id, customer_id, amount, paid_on, sales_order_id
         FROM customer_payments WHERE id = $1 FOR UPDATE`,
      [id],
    );

    const row = rows[0];
    if (row === undefined) throw notFound('Платёж не найден');
    if (row.sales_order_id !== null) {
      throw conflict('Это оплата при продаже. Измените её через саму продажу', 'paidAtSale');
    }

    await tx.query(`DELETE FROM customer_payments WHERE id = $1`, [id]);

    const before = toPayment(row);
    await recordAudit(tx, {
      userId,
      action: 'delete',
      entity: 'client_payment',
      entityId: id,
      summary: paymentSummary(before, await nameOf(tx, 'customers', before.clientId), ' удалена'),
      before,
    });
  });
}

/* ── suppliers ────────────────────────────────────────────────────────────
   The supplier side of the counter, and the mirror of the client side above.
   A delivery creates debt the way a sale creates it in the other direction;
   a supplier payment settles it the way a customer payment does.

   The one asymmetry worth knowing about is where the arithmetic lives. A
   client's balance is computed in the frontend, because those screens hold the
   whole sales history in memory to render anything at all. A supplier's is
   computed here, in SQL, because the supplier page asks for exactly two numbers
   per supplier and shipping the entire receipt history to derive them would be
   the wrong trade -- and because two implementations of the same arithmetic is
   one too many.
   ───────────────────────────────────────────────────────────────────────── */

export async function createSupplier(
  input: CreateSupplierInput,
  userId: string,
): Promise<Supplier> {
  return withTransaction(async (tx) => {
    const code = await nextSupplierCode(tx);
    const { rows } = await tx.query<{ id: string; name: string; phone: string | null }>(
      `INSERT INTO suppliers (code, name, phone) VALUES ($1, $2, $3)
       RETURNING id, name, phone`,
      [code, input.name, input.phone],
    );
    const row = first(rows, 'supplier');
    const created: Supplier = { id: row.id, name: row.name, phone: row.phone ?? '' };
    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'supplier',
      entityId: created.id,
      summary: `Поставщик «${created.name}» создан`,
      after: created,
    });
    return created;
  });
}

export async function updateSupplier(
  id: string,
  input: UpdateSupplierInput,
  userId: string,
): Promise<Supplier> {
  const sets: string[] = [];
  const values: unknown[] = [id];

  if (input.name !== undefined) {
    values.push(input.name);
    sets.push(`name = $${values.length}`);
  }
  if (input.phone !== undefined) {
    values.push(input.phone);
    sets.push(`phone = $${values.length}`);
  }

  if (sets.length === 0) throw badRequest('Нечего обновлять');

  return withTransaction(async (tx) => {
    const existing = await tx.query<{ id: string; name: string; phone: string | null }>(
      `SELECT id, name, phone FROM suppliers WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [id],
    );
    const old = existing.rows[0];
    if (old === undefined) throw notFound('Поставщик не найден');

    const { rows } = await tx.query<{ id: string; name: string; phone: string | null }>(
      `UPDATE suppliers SET ${sets.join(', ')}
        WHERE id = $1
        RETURNING id, name, phone`,
      values,
    );
    const row = first(rows, 'supplier');
    const before: Supplier = { id: old.id, name: old.name, phone: old.phone ?? '' };
    const updated: Supplier = { id: row.id, name: row.name, phone: row.phone ?? '' };

    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'supplier',
      entityId: id,
      summary: `Поставщик «${before.name}» изменён`,
      before,
      after: updated,
    });
    return updated;
  });
}

/**
 * Delete a supplier, or retire one that has history.
 *
 * Same rule as clients and the rest of the reference data: a supplier nobody
 * has ever received goods from is removed outright, one that appears on a
 * receipt keeps existing so the receipt stays readable. Their deliveries and
 * payments remain, which is what "retired, not erased" has to mean for anything
 * carrying money.
 */
export async function deleteSupplier(id: string, userId: string): Promise<DeleteOutcome> {
  return withTransaction(async (tx) => {
    const existing = await tx.query<{ id: string; name: string; phone: string | null }>(
      `SELECT id, name, phone FROM suppliers WHERE id = $1`,
      [id],
    );
    const row = existing.rows[0];
    const before: Supplier | null =
      row === undefined ? null : { id: row.id, name: row.name, phone: row.phone ?? '' };

    const outcome = await deleteOrSoftDeleteIn(tx, 'suppliers', id);
    await auditDelete(tx, userId, 'supplier', id, outcome, before, (verb) =>
      `Поставщик «${before?.name ?? `#${id}`}» ${verb}`,
    );
    return outcome;
  });
}

/**
 * What every supplier is owed and what they have been paid.
 *
 * Both figures come from one query rather than two round trips per supplier,
 * and both are derived rather than stored -- see 0017 for why a running balance
 * on the supplier row would be the wrong shape.
 *
 * `total_to_pay` counts posted, *unvoided* lines. A delivery a root user
 * withdrew has had its stock reversed and stopped being listed, so continuing
 * to charge for it would leave a debt against goods the system says never
 * arrived.
 */
export async function supplierBalances(): Promise<{
  suppliers: SupplierBalance[];
  totals: { totalToPay: number; totalPaid: number; balance: number };
}> {
  const { rows } = await query<{
    id: string;
    name: string;
    phone: string | null;
    total_to_pay: string;
    total_paid: string;
  }>(
    // The opening figures are added to the derived ones rather than replacing
    // them: a supplier can have both a history imported from the old books and
    // deliveries recorded here since. See 0022.
    `SELECT s.id, s.name, s.phone,
            s.opening_trade_total + COALESCE(due.total, 0)  AS total_to_pay,
            s.opening_paid        + COALESCE(paid.total, 0) AS total_paid
       FROM suppliers s
       LEFT JOIN LATERAL (
            SELECT SUM(l.line_total) AS total
              FROM goods_receipts r
              JOIN goods_receipt_lines l ON l.goods_receipt_id = r.id
             WHERE r.supplier_id = s.id
               AND r.status = 'posted'
               AND l.voided_at IS NULL
       ) due ON true
       LEFT JOIN LATERAL (
            SELECT SUM(p.amount) AS total
              FROM supplier_payments p
             WHERE p.supplier_id = s.id
       ) paid ON true
      WHERE s.deleted_at IS NULL
      ORDER BY lower(s.name)`,
  );

  const suppliers = rows.map((row) => {
    const totalToPay = toNumber(row.total_to_pay);
    const totalPaid = toNumber(row.total_paid);
    return {
      id: row.id,
      name: row.name,
      phone: row.phone ?? '',
      totalToPay,
      totalPaid,
      balance: totalToPay - totalPaid,
    };
  });

  const totals = suppliers.reduce(
    (sum, s) => ({
      totalToPay: sum.totalToPay + s.totalToPay,
      totalPaid: sum.totalPaid + s.totalPaid,
      balance: sum.balance + s.balance,
    }),
    { totalToPay: 0, totalPaid: 0, balance: 0 },
  );

  return { suppliers, totals };
}

/**
 * One supplier, with the two lists their page is built from: what we took from
 * them, and what we have paid them.
 *
 * `payments` here includes the ones attached to a delivery, unlike
 * listSupplierPayments -- on this page they are not double counted against
 * anything, and hiding the money that was handed over on arrival would make the
 * paid total look unexplained.
 */
export async function supplierDetail(id: string): Promise<{
  supplier: SupplierBalance;
  incomes: Income[];
  payments: (SupplierPayment & { incomeId: string | null })[];
}> {
  const { suppliers } = await supplierBalances();
  const supplier = suppliers.find((row) => row.id === id);

  if (supplier === undefined) throw notFound('Поставщик не найден');

  const [incomes, payments] = await Promise.all([
    listIncomes(),
    query<{
      id: string;
      supplier_id: string;
      goods_receipt_id: string | null;
      amount: string;
      paid_on: Date;
    }>(
      `SELECT p.id, p.supplier_id, p.goods_receipt_id, p.amount, p.paid_on
         FROM supplier_payments p
        WHERE p.supplier_id = $1
        ORDER BY p.paid_on DESC, p.id DESC`,
      [id],
    ),
  ]);

  return {
    supplier,
    incomes: incomes.filter((income) => income.supplierId === id),
    payments: payments.rows.map((row) => ({
      id: row.id,
      supplierId: row.supplier_id,
      amount: toNumber(row.amount),
      date: toIsoDate(row.paid_on),
      // Which delivery this settled, or null for a payment against the balance.
      // The client renders the two differently and would otherwise have to
      // guess from whether the amount matches some delivery.
      incomeId: row.goods_receipt_id,
    })),
  };
}

export async function createSupplierPayment(
  input: CreateSupplierPaymentInput,
  userId: string,
): Promise<SupplierPayment> {
  return withTransaction(async (tx) => {
    const supplier = await tx.query<{ name: string }>(
      `SELECT name FROM suppliers WHERE id = $1 AND deleted_at IS NULL`,
      [input.supplierId],
    );
    if (supplier.rowCount === 0) throw notFound('Поставщик не найден');

    const { rows } = await tx.query<SupplierPaymentRow>(
      `INSERT INTO supplier_payments (supplier_id, amount, paid_on, created_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, supplier_id, amount, paid_on`,
      [input.supplierId, input.amount, input.date, userId],
    );

    const created = toSupplierPayment(first(rows, 'supplier payment'));
    await recordAudit(tx, {
      userId,
      action: 'create',
      entity: 'supplier_payment',
      entityId: created.id,
      summary: supplierPaymentSummary(created, first(supplier.rows, 'supplier').name),
      after: created,
    });
    return created;
  });
}

interface SupplierPaymentRow {
  id: string;
  supplier_id: string;
  amount: string;
  paid_on: Date;
}

function toSupplierPayment(row: SupplierPaymentRow): SupplierPayment {
  return {
    id: row.id,
    supplierId: row.supplier_id,
    amount: toNumber(row.amount),
    date: toIsoDate(row.paid_on),
  };
}

function supplierPaymentSummary(payment: SupplierPayment, supplierName: string, verb = ''): string {
  return `Оплата #${payment.id} поставщику «${supplierName}» на ${formatMoney(payment.amount)}${verb}`;
}

/**
 * Edit a payment made against a supplier's balance.
 *
 * Only standalone ones. Money handed over on arrival carries a
 * goods_receipt_id and is reported as that delivery's `paidAtIncome`; editing
 * it here would change a delivery from the wrong end. Same rule, same 409, as
 * updatePayment on the customer side.
 */
export async function updateSupplierPayment(
  id: string,
  input: UpdateSupplierPaymentInput,
  userId: string,
): Promise<SupplierPayment> {
  return withTransaction(async (tx) => {
    const existing = await tx.query<SupplierPaymentRow & { goods_receipt_id: string | null }>(
      `SELECT id, supplier_id, amount, paid_on, goods_receipt_id
         FROM supplier_payments WHERE id = $1 FOR UPDATE`,
      [id],
    );

    const row = existing.rows[0];
    if (row === undefined) throw notFound('Платёж не найден');
    if (row.goods_receipt_id !== null) {
      throw conflict(
        'Это оплата при поступлении. Измените её через само поступление',
        'paidAtIncome',
      );
    }

    if (input.supplierId !== undefined) {
      const supplier = await tx.query(
        `SELECT 1 FROM suppliers WHERE id = $1 AND deleted_at IS NULL`,
        [input.supplierId],
      );
      if (supplier.rowCount === 0) throw notFound('Поставщик не найден');
    }

    const sets: string[] = [];
    const values: unknown[] = [id];

    const push = (column: string, value: unknown): void => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };

    if (input.supplierId !== undefined) push('supplier_id', input.supplierId);
    if (input.amount !== undefined) push('amount', input.amount);
    if (input.date !== undefined) push('paid_on', input.date);

    if (sets.length === 0) throw badRequest('Нечего обновлять');

    const { rows } = await tx.query<SupplierPaymentRow>(
      `UPDATE supplier_payments SET ${sets.join(', ')}
        WHERE id = $1
        RETURNING id, supplier_id, amount, paid_on`,
      values,
    );

    const updated = toSupplierPayment(first(rows, 'supplier payment'));
    await recordAudit(tx, {
      userId,
      action: 'update',
      entity: 'supplier_payment',
      entityId: id,
      summary: supplierPaymentSummary(
        updated,
        await nameOf(tx, 'suppliers', updated.supplierId),
        ' изменена',
      ),
      before: toSupplierPayment(row),
      after: updated,
    });
    return updated;
  });
}

export async function deleteSupplierPayment(id: string, userId: string): Promise<void> {
  await withTransaction(async (tx) => {
    const { rows } = await tx.query<SupplierPaymentRow & { goods_receipt_id: string | null }>(
      `SELECT id, supplier_id, amount, paid_on, goods_receipt_id
         FROM supplier_payments WHERE id = $1 FOR UPDATE`,
      [id],
    );

    const row = rows[0];
    if (row === undefined) throw notFound('Платёж не найден');
    if (row.goods_receipt_id !== null) {
      throw conflict(
        'Это оплата при поступлении. Измените её через само поступление',
        'paidAtIncome',
      );
    }

    await tx.query(`DELETE FROM supplier_payments WHERE id = $1`, [id]);

    const before = toSupplierPayment(row);
    await recordAudit(tx, {
      userId,
      action: 'delete',
      entity: 'supplier_payment',
      entityId: id,
      summary: supplierPaymentSummary(
        before,
        await nameOf(tx, 'suppliers', before.supplierId),
        ' удалена',
      ),
      before,
    });
  });
}

/**
 * Every client with what they owe -- or what they have paid in advance.
 *
 * The counterpart of supplierBalances, and it exists for the same two reasons.
 * The arithmetic is one implementation rather than two, and a figure that goes
 * out to a customer -- on a statement, in a Telegram message -- is computed
 * where the data is rather than in a browser that may be showing a stale
 * snapshot.
 *
 * `debt` and `prepayment` are never both non-zero; see src/domain/clientBalance.ts
 * for why that is two fields instead of one signed number.
 *
 * The opening figures are *added* to the derived ones rather than replacing
 * them: a client can have both a history imported from the old books and sales
 * recorded here since.
 */
export async function clientBalances(): Promise<{
  clients: (Client & ClientBalance)[];
  totals: { totalTrade: number; totalPaid: number; debt: number; prepayment: number };
}> {
  const { rows } = await query<{
    id: string;
    name: string;
    phone: string | null;
    opening_trade_total: string;
    opening_paid: string;
    sold: string;
    paid: string;
  }>(
    `SELECT c.id, c.name, c.phone, c.opening_trade_total, c.opening_paid,
            COALESCE(sold.total, 0) AS sold,
            COALESCE(paid.total, 0) AS paid
       FROM customers c
       LEFT JOIN LATERAL (
            SELECT SUM(l.line_total) AS total
              FROM sales_orders o
              JOIN sales_order_lines l ON l.sales_order_id = o.id
             WHERE o.customer_id = c.id AND o.status <> 'cancelled'
       ) sold ON true
       LEFT JOIN LATERAL (
            SELECT SUM(p.amount) AS total
              FROM customer_payments p
             WHERE p.customer_id = c.id
       ) paid ON true
      WHERE c.deleted_at IS NULL
      ORDER BY lower(c.name)`,
  );

  const clients = rows.map((row) => ({
    id: row.id,
    name: row.name,
    phone: row.phone ?? '',
    openingTradeTotal: toNumber(row.opening_trade_total),
    openingPaid: toNumber(row.opening_paid),
    ...clientBalanceOf({
      openingTradeTotal: toNumber(row.opening_trade_total),
      openingPaid: toNumber(row.opening_paid),
      sold: toNumber(row.sold),
      paid: toNumber(row.paid),
    }),
  }));

  // Debt and prepayment are summed separately rather than netted across
  // clients. One client's credit does not reduce another's debt, and a total
  // that quietly offset them would understate what is actually out there to
  // collect -- which is the one number this page exists to show.
  const totals = clients.reduce(
    (sum, c) => ({
      totalTrade: sum.totalTrade + c.totalTrade,
      totalPaid: sum.totalPaid + c.totalPaid,
      debt: sum.debt + c.debt,
      prepayment: sum.prepayment + c.prepayment,
    }),
    { totalTrade: 0, totalPaid: 0, debt: 0, prepayment: 0 },
  );

  return { clients, totals };
}
