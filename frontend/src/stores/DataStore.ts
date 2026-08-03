import { makeAutoObservable, runInAction } from 'mobx';

import { ApiError } from '../shared/api/index.ts';
import type { Repository } from '../shared/api/index.ts';
import type {
  Client,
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

  async load(): Promise<void> {
    this.loading = true;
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

  async setItemMinQty(itemId: Id, minQty: number): Promise<void> {
    const updated = await this.repository.updateItemMinQty({ itemId, minQty });
    runInAction(() => {
      this.replaceItem(updated);
    });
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

  private replaceItem(item: Item): void {
    const index = this.items.findIndex((candidate) => candidate.id === item.id);
    if (index >= 0) this.items[index] = item;
  }
}
