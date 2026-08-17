import { makeAutoObservable, runInAction } from 'mobx';

import { ApiError } from '../shared/api/index.ts';
import type { Repository } from '../shared/api/index.ts';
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
  Id,
  Income,
  Item,
  ItemType,
  Payment,
  Sale,
  SalesImportReport,
  SalesReport,
  SalesReportRange,
  Supplier,
  UpdateClientInput,
  UpdateIncomeInput,
  UpdateItemInput,
  UpdatePaymentInput,
  UpdateSaleInput,
  UpdateSettingsInput,
} from '../shared/api/types.ts';

/**
 * The records themselves, and the only place that writes them.
 *
 * The domain stores on top of this one derive their views from these arrays and
 * route every mutation back through here, so there is a single path from a
 * click to the repository and a single point where the local copy is updated to
 * match what the repository accepted.
 */
export class DataStore {
  itemTypes: ItemType[] = [];
  items: Item[] = [];
  incomes: Income[] = [];
  clients: Client[] = [];
  sales: Sale[] = [];
  payments: Payment[] = [];
  /**
   * Raw supplier rows, for naming the supplier on a delivery and filling the
   * pickers. Their *balances* are not here and are not derived here — that
   * arithmetic is the server's, in `SuppliersStore`.
   */
  suppliers: Supplier[] = [];

  /**
   * Business-wide settings, which arrive with the records in one read.
   *
   * Seeded with the cutline switched off so the clients screen has something
   * coherent to draw during the opening load — no highlighting until the server
   * says otherwise, which is the right way round for a warning colour.
   */
  settings: AppSettings = { clientLoanCutline: 0, updatedAt: '', updatedBy: null };

  loading = true;
  error: string | null = null;

  // Declared as a field rather than a constructor parameter property: the
  // project compiles with `erasableSyntaxOnly`, which rules those out.
  private readonly repository: Repository;

  constructor(repository: Repository) {
    this.repository = repository;

    // The lookups below stay plain functions rather than becoming actions:
    // MobX runs actions untracked, so a component calling `itemById` during
    // render would read the array without subscribing to it and then never
    // re-render when it changed.
    makeAutoObservable<DataStore, 'repository'>(this, {
      repository: false,
      itemById: false,
      itemTypeById: false,
      clientById: false,
      saleById: false,
      typeName: false,
      incomesForItem: false,
      salesForClient: false,
      paymentsForClient: false,
    });
  }

  /** The opening read. Holds the frame's placeholder up until it answers. */
  async load(): Promise<void> {
    this.loading = true;
    await this.fetch();
  }

  /**
   * Re-reads the snapshot with the screen left standing.
   *
   * For refreshing after something wrote more than this store can patch in —
   * an Excel import, which creates an unknown number of clients, sales, items
   * and payments at once. `load()` would be wrong here: it raises `loading`,
   * and the layout swaps the whole page for «Загрузка…» while that is set,
   * which unmounts the dialog that asked for the refresh before it can show
   * what the import did.
   */
  async reload(): Promise<void> {
    await this.fetch();
  }

  private async fetch(): Promise<void> {
    this.error = null;
    try {
      const snapshot = await this.repository.load();
      runInAction(() => {
        this.itemTypes = snapshot.itemTypes;
        this.items = snapshot.items;
        this.incomes = snapshot.incomes;
        this.clients = snapshot.clients;
        this.sales = snapshot.sales;
        this.payments = snapshot.payments;
        this.suppliers = snapshot.suppliers;
        this.settings = snapshot.settings;
        this.loading = false;
      });
    } catch (cause) {
      runInAction(() => {
        // The API's own messages are English and written for API callers; only
        // the transport failures this client raises are already in Russian.
        this.error =
          cause instanceof ApiError && cause.isNetworkError
            ? cause.message
            : 'Не удалось загрузить данные';
        this.loading = false;
      });
    }
  }

  /* ── lookups ────────────────────────────────────────────────────────── */

  itemById(id: Id | undefined): Item | undefined {
    return id ? this.items.find((item) => item.id === id) : undefined;
  }

  itemTypeById(id: Id | undefined): ItemType | undefined {
    return id ? this.itemTypes.find((type) => type.id === id) : undefined;
  }

  clientById(id: Id | undefined): Client | undefined {
    return id ? this.clients.find((client) => client.id === id) : undefined;
  }

  saleById(id: Id | undefined): Sale | undefined {
    return id ? this.sales.find((sale) => sale.id === id) : undefined;
  }

