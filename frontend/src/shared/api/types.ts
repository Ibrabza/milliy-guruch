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

/* ── correction payloads ──────────────────────────────────────────────────
   The API takes these as partial patches — every field optional, at least one
   required — but they are typed as complete here on purpose: each is filled
   from a form pre-loaded with the record's current values, so the whole set is
   always present and there is no "leave this one alone" case to encode.

   Sending an unchanged field is not a no-op everywhere (an item's `price` is
   an override, a sale's `items` is a replacement), but sending exactly what the
   user is looking at is well defined in every case, which sending a diff
   computed here would not be.

   What is left out of each is documented on the type. Deletes take no payload
   at all.
   ─────────────────────────────────────────────────────────────────────────── */

/**
 * `unit` is absent and must stay absent. It is what every quantity ever
 * recorded against the item *means*, so switching кг to шт would silently
 * reinterpret a hundred kilograms as a hundred pieces across the whole ledger.
 * An item with the wrong unit is the wrong item — create another one.
 *
 * `price` is editable but not durable: the item's price is defined as what the
 * most recent delivery cost, so the next one overwrites whatever is set here.
 */
export interface UpdateItemInput {
  name: string;
  typeId: Id;
  minQty: number;
  price: number;
}

export interface UpdateClientInput {
  name: string;
  phone: string;
}

/**
 * `items` replaces the whole list — it is not merged. A sale's lines are a set,
 * and a partial update of a set has no unambiguous meaning: is a missing line
 * deleted, or untouched? The server diffs what is sent against what is stored
 * and posts the difference as one stock correction, so sending the lines the
 * user is looking at is both the simplest thing to write and the only
 * unambiguous one.
 *
 * Changing `clientId` moves the till payment to the new client; changing `date`
 * moves that payment's date with it.
 */
export interface UpdateSaleInput {
  clientId: Id;
  date: IsoDate;
  paidAtSale: number;
  items: SaleLine[];
}

export interface UpdateIncomeInput {
  qty: number;
  price: number;
  date: IsoDate;
}

export interface UpdatePaymentInput {
  amount: number;
  date: IsoDate;
}
