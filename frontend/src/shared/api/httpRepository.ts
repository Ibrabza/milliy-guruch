import { env } from '../config/env.ts';
import { http } from './http.ts';
import type { Repository } from './repository.ts';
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
 * The wholesale data, served by `/api/wholesale`.
 *
 * Thin on purpose: the server already answers in exactly the shapes these
 * screens use — ids as strings, dates as `YYYY-MM-DD`, money and quantities as
 * numbers — so there is no mapping layer here to drift out of step with it.
 * Failures arrive as `ApiError` via the interceptor in http.ts.
 */
export class HttpRepository implements Repository {
  /**
   * One request for the whole dataset.
   *
   * Every derived figure on these screens — an item's total value, a client's
   * balance — is computed across the full set, so fetching the lists separately
   * would only mean rendering against a half-loaded picture.
   */
  async load(): Promise<Snapshot> {
    const response = await http.get<Snapshot>('/wholesale');
    return response.data;
  }

  async createItemType(input: CreateItemTypeInput): Promise<ItemType> {
    const response = await http.post<{ itemType: ItemType }>('/wholesale/item-types', input);
    return response.data.itemType;
  }

  async createItem(input: CreateItemInput): Promise<Item> {
    const response = await http.post<{ item: Item }>('/wholesale/items', input);
    return response.data.item;
  }

  /**
   * The response carries the item as well as the income: recording a delivery
   * moves the stock and repoints the price, and the caller would otherwise have
   * to reload everything to see either.
   */
  async createIncome(input: CreateIncomeInput): Promise<{ income: Income; item: Item }> {
    const response = await http.post<{ income: Income; item: Item }>('/wholesale/incomes', input);
    return response.data;
  }

  async createClient(input: CreateClientInput): Promise<Client> {
    const response = await http.post<{ client: Client }>('/wholesale/clients', input);
    return response.data.client;
  }

  /** Returns every item the sale decremented, at its new level. */
  async createSale(input: CreateSaleInput): Promise<{ sale: Sale; items: Item[] }> {
    const response = await http.post<{ sale: Sale; items: Item[] }>('/wholesale/sales', input);
    return response.data;
  }

  async createPayment(input: CreatePaymentInput): Promise<Payment> {
    const response = await http.post<{ payment: Payment }>('/wholesale/payments', input);
    return response.data.payment;
  }

  /* ── corrections ──────────────────────────────────────────────────────────
     Root-permission routes. Note which ones answer `204` and which return a
     body: the endpoints that move stock hand back the items they touched, and
     dropping those would leave the counter showing a stock level the server no
     longer agrees with.
     ─────────────────────────────────────────────────────────────────────── */

  async updateItem(itemId: Id, input: UpdateItemInput): Promise<Item> {
    const response = await http.patch<{ item: Item }>(`/wholesale/items/${itemId}`, input);
    return response.data.item;
  }

  async deleteItem(itemId: Id): Promise<void> {
    await http.delete(`/wholesale/items/${itemId}`);
  }

  async updateClient(clientId: Id, input: UpdateClientInput): Promise<Client> {
    const response = await http.patch<{ client: Client }>(`/wholesale/clients/${clientId}`, input);
    return response.data.client;
  }

  async deleteClient(clientId: Id): Promise<void> {
    await http.delete(`/wholesale/clients/${clientId}`);
  }

  async updateIncome(
    incomeId: Id,
    input: UpdateIncomeInput,
  ): Promise<{ income: Income; item: Item }> {
    const response = await http.patch<{ income: Income; item: Item }>(
      `/wholesale/incomes/${incomeId}`,
      input,
    );
    return response.data;
  }

  async deleteIncome(incomeId: Id): Promise<{ item: Item }> {
    const response = await http.delete<{ item: Item }>(`/wholesale/incomes/${incomeId}`);
    return response.data;
  }

  async updateSale(saleId: Id, input: UpdateSaleInput): Promise<{ sale: Sale; items: Item[] }> {
    const response = await http.patch<{ sale: Sale; items: Item[] }>(
      `/wholesale/sales/${saleId}`,
      input,
    );
    return response.data;
  }

  async deleteSale(saleId: Id): Promise<{ items: Item[] }> {
    const response = await http.delete<{ items: Item[] }>(`/wholesale/sales/${saleId}`);
    return response.data;
  }

  async updatePayment(paymentId: Id, input: UpdatePaymentInput): Promise<Payment> {
    const response = await http.patch<{ payment: Payment }>(
      `/wholesale/payments/${paymentId}`,
      input,
    );
    return response.data.payment;
  }

  async deletePayment(paymentId: Id): Promise<void> {
    await http.delete(`/wholesale/payments/${paymentId}`);
  }

