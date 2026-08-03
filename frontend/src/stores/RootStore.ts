import { repository } from '../shared/api/index.ts';
import { AuthStore } from './AuthStore.ts';
import { ClientsStore } from './ClientsStore.ts';
import { DataStore } from './DataStore.ts';
import { SalesStore } from './SalesStore.ts';
import { WarehouseStore } from './WarehouseStore.ts';

/**
 * Composition root. One `DataStore` holds the records; the three domain stores
 * are views onto it, which is what keeps a sale's stock decrement and the
 * warehouse table showing the same numbers without any syncing between them.
 */
export class RootStore {
  readonly auth: AuthStore;
  readonly data: DataStore;
  readonly warehouse: WarehouseStore;
  readonly sales: SalesStore;
  readonly clients: ClientsStore;

  constructor() {
    this.auth = new AuthStore();
    this.data = new DataStore(repository);
    this.warehouse = new WarehouseStore(this.data);
    this.sales = new SalesStore(this.data);
    this.clients = new ClientsStore(this.data);
  }
}

export const rootStore = new RootStore();
