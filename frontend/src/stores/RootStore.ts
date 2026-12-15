import { repository } from '../shared/api/index.ts';
import { AuditLogStore } from './AuditLogStore.ts';
import { AuthStore } from './AuthStore.ts';
import { ClientsStore } from './ClientsStore.ts';
import { DataStore } from './DataStore.ts';
import { ExpensesStore } from './ExpensesStore.ts';
import { SalesStore } from './SalesStore.ts';
import { StatsStore } from './StatsStore.ts';
import { StaffStore } from './StaffStore.ts';
import { SuppliersStore } from './SuppliersStore.ts';
import { WarehouseStore } from './WarehouseStore.ts';

/**
 * Composition root.
 *
 * Two shapes of store, and the split is the architecture rather than an
 * accident. `warehouse`, `sales` and `clients` are *views* onto the one
 * `DataStore` the snapshot fills, which is what keeps a sale's stock decrement
 * and the warehouse table showing the same numbers with no syncing between
 * them.
 *
 * `suppliers`, `staff` and `expenses` cannot work that way. Their figures are
 * computed by the server — a supplier's balance, an expense summary over a
 * filter — and their lists are paginated because they grow without bound. So
 * they fetch, hold what the server last said, and re-read after a write instead
 * of maintaining a second copy of arithmetic that would have to agree with the
 * first.
 */
export class RootStore {
  readonly auth: AuthStore;
  readonly data: DataStore;
  readonly warehouse: WarehouseStore;
  readonly sales: SalesStore;
  readonly clients: ClientsStore;
  readonly suppliers: SuppliersStore;
  readonly staff: StaffStore;
  readonly expenses: ExpensesStore;
  readonly stats: StatsStore;
  readonly auditLog: AuditLogStore;

  constructor() {
    this.auth = new AuthStore();
    this.data = new DataStore(repository);
    this.warehouse = new WarehouseStore(this.data);
    this.sales = new SalesStore(this.data);
    this.clients = new ClientsStore(this.data);
    this.suppliers = new SuppliersStore(repository, this.data);
    this.staff = new StaffStore();
    this.expenses = new ExpensesStore();
    this.stats = new StatsStore(this.auth);
    this.auditLog = new AuditLogStore();
  }
}

export const rootStore = new RootStore();
