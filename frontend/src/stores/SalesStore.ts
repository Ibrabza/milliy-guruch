import { makeAutoObservable } from 'mobx';

import type { Client, CreateSaleInput, Id, Sale, UpdateSaleInput } from '../shared/api/types.ts';
import type { DataStore } from './DataStore.ts';

export class SalesStore {
  private readonly data: DataStore;

  constructor(data: DataStore) {
    this.data = data;
    makeAutoObservable<SalesStore, 'data'>(this, {
      data: false,
      saleById: false,
      clientForSale: false,
    });
  }

  /**
   * Newest first. Ties are broken by insertion order reversed, because several
   * sales a day is normal and the one just written should surface at the top.
   */
  get sortedSales(): Sale[] {
    return this.data.sales
      .map((sale, index) => ({ sale, index }))
      .sort((a, b) => b.sale.date.localeCompare(a.sale.date) || b.index - a.index)
      .map((entry) => entry.sale);
  }

  get clientOptions() {
    return this.data.clients.map((client) => ({ value: client.id, label: client.name }));
  }

  saleById(id: Id | undefined): Sale | undefined {
    return this.data.saleById(id);
  }

  clientForSale(sale: Sale): Client | undefined {
    return this.data.clientById(sale.clientId);
  }

  createSale(input: CreateSaleInput) {
    return this.data.addSale(input);
  }

  /* ── corrections, root permission only ──────────────────────────────── */

  updateSale(saleId: Id, input: UpdateSaleInput) {
    return this.data.updateSale(saleId, input);
  }

  /** Returns the goods to stock — see `DataStore`. */
  removeSale(saleId: Id) {
    return this.data.removeSale(saleId);
  }
}
