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
  updateItemMinQty(input: UpdateItemMinQtyInput): Promise<Item>;

  /**
   * Records a delivery: appends the income, adds `qty` to the item's stock and
   * repoints the item's price at the price just paid.
   */
  createIncome(input: CreateIncomeInput): Promise<{ income: Income; item: Item }>;

  createClient(input: CreateClientInput): Promise<Client>;

  /** Records a sale and decrements the stock of every item it sold. */
  createSale(input: CreateSaleInput): Promise<{ sale: Sale; items: Item[] }>;

  createPayment(input: CreatePaymentInput): Promise<Payment>;
}