  /** An item's type name, or an em dash when the type has gone missing. */
  typeName(typeId: Id): string {
    return this.itemTypeById(typeId)?.name ?? '—';
  }

  incomesForItem(itemId: Id): Income[] {
    return this.incomes.filter((income) => income.itemId === itemId);
  }

  salesForClient(clientId: Id): Sale[] {
    return this.sales.filter((sale) => sale.clientId === clientId);
  }

  paymentsForClient(clientId: Id): Payment[] {
    return this.payments.filter((payment) => payment.clientId === clientId);
  }

  /* ── writes ─────────────────────────────────────────────────────────── */

  async addItemType(input: CreateItemTypeInput): Promise<ItemType> {
    const type = await this.repository.createItemType(input);
    runInAction(() => {
      this.itemTypes.push(type);
    });
    return type;
  }

  async addItem(input: CreateItemInput): Promise<Item> {
    const item = await this.repository.createItem(input);
    runInAction(() => {
      this.items.push(item);
    });
    return item;
  }

  async addIncome(input: CreateIncomeInput): Promise<Income> {
    const { income, item } = await this.repository.createIncome(input);
    runInAction(() => {
      this.incomes.push(income);
      // The repository also moved the item's stock and price; take its word for
      // the new values rather than recomputing them here.
      this.replaceItem(item);
    });
    return income;
  }

  async addClient(input: CreateClientInput): Promise<Client> {
    const client = await this.repository.createClient(input);
    runInAction(() => {
      this.clients.push(client);
    });
    return client;
  }

  async addSale(input: CreateSaleInput): Promise<Sale> {
    const { sale, items } = await this.repository.createSale(input);
    runInAction(() => {
      this.sales.push(sale);
      items.forEach((item) => this.replaceItem(item));
    });
    return sale;
  }

  async addPayment(input: CreatePaymentInput): Promise<Payment> {
    const payment = await this.repository.createPayment(input);
    runInAction(() => {
      this.payments.push(payment);
    });
    return payment;
  }

  /* ── corrections ────────────────────────────────────────────────────────
     Editing and deleting records that already exist. Every route behind these
     needs the root permission, so the controls that reach them are drawn only
     for `AuthStore.isRoot`.

     Three things shape how they are written.

     Stock is never recomputed here. The endpoints that move it return the
     items they touched, post-transaction, and those are merged as-is — the
     server posts compensating movements against an append-only ledger, and a
     second opinion calculated in the browser could only ever disagree with it.

     Nothing is applied optimistically. A `409` on a full, valid request is a
     normal outcome — withdrawing a delivery whose goods have been sold, or
     editing a sale to need stock that is not there — and it means nothing
     changed at all. Waiting for the response is what keeps the screen and the
     database telling the same story after one.

     Failures are rethrown rather than parked in `this.error`. That field
     belongs to the opening load, which has nowhere else to report; a rejected
     edit is reported by the dialog the user is standing in, which can also
     keep their typing.
     ─────────────────────────────────────────────────────────────────────── */

  async updateItem(itemId: Id, input: UpdateItemInput): Promise<void> {
    const item = await this.repository.updateItem(itemId, input);
    runInAction(() => {
      this.replaceItem(item);
    });
  }

  /**
   * Removes an item, or retires it if any document ever named it.
   *
   * Only the item goes. Its deliveries stay in the ledger and so do the sales
   * that included it — their lines carry their own quantity and price, so every
   * total a client's balance was built from still holds. The stock it had is
   * not written off: that is a write-off, a different statement about the
   * world, and it would need its own document.
   */
  async removeItem(itemId: Id): Promise<void> {
    await this.repository.deleteItem(itemId);
    runInAction(() => {
      this.items = this.items.filter((item) => item.id !== itemId);
    });
  }

  async updateClient(clientId: Id, input: UpdateClientInput): Promise<void> {
    const client = await this.repository.updateClient(clientId, input);
    runInAction(() => {
      const index = this.clients.findIndex((candidate) => candidate.id === clientId);
      if (index >= 0) this.clients[index] = client;
    });
  }

  /**
   * Removes a client, or retires one with history.
   *
   * Their sales and payments stay exactly where they are — the server keeps
   * them so the documents still resolve, and dropping them here would invent a
   * different past than the one a reload shows. The sales ledger goes on
   * listing those sales; it is the client that disappears.
   */
  async removeClient(clientId: Id): Promise<void> {
    await this.repository.deleteClient(clientId);
    runInAction(() => {
      this.clients = this.clients.filter((client) => client.id !== clientId);
    });
  }

