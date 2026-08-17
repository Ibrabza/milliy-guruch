import type {
  AppSettings,
  Client,
  ClientImportReport,
  ClientPaymentImportReport,
  CreateClientInput,
  CreateIncomeInput,
  CreateItemInput,
  CreateItemTypeInput,
  CreatePaymentInput,
  CreateSaleInput,
  CreateSupplierInput,
  CreateSupplierPaymentInput,
  Id,
  Income,
  Item,
  ItemType,
  Payment,
  Sale,
  SalesImportReport,
  SalesReport,
  SalesReportRange,
  Snapshot,
  Supplier,
  SupplierDetail,
  SupplierImportReport,
  SupplierPayment,
  SupplierSummary,
  UpdateClientInput,
  UpdateIncomeInput,
  UpdateItemInput,
  UpdatePaymentInput,
  UpdateSaleInput,
  UpdateSettingsInput,
  UpdateSupplierInput,
  UpdateSupplierPaymentInput,
} from './types.ts';

/**
 * The single seam between the UI and its data.
 *
 * Nothing above this line knows how the records are fetched. The one
 * implementation is `HttpRepository`, bound in `shared/api/index.ts`; keeping
 * the seam means a component never sees a URL, a status code or an axios call,
 * and a test can drive any screen from a plain object.
 */
export interface Repository {
  /** Reads the entire dataset. Small enough here to load in one go. */
  load(): Promise<Snapshot>;

  createItemType(input: CreateItemTypeInput): Promise<ItemType>;
  createItem(input: CreateItemInput): Promise<Item>;

  /**
   * Records a delivery: appends the income, adds `qty` to the item's stock and
   * repoints the item's price at the price just paid.
   */
  createIncome(input: CreateIncomeInput): Promise<{ income: Income; item: Item }>;

  createClient(input: CreateClientInput): Promise<Client>;

  /** Records a sale and decrements the stock of every item it sold. */
  createSale(input: CreateSaleInput): Promise<{ sale: Sale; items: Item[] }>;

  createPayment(input: CreatePaymentInput): Promise<Payment>;

  /* ── corrections ────────────────────────────────────────────────────────
     Editing and deleting records that already exist. Every one of these needs
     the root permission and answers `403` without it, so the UI gates on
     `AuthStore.isRoot` rather than offering a control the server will refuse.

     Two shapes to notice. Where an operation moves stock it returns the items
     it touched — those are the post-transaction state and are authoritative,
     so they are merged rather than triggering a re-read of the snapshot. And
     several can fail with `409` on a full, valid request: withdrawing a
     delivery whose goods have since been sold, or editing a sale to need more
     stock than is on the shelf. A `409` means nothing changed at all.
     ─────────────────────────────────────────────────────────────────────── */

  /** Name, type, threshold and price. The unit is not editable — see the type. */
  updateItem(itemId: Id, input: UpdateItemInput): Promise<Item>;

  /**
   * Removes an item, or retires one that any document references so those
   * documents stay readable. Either way it leaves `items`. Its remaining stock
   * is *not* written off: that is a different statement about the world.
   */
  deleteItem(itemId: Id): Promise<void>;

  updateClient(clientId: Id, input: UpdateClientInput): Promise<Client>;

  /**
   * Removes a client, or retires one with history. Their past sales stay in the
   * snapshot either way — only the client disappears.
   */
  deleteClient(clientId: Id): Promise<void>;

  /** A changed `qty` posts a stock correction; a changed `price` may re-price
   *  the item, if this is its most recent delivery. */
  updateIncome(incomeId: Id, input: UpdateIncomeInput): Promise<{ income: Income; item: Item }>;

  /** Takes the goods back off the shelf and re-prices the item from whatever
   *  delivery is now the most recent — hence the item in the response. */
  deleteIncome(incomeId: Id): Promise<{ item: Item }>;

  updateSale(saleId: Id, input: UpdateSaleInput): Promise<{ sale: Sale; items: Item[] }>;

  /** Returns the goods to the shelf. A standalone payment the client made
   *  against their balance is a separate record and is left alone. */
  deleteSale(saleId: Id): Promise<{ items: Item[] }>;

