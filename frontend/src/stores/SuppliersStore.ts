import { makeAutoObservable, runInAction } from 'mobx';

import { ApiError } from '../shared/api/index.ts';
import type { Repository } from '../shared/api/index.ts';
import type {
  CreateSupplierInput,
  CreateSupplierPaymentInput,
  Id,
  Supplier,
  SupplierBalance,
  SupplierDetail,
  SupplierImportReport,
  SupplierSummary,
  UpdateSupplierInput,
  UpdateSupplierPaymentInput,
} from '../shared/api/types.ts';
import type { DataStore } from './DataStore.ts';

/**
 * Suppliers, and what we owe them.
 *
 * The one store that does not derive its figures from the snapshot. Supplier
 * balances are the server's arithmetic — see the note on `SupplierBalance` —
 * so this holds what the server last said and re-reads it rather than trying to
 * keep a running total in step. That is also why it has its own loading and
 * error state: these two endpoints are fetched when a supplier screen opens,
 * not with the app.
 *
 * Everything derived here goes stale after any write touching a delivery or a
 * payment, which is what `refresh` is for.
 */
export class SuppliersStore {
  summary: SupplierSummary | null = null;
  /** The supplier currently open, with their deliveries and payments. */
  detail: SupplierDetail | null = null;

  loading = false;
  error: string | null = null;

  private readonly repository: Repository;
  private readonly data: DataStore;

  constructor(repository: Repository, data: DataStore) {
    this.repository = repository;
    this.data = data;

    makeAutoObservable<SuppliersStore, 'repository' | 'data'>(this, {
      repository: false,
      data: false,
    });
  }

  /** Raw rows from the snapshot — enough to fill a picker on a delivery form. */
  get suppliers(): Supplier[] {
    return this.data.suppliers;
  }

  get supplierOptions() {
    return this.suppliers
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name, 'ru'))
      .map((supplier) => ({ value: supplier.id, label: supplier.name }));
  }

  get rows(): SupplierBalance[] {
    return this.summary?.suppliers ?? [];
  }

  /**
   * The three figures across every supplier.
   *
   * Taken from the server rather than summed from `rows`: the two are
   * guaranteed to agree (there is a test on the API pinning it), and summing
   * here would be a second implementation that could stop agreeing.
   */
  get totals(): { totalToPay: number; totalPaid: number; balance: number } {
    return this.summary?.totals ?? { totalToPay: 0, totalPaid: 0, balance: 0 };
  }

  /** Loads the list. Safe to call on every visit to the page. */
  async load(): Promise<void> {
    this.loading = true;
    this.error = null;
    try {
      const summary = await this.repository.loadSuppliers();
      runInAction(() => {
        this.summary = summary;
        this.loading = false;
      });
    } catch (cause) {
      runInAction(() => {
        this.error = describe(cause, 'Не удалось загрузить поставщиков');
        this.loading = false;
      });
    }
  }

  /**
   * Loads one supplier's page.
   *
   * Clears the previous one first: without that, opening a second supplier
   * shows the first one's deliveries under the new name until the request
   * lands, which is the kind of wrong that gets believed.
   */
  async loadDetail(supplierId: Id): Promise<void> {
    this.loading = true;
    this.error = null;
    this.detail = null;
    try {
      const detail = await this.repository.loadSupplier(supplierId);
      runInAction(() => {
        this.detail = detail;
        this.loading = false;
      });
    } catch (cause) {
      runInAction(() => {
        this.error = describe(cause, 'Не удалось загрузить поставщика');
        this.loading = false;
      });
    }
  }

  /**
   * Re-reads whatever is currently on screen.
   *
   * Called after every write that moves a balance — a delivery, a payment, or
   * the supplier itself. The figures are derived server-side, so there is
   * nothing to patch locally and no way to be sure a hand-rolled adjustment
   * would match what the next read returns.
   */
  async refresh(supplierId?: Id): Promise<void> {
    await Promise.all([this.load(), supplierId ? this.loadDetail(supplierId) : Promise.resolve()]);
  }

  async addSupplier(input: CreateSupplierInput): Promise<Supplier> {
    const supplier = await this.repository.createSupplier(input);
    runInAction(() => {
      // Into the snapshot's copy too, so the delivery form's picker offers the
      // supplier that was just created without waiting for a reload.
      this.data.suppliers.push(supplier);
    });
    await this.load();
    return supplier;
  }

  async updateSupplier(supplierId: Id, input: UpdateSupplierInput): Promise<void> {
    const supplier = await this.repository.updateSupplier(supplierId, input);
    runInAction(() => {
      const index = this.data.suppliers.findIndex((candidate) => candidate.id === supplierId);
      if (index >= 0) this.data.suppliers[index] = supplier;
    });
    await this.refresh(this.detail?.supplier.id);
  }

  async removeSupplier(supplierId: Id): Promise<void> {
    await this.repository.deleteSupplier(supplierId);
    runInAction(() => {
      this.data.suppliers = this.data.suppliers.filter(
        (supplier) => supplier.id !== supplierId,
      );
    });
    await this.load();
  }

  async addPayment(input: CreateSupplierPaymentInput): Promise<void> {
    await this.repository.createSupplierPayment(input);
    await this.refresh(input.supplierId);
  }

  async updatePayment(paymentId: Id, input: UpdateSupplierPaymentInput): Promise<void> {
    await this.repository.updateSupplierPayment(paymentId, input);
    await this.refresh(this.detail?.supplier.id);
  }

  async removePayment(paymentId: Id): Promise<void> {
    await this.repository.deleteSupplierPayment(paymentId);
    await this.refresh(this.detail?.supplier.id);
  }

  /* ── Excel imports ────────────────────────────────────────────────────────
     Pass-throughs. Nothing is re-read here because a dry run must leave the
     screen exactly as it found it, and only the caller knows which of the two
     it just made — the dialog refreshes once the real run has been confirmed.
     ─────────────────────────────────────────────────────────────────────── */

  importBalances(file: File, dryRun: boolean): Promise<SupplierImportReport> {
    return this.repository.importSupplierBalances(file, dryRun);
  }

  importSupplies(file: File, dryRun: boolean): Promise<SupplierImportReport> {
    return this.repository.importSupplies(file, dryRun);
  }

  importPayments(file: File, dryRun: boolean): Promise<SupplierImportReport> {
    return this.repository.importSupplierPayments(file, dryRun);
  }
}

function describe(cause: unknown, fallback: string): string {
  return cause instanceof ApiError ? cause.message || fallback : fallback;
}
