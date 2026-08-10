import type { Id } from '../api/types.ts';

/**
 * Every path in the app, built in one place so a rename is a single edit and no
 * screen has to hand-assemble a URL.
 */
export const routes = {
  warehouse: '/warehouse',
  item: (itemId: Id) => `/warehouse/items/${itemId}`,
  /** Pre-selects an item when opened from that item's page. */
  addIncome: (itemId?: Id) =>
    itemId ? `/warehouse/income?itemId=${encodeURIComponent(itemId)}` : '/warehouse/income',

  sales: '/sales',
  newSale: '/sales/new',
  sale: (saleId: Id) => `/sales/${saleId}`,

  clients: '/clients',
  client: (clientId: Id) => `/clients/${clientId}`,
  recordPayment: (clientId: Id) => `/clients/${clientId}/payment`,

  suppliers: '/suppliers',
  supplier: (supplierId: Id) => `/suppliers/${supplierId}`,
  paySupplier: (supplierId: Id) => `/suppliers/${supplierId}/payment`,

  staff: '/staff',

  expenses: '/expenses',
  /** Pre-filters to one person, from their row on the staff page. */
  staffExpenses: (staffId: Id) => `/expenses?staffId=${encodeURIComponent(staffId)}`,
} as const;