  /**
   * `/settings`, not `/wholesale/settings`: these belong to the business rather
   * than to the counter, and the snapshot carries a copy only so the screens do
   * not need a second request for one number.
   */
  async updateSettings(input: UpdateSettingsInput): Promise<AppSettings> {
    const response = await http.patch<{ settings: AppSettings }>('/settings', input);
    return response.data.settings;
  }

  /* ── suppliers ──────────────────────────────────────────────────────── */

  /** Note the bare envelopes: these two answer the object itself, unwrapped. */
  async loadSuppliers(): Promise<SupplierSummary> {
    const response = await http.get<SupplierSummary>('/wholesale/suppliers');
    return response.data;
  }

  async loadSupplier(supplierId: Id): Promise<SupplierDetail> {
    const response = await http.get<SupplierDetail>(`/wholesale/suppliers/${supplierId}`);
    return response.data;
  }

  async createSupplier(input: CreateSupplierInput): Promise<Supplier> {
    const response = await http.post<{ supplier: Supplier }>('/wholesale/suppliers', input);
    return response.data.supplier;
  }

  async updateSupplier(supplierId: Id, input: UpdateSupplierInput): Promise<Supplier> {
    const response = await http.patch<{ supplier: Supplier }>(
      `/wholesale/suppliers/${supplierId}`,
      input,
    );
    return response.data.supplier;
  }

  async deleteSupplier(supplierId: Id): Promise<void> {
    await http.delete(`/wholesale/suppliers/${supplierId}`);
  }

  async createSupplierPayment(input: CreateSupplierPaymentInput): Promise<SupplierPayment> {
    const response = await http.post<{ payment: SupplierPayment }>(
      '/wholesale/supplier-payments',
      input,
    );
    return response.data.payment;
  }

  async updateSupplierPayment(
    paymentId: Id,
    input: UpdateSupplierPaymentInput,
  ): Promise<SupplierPayment> {
    const response = await http.patch<{ payment: SupplierPayment }>(
      `/wholesale/supplier-payments/${paymentId}`,
      input,
    );
    return response.data.payment;
  }

  async deleteSupplierPayment(paymentId: Id): Promise<void> {
    await http.delete(`/wholesale/supplier-payments/${paymentId}`);
  }

  /* ── Excel imports ────────────────────────────────────────────────────────
     Six endpoints, one request. The body is the `File` itself — axios passes a
     Blob straight through as the raw body, so the browser streams the bytes and
     Express buffers them. No `FormData`, no boundary, no multipart parser on
     either side.

     `file.type` is empty for a file dragged from some file managers, hence the
     fallback: the server sniffs the content anyway, but a request with no
     Content-Type at all is one more thing between here and a 400.
     ─────────────────────────────────────────────────────────────────────── */

  private async upload<T>(path: string, file: File, dryRun: boolean): Promise<T> {
    const response = await http.post<T>(`${path}?dryRun=${dryRun}`, file, {
      headers: { 'Content-Type': file.type || 'application/octet-stream' },
    });
    return response.data;
  }

  importClients(file: File, dryRun: boolean): Promise<ClientImportReport> {
    return this.upload('/wholesale/clients/import', file, dryRun);
  }

  importSales(file: File, dryRun: boolean): Promise<SalesImportReport> {
    return this.upload('/wholesale/sales/import', file, dryRun);
  }

  importClientPayments(file: File, dryRun: boolean): Promise<ClientPaymentImportReport> {
    return this.upload('/wholesale/payments/import', file, dryRun);
  }

  importSupplierBalances(file: File, dryRun: boolean): Promise<SupplierImportReport> {
    return this.upload('/wholesale/suppliers/import', file, dryRun);
  }

  importSupplies(file: File, dryRun: boolean): Promise<SupplierImportReport> {
    return this.upload('/wholesale/incomes/import', file, dryRun);
  }

  importSupplierPayments(file: File, dryRun: boolean): Promise<SupplierImportReport> {
    return this.upload('/wholesale/supplier-payments/import', file, dryRun);
  }

  /* ── the client statement ──────────────────────────────────────────────── */

  async loadClientReport(clientId: Id, range: SalesReportRange): Promise<SalesReport> {
    const response = await http.get<SalesReport>(`/wholesale/clients/${clientId}/report`, {
      params: range,
    });
    return response.data;
  }

  /**
   * Built by hand rather than through axios, because nothing is being
   * requested: the string goes into an `href` and the browser makes the call.
   * That means it cannot lean on the instance's `baseURL`, so it reads the same
   * `env.apiBaseUrl` the instance was configured from.
   */
  clientReportUrl(clientId: Id, range: SalesReportRange): string {
    // Spelled out rather than handing `range` straight to URLSearchParams: an
    // interface has no index signature, and listing the two parameters keeps
    // the URL honest if the type ever grows a third field.
    const query = new URLSearchParams({ from: range.from, to: range.to }).toString();
    return `${env.apiBaseUrl}/wholesale/clients/${encodeURIComponent(clientId)}/report.xlsx?${query}`;
  }
}
