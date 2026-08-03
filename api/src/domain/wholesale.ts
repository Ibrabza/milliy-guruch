/**
 * The wholesale counter's view of the catalogue.
 *
 * The screens this serves speak a deliberately smaller language than the schema
 * underneath: an "item" with a quantity and a price, a "client" who owes money,
 * an "income" that put goods on the shelf, a "sale" that took them off. Each of
 * those maps onto the full model rather than replacing it —
 *
 *   item     -> products + its stock_balances row
 *   itemType -> product_categories
 *   income   -> a goods_receipt, posted
 *   client   -> customers
 *   sale     -> a sales_order plus the shipment that fulfilled it
 *   payment  -> customer_payments
 *
 * so the ledger, the constraints and the audit trail all still apply. Nothing
 * here writes stock directly; every quantity change goes through
 * stockService inside a transaction, as the ledger requires.
 */

/** The four units the counter actually uses, and their schema equivalents. */
export const UNIT_TO_DB = {
  кг: 'kg',
  л: 'l',
  мл: 'ml',
  шт: 'pcs',
} as const;

export type DisplayUnit = keyof typeof UNIT_TO_DB;
export type DbUnit = (typeof UNIT_TO_DB)[DisplayUnit];

export const DISPLAY_UNITS = Object.keys(UNIT_TO_DB) as DisplayUnit[];

const DB_TO_UNIT = Object.fromEntries(
  Object.entries(UNIT_TO_DB).map(([display, db]) => [db, display]),
) as Record<string, DisplayUnit>;

/**
 * Falls back to pieces for the units the wider schema has but these screens do
 * not offer — a product created elsewhere in metres still has to render.
 */
export function toDisplayUnit(dbUnit: string): DisplayUnit {
  return DB_TO_UNIT[dbUnit] ?? 'шт';
}

/* ── wire shapes ──────────────────────────────────────────────────────── */

export interface Item {
  id: string;
  name: string;
  typeId: string;
  unit: DisplayUnit;
  /** On hand, from the stock rollup. Zero when the product has never moved. */
  quantity: number;
  /** Low-stock threshold — `products.reorder_point`. */
  minQty: number;
  /** Price per unit, as of the most recent income. */
  price: number;
}

export interface ItemType {
  id: string;
  name: string;
}

export interface Income {
  id: string;
  itemId: string;
  qty: number;
  price: number;
  /** ISO calendar date. */
  date: string;
}

export interface Client {
  id: string;
  name: string;
  phone: string;
}

export interface SaleLine {
  itemId: string;
  qty: number;
  price: number;
}

export interface Sale {
  id: string;
  clientId: string;
  date: string;
  /**
   * Handed over at the till, against this sale specifically.
   *
   * A historical fact about the moment of sale, and deliberately *not* "how
   * much of this sale is settled today" -- a client's later payments are not
   * attached to any one sale, so how they land across the sales history is a
   * derived question. It is answered by allocateClientPayments in the
   * frontend's shared/lib/calc.ts, where the full set of sales and payments is
   * held and stays live as new ones are recorded.
   */
  paidAtSale: number;
  items: SaleLine[];
}

export interface Payment {
  id: string;
  clientId: string;
  amount: number;
  date: string;
}

export interface Snapshot {
  itemTypes: ItemType[];
  items: Item[];
  incomes: Income[];
  clients: Client[];
  sales: Sale[];
  payments: Payment[];
}

/**
 * Money and quantities are `numeric` in the database and arrive as strings, so
 * they keep full precision on the wire. These screens do arithmetic in UZS,
 * which has no minor unit in practice, and quantities well inside the range
 * where a double is exact — so a number is safe here and is what the client
 * already expects.
 */
export function toNumber(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * A `date` or `timestamptz` column as `2026-07-14`.
 *
 * Built from the local calendar fields rather than `toISOString`, which would
 * convert first: node-postgres hands back a `date` as local midnight, and in
 * any timezone ahead of UTC that instant is still the previous day in UTC. The
 * naive version silently reported every date one day early east of Greenwich.
 */
export function toIsoDate(value: Date | string): string {
  if (!(value instanceof Date)) return String(value).slice(0, 10);

  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${value.getFullYear()}-${month}-${day}`;
}
