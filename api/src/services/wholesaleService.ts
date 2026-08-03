/**
 * The wholesale counter's business logic.
 *
 * Every screen in the app is served from here. The mapping onto the full schema
 * is documented in src/domain/wholesale.ts; what matters in this file is the
 * rule it never breaks: quantities move only by posting a document and calling
 * stockService inside a transaction. Nothing here writes stock_movements or
 * stock_balances itself.
 */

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
} from '../domain/wholesale.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import type {
  CreateClientInput,
  CreateIncomeInput,
  CreateItemInput,
  CreateItemTypeInput,
  CreatePaymentInput,
  CreateSaleInput,
  UpdateItemMinQtyInput,
} from '../schemas/wholesale.ts';
import { InsufficientStockError, UnknownProductError } from './stockErrors.ts';
import { recordReceipt, recordShipment } from './stockService.ts';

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
  const [types, items, incomes, clients, sales, payments] = await Promise.all([
    listItemTypes(),
    listItems(),
    listIncomes(),
    listClients(),
    listSales(),
    listPayments(),
  ]);
  return { itemTypes: types, items, incomes, clients, sales, payments };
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
    quantity: string;
    unit_cost: string;
    received_at: Date;
  }>(
    `SELECT l.id, l.product_id, l.quantity, l.unit_cost,
            COALESCE(r.received_at, r.posted_at, r.created_at) AS received_at
       FROM goods_receipt_lines l
       JOIN goods_receipts r ON r.id = l.goods_receipt_id
      WHERE r.status = 'posted'
      ORDER BY received_at DESC, l.id DESC`,
  );

  return rows.map((row) => ({
    id: row.id,
    itemId: row.product_id,
    qty: toNumber(row.quantity),
    price: toNumber(row.unit_cost),
    date: toIsoDate(row.received_at),
  }));
}

export async function listClients(): Promise<Client[]> {
  const { rows } = await query<{ id: string; name: string; phone: string | null }>(
    `SELECT id, name, phone
       FROM customers
      WHERE deleted_at IS NULL
      ORDER BY lower(name)`,
  );
  return rows.map((row) => ({ id: row.id, name: row.name, phone: row.phone ?? '' }));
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

export async function createItemType(input: CreateItemTypeInput): Promise<ItemType> {
  const { rows } = await query<ItemType>(
    `INSERT INTO product_categories (name) VALUES ($1) RETURNING id, name`,
    [input.name],
  );
  return first(rows, 'item type');
}

/**
 * A new item starts empty: no stock, no threshold, no price. All three are
 * consequences of what happens to it later, so there is nothing to type in
 * here that would not immediately be a guess.
 */
export async function createItem(input: CreateItemInput): Promise<Item> {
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
    return toItem(first(rows, 'item'));
  });
}

export async function updateItemMinQty(input: UpdateItemMinQtyInput): Promise<Item> {
  const { rows } = await query<ItemRow>(
    `UPDATE products p
        SET reorder_point = $2
      WHERE p.id = $1 AND p.deleted_at IS NULL
      RETURNING p.id, p.name, p.category_id, p.unit_of_measure, p.base_price, p.reorder_point,
                COALESCE((SELECT SUM(b.quantity) FROM stock_balances b
                           WHERE b.product_id = p.id), 0) AS quantity`,
    [input.itemId, input.minQty],
  );

  if (rows.length === 0) throw notFound('Товар не найден');
  return toItem(first(rows, 'item'));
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
    const supplierId = await resolveSupplierId(tx);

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

    return {
      income: {
        id: lineId,
        itemId: input.itemId,
        qty: input.qty,
        price: input.price,
        date: input.date,
      },
      item: toItem(first(updated.rows, 'item')),
    };
  });
}

export async function createClient(input: CreateClientInput): Promise<Client> {
  return withTransaction(async (tx) => {
    const code = await nextCustomerCode(tx);
    const { rows } = await tx.query<{ id: string; name: string; phone: string | null }>(
      `INSERT INTO customers (code, name, phone) VALUES ($1, $2, $3)
       RETURNING id, name, phone`,
      [code, input.name, input.phone],
    );
    const created = first(rows, 'client');
    return { id: created.id, name: created.name, phone: created.phone ?? '' };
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
  return withTransaction(async (tx) => {
    const customer = await tx.query(
      `SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`,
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

    return {
      sale: {
        id: orderId,
        clientId: input.clientId,
        date: input.date,
        paidAtSale: input.paidAtSale,
        items: input.items.map((line) => ({
          itemId: line.itemId,
          qty: line.qty,
          price: line.price,
        })),
      },
      items: touched.rows.map(toItem),
    };
  });
}

export async function createPayment(
  input: CreatePaymentInput,
  userId: string,
): Promise<Payment> {
  const customer = await query(`SELECT 1 FROM customers WHERE id = $1 AND deleted_at IS NULL`, [
    input.clientId,
  ]);
  if (customer.rowCount === 0) throw notFound('Клиент не найден');

  const { rows } = await query<{ id: string; amount: string; paid_on: Date }>(
    `INSERT INTO customer_payments (customer_id, amount, paid_on, created_by)
     VALUES ($1, $2, $3, $4)
     RETURNING id, amount, paid_on`,
    [input.clientId, input.amount, input.date, userId],
  );

  const created = first(rows, 'payment');
  return {
    id: created.id,
    clientId: input.clientId,
    amount: toNumber(created.amount),
    date: toIsoDate(created.paid_on),
  };
}
