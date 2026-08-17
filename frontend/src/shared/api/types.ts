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
  /** Who it came from. What makes the delivery count towards their balance. */
  supplierId: Id;
  /** Handed over on arrival. The rest of the delivery becomes debt to them. */
  paidAtIncome: number;
}

export interface Client {
  id: Id;
  name: string;
  phone: string;
  /**
   * What this client had already traded and paid before the system knew them.
   *
   * A balance here is derived from documents, and a client migrated off a
   * spreadsheet has none — so the Excel import records their history as an
   * opening figure rather than inventing sales that never happened. Everything
   * after the import is documents, as before.
   *
   * Both are zero for anybody entered at the counter, which is why every screen
   * worked without them. `calc.ts` seeds its running totals from these: without
   * that an imported client shows a balance of zero while genuinely owing.
   */
  openingTradeTotal: number;
  openingPaid: number;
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

/* ── suppliers ────────────────────────────────────────────────────────────
   The mirror of clients, with the money flowing the other way: a delivery
   creates debt to a supplier the way a sale creates debt to us, and a supplier
   payment settles it.

   One difference matters and it is not cosmetic. Client balances are computed
   in the browser (shared/lib/calc.ts) because those screens hold the whole
   sales history anyway. Supplier balances are computed by the server and must
   not be reimplemented here — deriving them client-side would mean holding the
   entire receipt history and maintaining a second copy of arithmetic that has
   to agree with the first.
   ─────────────────────────────────────────────────────────────────────────── */

export interface Supplier {
  id: Id;
  name: string;
  phone: string;
}

/** A supplier with their money, as the supplier page lists them. */
export interface SupplierBalance extends Supplier {
  /** Every posted delivery from them, at what it cost. */
  totalToPay: number;
  /** Everything paid to them — on arrival and since. */
  totalPaid: number;
  /**
   * `totalToPay − totalPaid`. **Negative means we have overpaid them**, and it
   * is deliberately not floored at zero: clamping would hide a real
   * overpayment. Render the sign.
   */
  balance: number;
}

/** A payment sent to a supplier against their running balance. */
export interface SupplierPayment {
  id: Id;
  supplierId: Id;
  amount: number;
  date: IsoDate;
}

/**
 * A supplier payment as the detail endpoint returns it, which also lists the
 * money handed over on arrival.
 *
 * `incomeId` tells the two apart: a payment against a delivery cannot be edited
 * from the payment endpoints (`409`, `field: "paidAtIncome"`) — it is changed
 * through the delivery. A standalone payment has `null` and is freely editable.
 */
export interface SupplierPaymentDetail extends SupplierPayment {
  incomeId: Id | null;
}

/** The supplier page in one request: every supplier, plus the same sums. */
export interface SupplierSummary {
  suppliers: SupplierBalance[];
  totals: { totalToPay: number; totalPaid: number; balance: number };
}

/** One supplier and the two lists their page is built from. */
export interface SupplierDetail {
  supplier: SupplierBalance;
  incomes: Income[];
  payments: SupplierPaymentDetail[];
}

/* ── Excel imports ────────────────────────────────────────────────────────
   Six uploads bringing a business off a spreadsheet. Three shapes of report
   between them, because a balances file, a history file and a payments file
   count different things — but each carries `rows`, keyed by the Excel row
   number so somebody can go and look at the one that failed.

   Two rules govern every one of them, and both belong on the screen rather
   than in a comment:

   1. **Preview first.** `dryRun` runs the whole thing down the same code path
      and throws the transaction away, so its counts can be trusted.
   2. **Running one twice doubles its figures.** Nothing distinguishes a
      re-upload from a second file covering a later period — the server cannot
      tell, and neither can we.
   ─────────────────────────────────────────────────────────────────────────── */

/** Every report row says which line of the file it is and how it went. */
export interface ImportRowBase {
  /** 1-based, header included — the number Excel itself shows. */
  row: number;
  outcome: 'created' | 'updated' | 'imported' | 'skipped';
  /** Why the row could not be used. */
  error?: string;
  /** It was used, but something did not add up. Worth showing. */
  warning?: string;
}

/** `POST /wholesale/clients/import` — one row per client, with their balance. */
export interface ClientImportReport {
  dryRun: boolean;
  created: number;
  updated: number;
  skipped: number;
  rows: (ImportRowBase & { name: string; phone: string })[];
}

/** `POST /wholesale/sales/import` — itemised history. Rows sharing a client
 *  and a date become one sale. */
export interface SalesImportReport {
  dryRun: boolean;
  salesCreated: number;
  linesImported: number;
  skipped: number;
  /**
   * Names the file invented. The most useful thing in the report: a
   * misspelling becomes a new client or a new item, and the preview is where
   * somebody spots «Рис Лазир» beside the «Рис Лазер» they already have.
   */
  clientsCreated: string[];
  itemsCreated: string[];
  /** What the file added to clients' debt. */
  totalValue: number;
  rows: (ImportRowBase & { date: string; clientName: string; itemName: string })[];
}

/** `POST /wholesale/payments/import` — the other half of a client history. */
export interface ClientPaymentImportReport {
  dryRun: boolean;
  paymentsCreated: number;
  imported: number;
  skipped: number;
  clientsCreated: string[];
  /** What came off clients' debt. */
  totalValue: number;
  rows: (ImportRowBase & { date: string; clientName: string; amount: number })[];
}

/** All three supplier-side uploads answer in this one shape. */
export interface SupplierImportReport {
  dryRun: boolean;
  suppliersCreated: string[];
  suppliersUpdated: number;
  imported: number;
  skipped: number;
  /** Receipts for a delivery file, payments for a payment file. */
  documentsCreated: number;
  /** Only a delivery import invents items. Empty for the other two. */
  itemsCreated: string[];
  totalValue: number;
  /** `detail` is a phone, an item name or an amount, depending on the file. */
  rows: (ImportRowBase & { supplierName: string; detail: string })[];
}

/** Whatever a given upload answers with. Narrowed by whoever asked. */
export type ImportReport =
  | ClientImportReport
  | SalesImportReport
  | ClientPaymentImportReport
  | SupplierImportReport;

/* ── the client statement ─────────────────────────────────────────────────
   What one client bought over a period: the document the counter sends when
   somebody asks «что я брал в августе?».

   One row per sale *line*, not per sale. A client wants the rice and the sacks
   priced separately; «Продажа №47 — 540 000» is a figure they cannot check
   against anything they remember.
   ─────────────────────────────────────────────────────────────────────────── */

export interface SalesReportRow {
  date: IsoDate;
  saleId: Id;
  itemId: Id;
  itemName: string;
  /** кг, шт, л, мл — a quantity without its unit is ambiguous on paper. */
  unit: string;
  price: number;
  qty: number;
  /**
   * What the line came to, as the document states it. The server's figure,
   * which accounts for any line discount — `price × qty` does not, so this is
   * displayed rather than recomputed.
   */
  total: number;
}

export interface SalesReport {
  client: { id: Id; name: string; phone: string };
  from: IsoDate;
  to: IsoDate;
  /**
   * Ascending by date — the opposite of every other list in this API, because
   * a statement reads from the start of the period. Do not re-sort it.
   */
  rows: SalesReportRow[];
  /**
   * `total` is summed from exactly the rows above, so it always equals the
   * column the recipient can add up themselves.
   */
  totals: { total: number; rows: number };
}

/** Both bounds required, both inclusive. There is no "all time". */
export interface SalesReportRange {
  from: IsoDate;
  to: IsoDate;
}

/**
 * Business-wide settings — policy choices rather than records of anything that
 * happened, which is why changing one needs the root permission.
 */
export interface AppSettings {
  /**
   * Debt above which a client is highlighted and sorted to the top of the
   * clients list. `0` means the feature is off.
   *
   * Compared strictly: the cutline is the largest debt still considered normal,
   * so a client is flagged once they are past it.
   */
  clientLoanCutline: number;
  updatedAt: string;
  updatedBy: string | null;
}

/** A PATCH: the API takes any subset, and at least one field. */
export interface UpdateSettingsInput {
  clientLoanCutline?: number;
}

/** The whole dataset, as handed to the UI in one read. */
export interface Snapshot {
  itemTypes: ItemType[];
  items: Item[];
  incomes: Income[];
  clients: Client[];
  sales: Sale[];
  payments: Payment[];
  /** Raw rows, for naming a delivery's supplier without a second request. */
  suppliers: Supplier[];
  /**
   * Standalone payments only. Money handed over on arrival lives on the
   * delivery as `paidAtIncome` and is deliberately absent here, so the two can
   * be summed separately without double counting — but neither sum is the one
   * to show: `totalPaid` from `GET /wholesale/suppliers` already covers both.
   */
  supplierPayments: SupplierPayment[];
  /**
   * Carried in the same read as the records, because the clients screen cannot
   * draw a row without it — the cutline decides which clients are highlighted
   * and where they sort. `GET /api/settings` returns the identical object for
   * anyone who wants it alone.
   */
  settings: AppSettings;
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
  /**
   * Optional on the wire, required by the form. A delivery with no supplier
   * counts towards nobody's balance, so the debt it created would never be
   * chased — the field is only optional here because deliveries recorded
   * before suppliers existed have none.
   */
  supplierId?: Id;
  /** Handed over on arrival. Defaults to nothing paid. */
  paidAtIncome?: number;
}

export interface CreateSupplierInput {
  name: string;
  phone: string;
}

export interface UpdateSupplierInput {
  name: string;
  phone: string;
}

export interface CreateSupplierPaymentInput {
  supplierId: Id;
  amount: number;
  date: IsoDate;
}

export interface UpdateSupplierPaymentInput {
  supplierId: Id;
  amount: number;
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
  /**
   * Moves the delivery **and the money paid on arrival** to another supplier.
   * Booking a delivery against the wrong one overstates their debt and
   * understates somebody else's, so correcting it has to move both.
   */
  supplierId: Id;
  paidAtIncome: number;
}

export interface UpdatePaymentInput {
  amount: number;
  date: IsoDate;
}
