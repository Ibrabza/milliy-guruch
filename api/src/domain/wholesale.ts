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

import type { AppSettings } from './settings.ts';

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
  /** Who the goods came from. */
  supplierId: string;
  /**
   * Handed over when the delivery arrived, against this delivery specifically.
   *
   * The exact mirror of `Sale.paidAtSale`, and deliberately not "how much of
   * this delivery is settled today" -- later payments to a supplier are not
   * attached to any one delivery, so how they land across the history is a
   * derived question. `GET /api/wholesale/suppliers` answers it.
   */
  paidAtIncome: number;
}

export interface Client {
  id: string;
  name: string;
  phone: string;
  /**
   * What this client had already traded and paid before this system, imported
   * from the previous books. Zero for anybody created here.
   *
   * These exist because a balance in this schema is derived from documents, and
   * a client migrated off a spreadsheet has none -- see
   * migrations/0020_customer_opening_balances.sql.
   *
   * **The client must add them to its own arithmetic.** The frontend computes a
   * client's debt in shared/lib/calc.ts from sales and payments alone; until it
   * also adds `openingTradeTotal - openingPaid` to the loan and `openingPaid`
   * to the paid figure, an imported client will show a balance of zero while
   * genuinely owing money. That is a silently wrong number, so it is called out
   * here, in the type, rather than only in the documentation.
   */
  openingTradeTotal: number;
  openingPaid: number;
}

/**
 * A supplier as the counter sees them: a name and a phone number.
 *
 * The same row that `/api/suppliers` serves in its full commercial shape (code,
 * tax id, address). These screens want the two fields somebody at the counter
 * actually knows, exactly as `Client` is the counter's view of a customer.
 */
export interface Supplier {
  id: string;
  name: string;
  phone: string;
}

/** A payment made to a supplier against their running balance. */
export interface SupplierPayment {
  id: string;
  supplierId: string;
  amount: number;
  date: string;
}

/**
 * What one supplier is owed, and what they have been paid.
 *
 * Computed by the server rather than left to the client. The customer side of
 * this is derived in the frontend's shared/lib/calc.ts because those screens
 * hold the whole sales history in memory anyway; the supplier side is asked for
 * on its own page, where shipping the entire receipt history to compute two
 * numbers would be the wrong trade -- and where two implementations of the same
 * arithmetic would be one too many.
 */
export interface SupplierBalance extends Supplier {
  /** Total of every posted, unvoided delivery line from this supplier. */
  totalToPay: number;
  /** Total of every payment made to them, at delivery or since. */
  totalPaid: number;
  /** totalToPay - totalPaid. Negative means they have been overpaid. */
  balance: number;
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
  /**
   * The supplier side, carried in the same read as everything else so a screen
   * showing deliveries can name who they came from without a second request.
   *
   * Raw rows only -- the arithmetic lives on `GET /api/wholesale/suppliers`.
   */
  suppliers: Supplier[];
  supplierPayments: SupplierPayment[];
  /**
   * The business-wide settings, carried here for the same reason as everything
   * else in this response: the clients screen cannot draw a row without them —
   * the debt cutline decides which clients are highlighted and where they sort
   * — and a second request for one number would give that screen a second
   * loading state to get wrong.
   *
   * `GET /api/settings` returns the identical object from the identical service
   * call, for callers that want it on its own.
   */
  settings: AppSettings;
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
