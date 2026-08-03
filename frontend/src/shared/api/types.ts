/**
 * Domain entities for the wholesale manager.
 *
 * Only base facts are stored. Every figure the UI shows that can be derived —
 * an item's total value, a sale's total, a client's loan and paid balance — is
 * computed on read (see shared/lib/calc.ts) so the numbers can never drift out
 * of sync with the records they summarise.
 *
 * Money is whole UZS ("сум"): the currency has no minor unit in practice, so
 * integers are exact and there is no float arithmetic to get wrong.
 */

export type Id = string;

/** ISO calendar date, `YYYY-MM-DD`. No time, no timezone. */
export type IsoDate = string;

export type Unit = 'кг' | 'л' | 'мл' | 'шт';

export const UNITS: readonly Unit[] = ['кг', 'л', 'мл', 'шт'];

export interface ItemType {
  id: Id;
  name: string;
}

export interface Item {
  id: Id;
  name: string;
  typeId: Id;
  unit: Unit;
  /** Current stock on hand. */
  quantity: number;
  /** Low-stock threshold: the item is "заканчивается" at or below this. */
  minQty: number;
  /** Price per unit, as of the most recent income. */
  price: number;
}

export interface Income {
  id: Id;
  itemId: Id;
  qty: number;
  /** Price per unit paid for this particular delivery. */
  price: number;
  date: IsoDate;
}

export interface Client {
  id: Id;
  name: string;
  phone: string;
}

export interface SaleLine {
  itemId: Id;
  qty: number;
  /** Price per unit charged on this line; may differ from the item's price. */
  price: number;
}

export interface Sale {
  id: Id;
  clientId: Id;
  date: IsoDate;
  /** Amount handed over at the moment of sale. The rest becomes loan. */
  paidAtSale: number;
  items: SaleLine[];
}

/** A payment against a client's balance that is not tied to any one sale. */
export interface Payment {
  id: Id;
  clientId: Id;
  amount: number;
  date: IsoDate;
}

/** The whole dataset, as handed to the UI in one read. */
export interface Snapshot {
  itemTypes: ItemType[];
  items: Item[];
  incomes: Income[];
  clients: Client[];
  sales: Sale[];
  payments: Payment[];
}

/* ── write payloads ───────────────────────────────────────────────────── */

export interface CreateItemTypeInput {
  name: string;
}

export interface CreateItemInput {
  name: string;
  typeId: Id;
  unit: Unit;
}

export interface UpdateItemMinQtyInput {
  itemId: Id;
  minQty: number;
}

export interface CreateIncomeInput {
  itemId: Id;
  qty: number;
  price: number;
  date: IsoDate;
}

export interface CreateClientInput {
  name: string;
  phone: string;
}

export interface CreateSaleInput {
  clientId: Id;
  date: IsoDate;
  paidAtSale: number;
  items: SaleLine[];
}

export interface CreatePaymentInput {
  clientId: Id;
  amount: number;
  date: IsoDate;
}