  updatePayment(paymentId: Id, input: UpdatePaymentInput): Promise<Payment>;

  deletePayment(paymentId: Id): Promise<void>;

  /**
   * Business-wide settings. Root permission, like every other write above —
   * this one changes what every screen in the building draws, so it is the same
   * class of act as editing a record.
   *
   * There is no read here: the settings arrive with `load()`, in the snapshot.
   */
  updateSettings(input: UpdateSettingsInput): Promise<AppSettings>;

  /* ── suppliers ──────────────────────────────────────────────────────────
     Their balances are the server's arithmetic, not ours — see the note on
     `SupplierBalance`. Both reads below are derived, so they go stale after
     any write touching a delivery or a payment and are re-read rather than
     patched.
     ─────────────────────────────────────────────────────────────────────── */

  /** Every supplier with their balance, plus the same figures summed. */
  loadSuppliers(): Promise<SupplierSummary>;

  /** One supplier, their deliveries, and every payment including on-arrival. */
  loadSupplier(supplierId: Id): Promise<SupplierDetail>;

  createSupplier(input: CreateSupplierInput): Promise<Supplier>;
  updateSupplier(supplierId: Id, input: UpdateSupplierInput): Promise<Supplier>;

  /** Removes a supplier with no history, retires one that a receipt names. */
  deleteSupplier(supplierId: Id): Promise<void>;

  createSupplierPayment(input: CreateSupplierPaymentInput): Promise<SupplierPayment>;

  /**
   * Standalone payments only. Money paid on arrival answers `409` with
   * `field: "paidAtIncome"` — it belongs to its delivery and is changed there.
   */
  updateSupplierPayment(
    paymentId: Id,
    input: UpdateSupplierPaymentInput,
  ): Promise<SupplierPayment>;

  deleteSupplierPayment(paymentId: Id): Promise<void>;

  /* ── the client statement ────────────────────────────────────────────────
     A read and a URL rather than two reads. The server renders both the table
     and the spreadsheet from one query, which is what stops the preview on
     screen and the file in the customer's inbox from ever disagreeing.
     ─────────────────────────────────────────────────────────────────────── */

  /** What the client bought over the period, one row per sale line. */
  loadClientReport(clientId: Id, range: SalesReportRange): Promise<SalesReport>;

  /* ── Excel imports ──────────────────────────────────────────────────────
     Six uploads, one mechanic: the body is the file's own bytes, and every one
     of them takes `dryRun`. Preview then confirm is not politeness here —
     running an import twice doubles every figure it carries, and nothing
     server-side can tell a re-upload from a second file covering a later
     period.

     All six need the root permission. The server answers `403` regardless, but
     a control guaranteed to fail should not be on the screen.
     ─────────────────────────────────────────────────────────────────────── */

  /** Client balances. Writes opening figures onto the client, not sales. */
  importClients(file: File, dryRun: boolean): Promise<ClientImportReport>;

  /** Itemised sales history. Creates unknown clients and items as it goes. */
  importSales(file: File, dryRun: boolean): Promise<SalesImportReport>;

  /**
   * The other half of a client history. Importing sales without these leaves
   * every migrated client owing far more than they really do.
   */
  importClientPayments(file: File, dryRun: boolean): Promise<ClientPaymentImportReport>;

  importSupplierBalances(file: File, dryRun: boolean): Promise<SupplierImportReport>;

  /** Deliveries. Raises what a supplier is owed and moves no stock. */
  importSupplies(file: File, dryRun: boolean): Promise<SupplierImportReport>;

  importSupplierPayments(file: File, dryRun: boolean): Promise<SupplierImportReport>;

  /**
   * Where the `.xlsx` lives — a URL, not a request.
   *
   * The download is an authenticated `GET`, so an ordinary link carries the
   * session cookie and the browser handles the transfer, the filename and the
   * progress itself. Fetching it as a blob would buy nothing and lose all
   * three.
   */
  clientReportUrl(clientId: Id, range: SalesReportRange): string;
}