  async updateSale(saleId: Id, input: UpdateSaleInput): Promise<void> {
    const { sale, items } = await this.repository.updateSale(saleId, input);
    runInAction(() => {
      this.replaceSale(sale);
      items.forEach((item) => this.replaceItem(item));
    });
  }

  /** The goods return to the shelf; the till payment goes with the sale. */
  async removeSale(saleId: Id): Promise<void> {
    const { items } = await this.repository.deleteSale(saleId);
    runInAction(() => {
      this.sales = this.sales.filter((sale) => sale.id !== saleId);
      items.forEach((item) => this.replaceItem(item));
    });
  }

  async updateIncome(incomeId: Id, input: UpdateIncomeInput): Promise<void> {
    const { income, item } = await this.repository.updateIncome(incomeId, input);
    runInAction(() => {
      this.replaceIncome(income);
      this.replaceItem(item);
    });
  }

  /**
   * Withdraws a delivery. The item comes back re-priced as well as restocked —
   * its price is whatever the most recent remaining delivery cost.
   */
  async removeIncome(incomeId: Id): Promise<void> {
    const { item } = await this.repository.deleteIncome(incomeId);
    runInAction(() => {
      this.incomes = this.incomes.filter((income) => income.id !== incomeId);
      this.replaceItem(item);
    });
  }

  async updatePayment(paymentId: Id, input: UpdatePaymentInput): Promise<void> {
    const payment = await this.repository.updatePayment(paymentId, input);
    runInAction(() => {
      const index = this.payments.findIndex((candidate) => candidate.id === paymentId);
      if (index >= 0) this.payments[index] = payment;
    });
  }

  async removePayment(paymentId: Id): Promise<void> {
    await this.repository.deletePayment(paymentId);
    runInAction(() => {
      this.payments = this.payments.filter((payment) => payment.id !== paymentId);
    });
  }

  /**
   * Changes a business-wide setting.
   *
   * Grouped with the corrections because it shares their gate and their shape —
   * root permission, nothing applied until the server has agreed. What it
   * changes is a policy rather than a record, which is why it is the one thing
   * here that alters what other people's screens draw without touching a single
   * row of their data.
   */
  async updateSettings(input: UpdateSettingsInput): Promise<void> {
    const settings = await this.repository.updateSettings(input);
    runInAction(() => {
      this.settings = settings;
    });
  }

  /* ── Excel imports ────────────────────────────────────────────────────────
     Straight through to the repository, and deliberately not applied to the
     local copy: an import writes an unknown number of clients, sales, items and
     payments at once, and patching all of that in from a report would be a
     second, weaker implementation of what `load()` already does exactly. The
     caller re-reads the snapshot when the run was not a dry one.
     ─────────────────────────────────────────────────────────────────────── */

  importClients(file: File, dryRun: boolean): Promise<ClientImportReport> {
    return this.repository.importClients(file, dryRun);
  }

  importSales(file: File, dryRun: boolean): Promise<SalesImportReport> {
    return this.repository.importSales(file, dryRun);
  }

  importClientPayments(file: File, dryRun: boolean): Promise<ClientPaymentImportReport> {
    return this.repository.importClientPayments(file, dryRun);
  }

  /* ── the client statement ────────────────────────────────────────────────
     A read that changes nothing here. It answers a question about a period
     rather than about the current state, so the result belongs to the screen
     that asked for it and is deliberately not cached in the snapshot — two
     people looking at two ranges would otherwise overwrite each other.
     ─────────────────────────────────────────────────────────────────────── */

  loadClientReport(clientId: Id, range: SalesReportRange): Promise<SalesReport> {
    return this.repository.loadClientReport(clientId, range);
  }

  clientReportUrl(clientId: Id, range: SalesReportRange): string {
    return this.repository.clientReportUrl(clientId, range);
  }

  private replaceItem(item: Item): void {
    const index = this.items.findIndex((candidate) => candidate.id === item.id);
    if (index >= 0) this.items[index] = item;
  }

  private replaceSale(sale: Sale): void {
    const index = this.sales.findIndex((candidate) => candidate.id === sale.id);
    if (index >= 0) this.sales[index] = sale;
  }

  private replaceIncome(income: Income): void {
    const index = this.incomes.findIndex((candidate) => candidate.id === income.id);
    if (index >= 0) this.incomes[index] = income;
  }
}
