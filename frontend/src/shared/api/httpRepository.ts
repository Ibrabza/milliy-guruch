import { http } from './http.ts';
import type { Repository } from './repository.ts';
import type {
  Client,
  CreateClientInput,
  CreateIncomeInput,
  CreateItemInput,
  CreateItemTypeInput,
  CreatePaymentInput,
  CreateSaleInput,
  Income,
  Item,
  ItemType,
  Payment,
  Sale,
  Snapshot,
  UpdateItemMinQtyInput,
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

  async updateItemMinQty(input: UpdateItemMinQtyInput): Promise<Item> {
    const response = await http.patch<{ item: Item }>(`/wholesale/items/${input.itemId}`, {
      minQty: input.minQty,
    });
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
}
